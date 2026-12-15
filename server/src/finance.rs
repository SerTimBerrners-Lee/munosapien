use super::*;
use auth::User;

pub(crate) async fn manifest(State(app): State<App>) -> Json<Value> {
    let name = match app.config.mode() {
        "mainnet" => "Munosapien",
        "testnet" => "Munosapien Testnet",
        _ => "Munosapien Sandbox",
    };
    Json(
        json!({"name":name,"url":app.config.origin,"iconUrl":format!("{}/wallet-icon.png",app.config.origin)}),
    )
}

pub(crate) fn routes() -> Router<App> {
    Router::new()
        .route("/wallet", get(wallet))
        .route("/wallet/transfers", post(create))
        .route("/admin/transfers", get(queue))
        .route("/admin/transfers/{id}", post(process))
}

pub(crate) async fn entry(
    tx: &mut Tx<'_>,
    account: Option<Uuid>,
    order: Option<Uuid>,
    kind: &str,
    delta: i64,
    held: i64,
    reference: &str,
) -> Api<()> {
    if let Some(id) = account {
        let n = sqlx::query("UPDATE accounts SET balance=balance+$1 WHERE id=$2 AND balance+$1>=0")
            .bind(delta)
            .bind(id)
            .execute(&mut **tx)
            .await?;
        if n.rows_affected() != 1 {
            return Err(conflict("Недостаточно GRAM на балансе"));
        }
    }
    sqlx::query("INSERT INTO ledger(account_id,order_id,entry,delta,held_delta,reference) VALUES($1,$2,$3,$4,$5,$6)")
    .bind(account).bind(order).bind(kind).bind(delta).bind(held).bind(reference).execute(&mut **tx).await?;
    Ok(())
}
pub(crate) fn raw_address(s: &str) -> Api<String> {
    let body = s
        .strip_prefix("0:")
        .ok_or_else(|| bad("Укажите адрес кошелька 0:…"))?;
    if body.len() != 64
        || !body.chars().all(|c| c.is_ascii_hexdigit())
        || body.chars().all(|c| c == '0')
    {
        return Err(bad("Проверьте адрес кошелька"));
    }
    Ok(s.to_ascii_lowercase())
}

async fn wallet(State(app): State<App>, user: User) -> Api {
    let ledger:Vec<Value>=sqlx::query_scalar("SELECT to_jsonb(l)-'reference'-'account_id' FROM ledger l WHERE account_id=$1 ORDER BY id DESC LIMIT 100").bind(user.id).fetch_all(&app.db).await?;
    let transfers:Vec<Value>=sqlx::query_scalar("SELECT to_jsonb(t)-'request_key'-'signing_by'-'checked_until' FROM transfers t WHERE account_id=$1 ORDER BY created_at DESC LIMIT 50").bind(user.id).fetch_all(&app.db).await?;
    Ok(Json(
        json!({"ledger":ledger,"transfers":transfers,"sandbox":app.config.sandbox,"treasury":app.config.treasury}),
    ))
}

