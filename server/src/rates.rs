use super::*;
use std::collections::BTreeMap;

pub(crate) async fn baseline(app: &App) -> anyhow::Result<()> {
    sqlx::query("INSERT INTO rates(iso,hourly_usd,period,source,updated_at)
       SELECT col[1],col[3]::numeric,col[2],'ILOSTAT '||col[4],DATE '2026-12-14'
       FROM (SELECT string_to_array(line,chr(9)) AS col FROM unnest(string_to_array($1,chr(10))) line WHERE line<>'') s
       ON CONFLICT(iso) DO UPDATE SET hourly_usd=EXCLUDED.hourly_usd,period=EXCLUDED.period,source=EXCLUDED.source,updated_at=EXCLUDED.updated_at
       WHERE rates.period::int<EXCLUDED.period::int")
       .bind(include_str!("../data/wages.tsv").replace('\r',"")).execute(&app.db).await?;
    Ok(())
}

#[derive(Deserialize)]
struct Wage {
    ref_area: String,
    time: String,
    obs_value: Option<f64>,
    sex: String,
    classif1: String,
}

async fn wages(app: &App) -> anyhow::Result<()> {
    let mut latest: BTreeMap<&str, (String, f64, &str)> = BTreeMap::new();
    let countries = geo::countries();
    for code in ["EAR_EHRA_SEX_CUR_NB_A", "EAR_EMTA_SEX_CUR_NB_A"] {
        let url = format!(
            "https://rplumber.ilo.org/data/indicator/?id={code}&sex=SEX_T&classif1=CUR_TYPE_USD&format=.json"
        );
        let records: Vec<Wage> = app
            .client
            .get(url)
            .send()
            .await?
            .error_for_status()?
            .json()
            .await?;
        for record in records {
            let Some(iso) = countries.get(record.ref_area.as_str()).copied() else {
                continue;
            };
            let Some(amount) = record.obs_value.filter(|v| *v > 0.0) else {
                continue;
            };
            if record.sex != "SEX_T"
                || record.classif1 != "CUR_TYPE_USD"
                || record.time.parse::<u16>().is_err()
            {
                continue;
            }
            let monthly = code.contains("EMTA");
            if let Some((year, _, prev)) = latest.get(iso)
                && (year >= &record.time
                    || (monthly
                        && prev.contains("EHRA")
                        && record.time.parse::<i32>()? - year.parse::<i32>()? <= 2))
            {
                continue;
            }
            latest.insert(
                iso,
                (
                    record.time,
                    if monthly {
                        amount * 12.0 / 2080.0
                    } else {
                        amount
                    },
                    code,
                ),
            );
        }
    }
    let mut tx = app.db.begin().await?;
    for (iso, (year, hourly, code)) in latest {
        sqlx::query("INSERT INTO rates(iso,hourly_usd,period,source) VALUES($1,$2,$3,$4)
          ON CONFLICT(iso) DO UPDATE SET hourly_usd=EXCLUDED.hourly_usd,period=EXCLUDED.period,source=EXCLUDED.source,updated_at=now() WHERE rates.period<=EXCLUDED.period")
          .bind(iso).bind(hourly).bind(year).bind(format!("ILOSTAT {code}")).execute(&mut *tx).await?;
    }
    tx.commit().await?;
    Ok(())
}

pub(crate) async fn refresh(app: &App) -> anyhow::Result<()> {
    if env("DISABLE_NETWORK") == "1" {
        return Ok(());
    }
    if sqlx::query_scalar::<_, bool>(
        "SELECT NOT EXISTS(SELECT 1 FROM rates WHERE updated_at>now()-interval '90 days')",
    )
    .fetch_one(&app.db)
    .await?
        && let Err(e) = wages(app).await
    {
        tracing::warn!(%e,"ILOSTAT unavailable")
    }
    if sqlx::query_scalar::<_, bool>(
        "SELECT NOT EXISTS(SELECT 1 FROM fx WHERE updated_at>now()-interval '12 hours')",
    )
    .fetch_one(&app.db)
    .await?
    {
        let rate: Value = app
            .client
            .get("https://tonapi.io/v2/rates?tokens=ton&currencies=usd")
            .send()
            .await?
            .error_for_status()?
            .json()
            .await?;
        if let Some(price) = rate["rates"]["TON"]["prices"]["USD"]
            .as_f64()
            .filter(|v| *v > 0.0)
        {
            sqlx::query("INSERT INTO fx(asset,usd) VALUES('GRAM',$1) ON CONFLICT(asset) DO UPDATE SET usd=EXCLUDED.usd,updated_at=now()").bind(price).execute(&app.db).await?;
        }
    }
    Ok(())
}
