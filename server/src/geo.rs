use super::*;
use std::io::Read;
use std::sync::LazyLock;

struct City {
    slug: String,
    iso: String,
    alpha3: String,
    country: String,
    name: String,
    zone: String,
    lat: f64,
    lon: f64,
    vector: [f64; 3],
    search: String,
    region: String,
}

fn unit(lat: f64, lon: f64) -> [f64; 3] {
    let (a, b) = lat.to_radians().sin_cos();
    let (x, y) = lon.to_radians().sin_cos();
    [b * y, b * x, a]
}

fn distance2(a: [f64; 3], b: [f64; 3]) -> f64 {
    (a[0] - b[0]).powi(2) + (a[1] - b[1]).powi(2) + (a[2] - b[2]).powi(2)
}

fn normalize(text: &str) -> String {
    text.to_lowercase()
        .replace('ё', "е")
        .split(|c: char| !c.is_alphanumeric())
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}

static WORLD: LazyLock<Vec<City>> = LazyLock::new(|| {
    let mut buffer = String::new();
    flate2::read::GzDecoder::new(&include_bytes!("../data/world.tsv.gz")[..])
        .read_to_string(&mut buffer)
        .expect("Bundled GeoNames directory");

    buffer
        .lines()
        .map(|line| {
            let row: Vec<_> = line.split('\t').collect();
            let lat = row[9].parse().expect("latitude");
            let lon = row[10].parse().expect("longitude");
            City {
                slug: format!("gn-{}", row[0]),
                iso: row[1].into(),
                alpha3: row[2].into(),
                name: row[5].into(),
                country: row[3].into(),
                zone: row[11].into(),
                lat,
                lon,
                vector: unit(lat, lon),
                search: row[5..9]
                    .iter()
                    .map(|s| normalize(s))
                    .collect::<Vec<_>>()
                    .join("\t"),
                region: format!(
                    "{}\t{}\t{}\t{}",
                    normalize(row[3]),
                    normalize(row[4]),
                    row[1].to_lowercase(),
                    row[2].to_lowercase()
                ),
            }
        })
        .collect()
});

pub fn warm() {
    LazyLock::force(&WORLD);
}

pub fn countries() -> std::collections::BTreeMap<&'static str, &'static str> {
    WORLD
        .iter()
        .map(|c| (c.alpha3.as_str(), c.iso.as_str()))
        .collect()
}

fn closest(lat: f64, lon: f64) -> Option<&'static City> {
    let point = unit(lat, lon);
    let mut best = None;
    // Do not infer the regional wage of a settlement over 100 km away.
    let mut distance = (100.0_f64 / 6371.0).powi(2);
    for city in WORLD.iter() {
        let d = distance2(point, city.vector);
        if d < distance {
            best = Some(city);
            distance = d;
        }
    }
    best
}

pub fn find(text: &str) -> Vec<Value> {
    let q = normalize(text);
    if q.chars().count() < 2 {
        return Vec::new();
    }
    let mut matches = [vec![], vec![], vec![], vec![]];
    let (part, region) = text
        .split_once(',')
        .map_or((q.as_str(), None), |(a, b)| (a.trim(), Some(normalize(b))));
    let part = normalize(part);
    for c in WORLD.iter() {
        if region.as_ref().is_some_and(|s| !c.region.contains(s)) {
            continue;
        }
        let rank = if c.search.split('\t').any(|s| s == part) {
            0
        } else if c.search.split('\t').any(|s| s.starts_with(&part)) {
            1
        } else if c.region.split('\t').any(|s| s.starts_with(&part)) {
            2
        } else if c.search.contains(&part) {
            3
        } else {
            continue;
        };
        if matches[rank].len() < 10 {
            matches[rank].push(c)
        }
    }
    matches.into_iter().flatten().take(10).map(|c|json!({
        "name":format!("{}, {}",c.name,c.country),"lat":c.lat,"lon":c.lon,
        "area":{"slug":c.slug,"name":c.name,"country":c.country,"district":c.name,"iso":c.iso,"zone":c.zone,"lat":c.lat,"lon":c.lon,"online":0}
    })).collect()
}

/// Only canonical codes from the directory enter provider and order records.
pub async fn resolve(app: &App, requested: Option<&str>, lat: f64, lon: f64) -> Api<String> {
    people::coordinates(lat, lon)?;
    let featured:Option<String>=sqlx::query_scalar("SELECT slug FROM cities WHERE weight<100 AND
        ST_DWithin(ST_SetSRID(ST_MakePoint(lon,lat),4326)::geography,ST_SetSRID(ST_MakePoint($1,$2),4326)::geography,20000)
        AND ($3::text IS NULL OR slug=$3) ORDER BY weight LIMIT 1")
        .bind(lon).bind(lat).bind(requested).fetch_optional(&app.db).await?;
    if let Some(slug) = featured {
        return Ok(slug);
    }
    let point = unit(lat, lon);
    let chosen = requested.filter(|s| s.starts_with("gn-")).and_then(|slug| {
        WORLD
            .iter()
            .find(|c| c.slug == slug && distance2(c.vector, point) < (20.0_f64 / 6371.0).powi(2))
    });
    if let Some(c) = chosen.or_else(|| closest(lat, lon)) {
        sqlx::query(
            "INSERT INTO cities(slug,name,country,iso,district,zone,lat,lon,weight)
            VALUES($1,$2,$3,$4,$2,$5,$6,$7,100) ON CONFLICT DO NOTHING",
        )
        .bind(&c.slug)
        .bind(&c.name)
        .bind(&c.country)
        .bind(&c.iso)
        .bind(&c.zone)
        .bind(c.lat)
        .bind(c.lon)
        .execute(&app.db)
        .await?;
        return Ok(c.slug.clone());
    }
    sqlx::query("INSERT INTO cities VALUES('pin','Точка на карте','','ZZ','','UTC',0,0,101) ON CONFLICT DO NOTHING")
        .execute(&app.db).await?;
    Ok("pin".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn international_search() {
        assert!(WORLD.len() > 30000);
        for term in ["Moscow", "Москва", "Москва, Россия"] {
            let result = find(term);
            assert_eq!(result[0]["area"]["slug"], "gn-524901", "{term}");
            assert_eq!(result[0]["area"]["zone"], "Europe/Moscow");
        }
        assert_eq!(find("Reykjavík")[0]["area"]["iso"], "IS");
        assert_eq!(closest(55.7558, 37.6173).unwrap().iso, "RU");
        assert!(closest(0., 0.).is_none());
        assert_eq!(countries().get("JPN"), Some(&"JP"));
    }
}