#[derive(Deserialize)]
struct Transfer {
    request_key: Uuid,
    amount: i64,
    address: String,
    direction: String,
}
async fn create(State(app): State<App>, user: User, Json(input): Json<Transfer>) -> Api {
    if app.config.sandbox {
        return Err(conflict("Учебный баланс изолирован от блокчейна"));
    }
    let treasury = app
        .config
        .treasury
        .clone()
        .ok_or_else(|| unavailable("Кошелёк тестовой сети не настроен"))?;
    app.limit(&format!("transfer:{}", user.id), 10, 60).await?;
    let addr = raw_address(&input.address)?;
    if treasury == addr
        || !matches!(input.direction.as_str(), "deposit" | "withdrawal")
        || !(10_000_000..=pricing::MAX_RATE).contains(&input.amount)
    {
        return Err(bad("Проверьте сумму или кошелёк"));
    }
    let withdraw = input.direction == "withdrawal";
    let (src, dest) = if withdraw {
        (treasury, addr)
    } else {
        (addr, treasury)
    };
    let mut tx = app.db.begin().await?;
    let created:Option<Uuid>=sqlx::query_scalar("INSERT INTO transfers(account_id,request_key,direction,amount,src,dest,status) VALUES($1,$2,$3,$4,$5,$6,'pending') ON CONFLICT(account_id,request_key) DO NOTHING RETURNING id")
   .bind(user.id).bind(input.request_key).bind(&input.direction).bind(input.amount).bind(&src).bind(&dest).fetch_optional(&mut *tx).await?;
    if let Some(id) = created
        && withdraw
    {
        entry(
            &mut tx,
            Some(user.id),
            None,
            "withdrawal",
            -input.amount,
            0,
            &format!("withdraw:{id}"),
        )
        .await?;
    }
    let result:Value=sqlx::query_scalar("SELECT to_jsonb(t)-'request_key'-'signing_by'-'checked_until' FROM transfers t WHERE account_id=$1 AND request_key=$2").bind(user.id).bind(input.request_key).fetch_one(&mut *tx).await?;
    if result["amount"] != input.amount
        || result["direction"] != input.direction
        || result["src"] != src
        || result["dest"] != dest
    {
        return Err(conflict("Эта заявка содержит другие реквизиты"));
    }
    tx.commit().await?;
    Ok(Json(result))
}

async fn queue(State(app): State<App>, user: User) -> Api {
    user.require_admin()?;
    let items:Vec<Value>=sqlx::query_scalar("SELECT to_jsonb(t)-'request_key' FROM transfers t WHERE direction='withdrawal' AND status IN ('pending','signing') ORDER BY created_at LIMIT 100").fetch_all(&app.db).await?;
    Ok(Json(json!(items)))
}
#[derive(Deserialize)]
struct Decision {
    action: String,
}
async fn process(
    State(app): State<App>,
    user: User,
    Path(id): Path<Uuid>,
    Json(d): Json<Decision>,
) -> Api {
    user.require_admin()?;
    let mut tx = app.db.begin().await?;
    if d.action == "wallet_rejected" {
        // Explicit, local rejection only. Never retry a timeout automatically.
        let updated=sqlx::query("UPDATE transfers SET status='pending',signing_by=NULL,signing_at=NULL WHERE id=$1
      AND direction='withdrawal' AND status='signing' AND signing_by=$2 AND signing_at>now()-interval '5 minutes'")
        .bind(id).bind(user.id).execute(&mut *tx).await?;
        if updated.rows_affected() != 1 {
            return Err(conflict("Проверьте состояние перевода в сети"));
        }
        tx.commit().await?;
        return Ok(Json(json!({"status":"pending"})));
    }
    let (owner,amount):(Uuid,i64)=sqlx::query_as("SELECT account_id,amount FROM transfers WHERE id=$1 AND direction='withdrawal' AND status='pending' FOR UPDATE").bind(id).fetch_optional(&mut *tx).await?.ok_or_else(||conflict("Заявка уже обработана"))?;
    let state = match d.action.as_str() {
        "sign" => "signing",
        "reject" => {
            entry(
                &mut tx,
                Some(owner),
                None,
                "refund",
                amount,
                0,
                &format!("reject:{id}"),
            )
            .await?;
            "rejected"
        }
        _ => return Err(bad("Действие недоступно")),
    };
    sqlx::query("UPDATE transfers SET status=$1,signing_by=CASE WHEN $1='signing' THEN $3 END,
     signing_at=CASE WHEN $1='signing' THEN now() END,processed_at=CASE WHEN $1='rejected' THEN now() END WHERE id=$2")
     .bind(state).bind(id).bind(user.id).execute(&mut *tx).await?;
    tx.commit().await?;
    app.notify(vec![owner], json!({"type":"wallet"}));
    Ok(Json(json!({"status":state})))
}

#[derive(FromRow)]
struct Invoice {
    id: Uuid,
    account_id: Uuid,
    amount: i64,
    direction: String,
    src: String,
    dest: String,
    created_at: DateTime<Utc>,
    checked_until: Option<i64>,
}

impl Invoice {
    fn valid(&self, t: &Value) -> bool {
        let msg = &t["in_msg"];
        let descr = &t["description"];
        let comment = format!("muno:{}", self.id);
        let transfer =
            msg["message_content"]["decoded"]["comment"].as_str() == Some(comment.as_str());
        transfer
            && t["emulated"] == false
            && t["finality"] == "finalized"
            && msg["message_content"]["decoded"]["@type"] == "text_comment"
            && msg["opcode"] == "0x00000000"
            && msg["source"]
                .as_str()
                .is_some_and(|s| s.eq_ignore_ascii_case(&self.src))
            && msg["destination"]
                .as_str()
                .is_some_and(|s| s.eq_ignore_ascii_case(&self.dest))
            && t["account"]
                .as_str()
                .is_some_and(|s| s.eq_ignore_ascii_case(&self.dest))
            && msg["bounced"] == false
            && msg["value"].as_str().and_then(|s| s.parse::<i64>().ok()) == Some(self.amount)
            && t["now"]
                .as_i64()
                .is_some_and(|v| v >= self.created_at.timestamp() - 30)
            && t["mc_block_seqno"].as_u64().unwrap_or_default() > 0
            && descr["aborted"] == false
            && descr["compute_ph"]["success"] == true
            && descr["action"]["success"] == true
            && t["hash"].as_str().is_some_and(|s| !s.is_empty())
    }

    async fn confirm(&self, app: &App, t: &Value) -> anyhow::Result<bool> {
        if !self.valid(t) {
            return Ok(false);
        }
        let mut tx = app.db.begin().await?;
        let result=sqlx::query("UPDATE transfers SET status='confirmed',processed_at=now(),hash=$1 WHERE id=$2
        AND ((direction='deposit' AND status='pending') OR (direction='withdrawal' AND status='signing'))")
        .bind(t["hash"].as_str()).bind(self.id).execute(&mut *tx).await?;
        if result.rows_affected() != 1 {
            return Ok(false);
        }
        if self.direction == "deposit" {
            entry(
                &mut tx,
                Some(self.account_id),
                None,
                "deposit",
                self.amount,
                0,
                &format!("deposit:{}", self.id),
            )
            .await
            .map_err(|_| anyhow::anyhow!("deposit failed"))?;
        }
        tx.commit().await?;
        app.notify(vec![self.account_id], json!({"type":"wallet"}));
        Ok(true)
    }
}

async fn sync(app: &App) -> anyhow::Result<()> {
    let transfers:Vec<Invoice>=sqlx::query_as("SELECT * FROM transfers WHERE (status='pending' AND direction='deposit') OR status='signing' ORDER BY created_at").fetch_all(&app.db).await?;
    let mut groups = std::collections::BTreeMap::new();
    for t in &transfers {
        groups.entry(&t.dest).or_insert_with(Vec::new).push(t);
    }
    for (dest, mut pending) in groups {
        let from = (pending
            .iter()
            .map(|t| t.checked_until.unwrap_or(t.created_at.timestamp()))
            .min()
            .unwrap()
            - 120)
            .to_string();
        let until = Utc::now().timestamp();
        let mut finalized_through = 0;
        let mut offset = 0;
        while !pending.is_empty() {
            let mut req = app.client.get(app.config.toncenter()).query(&[
                ("account", dest.as_str()),
                ("limit", "100"),
                ("sort", "desc"),
                ("start_utime", &from),
                ("end_utime", &until.to_string()),
                ("offset", &offset.to_string()),
            ]);
            if !env("TONCENTER_API_KEY").is_empty() {
                req = req.header("X-API-Key", env("TONCENTER_API_KEY"))
            }
            let data: Value = req.send().await?.error_for_status()?.json().await?;
            let txs = data["transactions"]
                .as_array()
                .ok_or_else(|| anyhow::anyhow!("txs missing"))?;
            for t in txs {
                if t["emulated"] == false && t["finality"] == "finalized" {
                    finalized_through =
                        finalized_through.max(t["now"].as_i64().unwrap_or_default().min(until));
                }
                let Some(index) = pending.iter().position(|v| v.valid(t)) else {
                    continue;
                };
                let v = pending.remove(index);
                v.confirm(app, t).await?;
            }
            if txs.len() < 100 {
                break;
            }
            offset += 100;
            tokio::time::sleep(std::time::Duration::from_secs(2)).await;
        }
        if !pending.is_empty() && finalized_through > 0 {
            let ids = pending.iter().map(|t| t.id).collect::<Vec<_>>();
            sqlx::query("UPDATE transfers SET checked_until=$1 WHERE id=ANY($2)")
                .bind(finalized_through)
                .bind(&ids)
                .execute(&app.db)
                .await?;
        }
    }
    Ok(())
}

pub fn worker(app: App) {
    if app.config.sandbox || app.config.treasury.is_none() || env("DISABLE_NETWORK") == "1" {
        return;
    }
    tokio::spawn(async move {
        loop {
            if sync(&app).await.is_err() {
                tracing::warn!("TON payment verification delayed");
            }
            tokio::time::sleep(std::time::Duration::from_secs(20)).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn address(letter: &str) -> String {
        format!("0:{}", letter.repeat(64))
    }
    fn receipt(invoice: &Invoice) -> Value {
        json!({
          "now":invoice.created_at.timestamp(),
          "account":invoice.dest.to_uppercase(),
          "hash":format!("hash-{}",invoice.id),
          "mc_block_seqno":55555,
          "emulated":false,"finality":"finalized",
          "in_msg":{
            "opcode":"0x00000000","value":invoice.amount.to_string(),
            "bounced":false,"source":invoice.src.to_uppercase(),"destination":invoice.dest,
            "message_content":{"decoded":{"@type":"text_comment","comment":format!("muno:{}",invoice.id)}}
          },
          "description":{"aborted":false,"compute_ph":{"success":true},"action":{"success":true}}
        })
    }

    #[test]
    fn receipt_requires_an_exact_match() {
        let invoice = Invoice {
            id: Uuid::new_v4(),
            account_id: Uuid::new_v4(),
            amount: 42_000_000,
            direction: "deposit".into(),
            src: address("b"),
            dest: address("c"),
            created_at: Utc::now(),
            checked_until: None,
        };
        let verified = receipt(&invoice);
        assert!(invoice.valid(&verified));
        for (path, changed) in [
            ("/in_msg/bounced", json!(true)),
            ("/in_msg/source", json!(address("a"))),
            ("/in_msg/destination", json!(address("a"))),
            ("/in_msg/value", json!("42000001")),
            ("/in_msg/message_content/decoded/comment", json!("other")),
            ("/in_msg/message_content/decoded/@type", json!("empty_cell")),
            ("/description/compute_ph/success", json!(false)),
            ("/description/aborted", json!(true)),
            ("/description/action/success", json!(false)),
            ("/mc_block_seqno", json!(0)),
            ("/now", json!(0)),
            ("/account", json!(address("a"))),
            ("/emulated", json!(true)),
            ("/finality", json!("pending")),
            ("/hash", json!("")),
        ] {
            let mut altered = verified.clone();
            *altered.pointer_mut(path).unwrap() = changed;
            assert!(!invoice.valid(&altered), "{path}");
        }
        assert!(raw_address(&address("0")).is_err());
        assert_eq!(raw_address(&address("A")).unwrap(), address("a"));
    }

    fn session(id: Uuid, admin: bool) -> User {
        User {
            id,
            admin,
            agent: None,
            session: String::new(),
            lang: "ru".into(),
        }
    }

    #[sqlx::test(migrations = "./migrations")]
    async fn ledger_only_credits_confirmed_receipts_once(db: PgPool) {
        assert!(
            sqlx::query_scalar::<_, String>("SELECT current_database()")
                .fetch_one(&db)
                .await
                .unwrap()
                .starts_with("_sqlx_test")
        );
        let mut cfg = Config::load().unwrap();
        assert!(cfg.sandbox);
        // No workers, no remote chain. The treasury and all receipts are synthetic.
        cfg.sandbox = false;
        cfg.treasury = Some(address("c"));
        let app = App::with_pool(cfg, db.clone()).await.unwrap();
        let id=sqlx::query_scalar("INSERT INTO accounts(alias,email,password_hash) VALUES('Payer','deposit@muno.test','-') RETURNING id").fetch_one(&db).await.unwrap();
        let operator=sqlx::query_scalar("INSERT INTO accounts(alias,email,password_hash,admin) VALUES('Operator','admin@muno.test','-',true) RETURNING id").fetch_one(&db).await.unwrap();
        let owner = session(id, false);
        let admin = session(operator, true);
        let client = |direction: &str, amount: i64, request_key: Uuid| {
            create(
                State(app.clone()),
                owner.clone(),
                Json(Transfer {
                    request_key,
                    amount,
                    address: address("a"),
                    direction: direction.to_string(),
                }),
            )
        };
        let balance = || {
            sqlx::query_scalar::<_, i64>("SELECT balance FROM accounts WHERE id=$1")
                .bind(id)
                .fetch_one(&db)
        };
        let key = Uuid::new_v4();
        let t = client("deposit", 2 * pricing::GRAM, key).await.unwrap().0;
        assert_eq!(balance().await.unwrap(), 0);
        let invoice: Invoice = sqlx::query_as("SELECT * FROM transfers WHERE request_key=$1")
            .bind(key)
            .fetch_one(&db)
            .await
            .unwrap();
        assert_eq!(t["id"], json!(invoice.id));
        assert!(client("deposit", 3 * pricing::GRAM, key).await.is_err());
        let signed = receipt(&invoice);
        let (one, two) = tokio::join!(
            invoice.confirm(&app, &signed),
            invoice.confirm(&app, &signed)
        );
        assert_ne!(one.unwrap(), two.unwrap());
        assert_eq!(balance().await.unwrap(), 2 * pricing::GRAM);

        let key = Uuid::new_v4();
        let transfer = client("withdrawal", pricing::GRAM, key).await.unwrap().0;
        let withdrawal: Uuid = serde_json::from_value(transfer["id"].clone()).unwrap();
        let _ = client("withdrawal", pricing::GRAM, key).await.unwrap();
        assert_eq!(balance().await.unwrap(), pricing::GRAM);
        let decide = |who: &User, action: &str| {
            process(
                State(app.clone()),
                who.clone(),
                Path(withdrawal),
                Json(Decision {
                    action: action.to_owned(),
                }),
            )
        };
        assert!(decide(&owner, "sign").await.is_err());
        assert_eq!(decide(&admin, "sign").await.unwrap().0["status"], "signing");
        assert!(decide(&admin, "sign").await.is_err());
        assert!(decide(&admin, "reject").await.is_err());
        assert_eq!(
            decide(&admin, "wallet_rejected").await.unwrap().0["status"],
            "pending"
        );
        assert_eq!(
            decide(&admin, "reject").await.unwrap().0["status"],
            "rejected"
        );
        assert_eq!(balance().await.unwrap(), 2 * pricing::GRAM);
        assert!(decide(&admin, "reject").await.is_err());
        assert!(
            client("withdrawal", 3 * pricing::GRAM, Uuid::new_v4())
                .await
                .is_err()
        );

        let key = Uuid::new_v4();
        let _ = client("withdrawal", pricing::GRAM, key).await.unwrap();
        let invoice: Invoice = sqlx::query_as("SELECT * FROM transfers WHERE request_key=$1")
            .bind(key)
            .fetch_one(&db)
            .await
            .unwrap();
        let outgoing = receipt(&invoice);
        assert!(!invoice.confirm(&app, &outgoing).await.unwrap());
        let _ = process(
            State(app.clone()),
            admin,
            Path(invoice.id),
            Json(Decision {
                action: "sign".into(),
            }),
        )
        .await
        .unwrap();
        assert!(invoice.confirm(&app, &outgoing).await.unwrap());
        assert_eq!(balance().await.unwrap(), pricing::GRAM);
    }
}
