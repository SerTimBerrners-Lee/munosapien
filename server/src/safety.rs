use super::*;
use auth::User;

pub(crate) fn routes() -> Router<App> {
    Router::new()
        .route("/orders/{id}/review", post(review))
        .route("/orders/{id}/report", post(report))
        .route("/admin", get(dashboard))
        .route("/admin/cases/{id}", post(resolve))
        .route("/admin/providers/{id}", post(verify))
}
#[derive(Deserialize)]
struct Review {
    service: i16,
    connection: Option<i16>,
    picture: Option<i16>,
    note: String,
}
async fn review(
    State(app): State<App>,
    user: User,
    Path(id): Path<Uuid>,
    Json(r): Json<Review>,
) -> Api {
    let mut tx = app.db.begin().await?;
    let order = orders::lock(&mut tx, id).await?;
    let customer = order.role(&user)?;
    if order.started_at.is_none()
        || !matches!(order.status.as_str(), "completed" | "settled" | "disputed")
    {
        return Err(conflict("Оценка доступна после сеанса"));
    }
    let target = if customer {
        order.provider.unwrap()
    } else {
        order.customer
    };
    sqlx::query("INSERT INTO reviews(order_id,author,target,service,connection,picture,note) VALUES($1,$2,$3,$4,$5,$6,$7)")
  .bind(id).bind(user.id).bind(target).bind(r.service).bind(r.connection)
  .bind(if customer&&order.kind=="video"{r.picture}else{None}).bind(text_limit(&r.note,0,500)?).execute(&mut *tx).await?;
    tx.commit().await?;
    order.notify(&app);
    Ok(Json(json!({"ok":true})))
}

#[derive(Deserialize)]
struct Report {
    category: String,
    reason: String,
}
async fn report(
    State(app): State<App>,
    user: User,
    Path(id): Path<Uuid>,
    Json(r): Json<Report>,
) -> Api {
    let mut tx = app.db.begin().await?;
    let mut o = orders::lock(&mut tx, id).await?;
    let customer = o.role(&user)?;
    let target = if customer {
        o.provider.ok_or_else(denied)?
    } else {
        o.customer
    };
    let active = matches!(o.status.as_str(), "accepted" | "live" | "paused");
    if active {
        orders::finish(&mut tx, &o, Some(user.id), "completed", "report").await?;
        o = orders::lock(&mut tx, id).await?;
    }
    if o.status == "completed" && o.deadline > Utc::now() {
        sqlx::query("UPDATE orders SET status='disputed' WHERE id=$1")
            .bind(id)
            .execute(&mut *tx)
            .await?;
        orders::event(&mut tx, id, None, "disputed", "").await?;
    }
    let case:Uuid=sqlx::query_scalar("INSERT INTO cases(order_id,author,target,category,reason) VALUES($1,$2,$3,$4,$5) RETURNING id")
   .bind(id).bind(user.id).bind(target).bind(text_limit(&r.category,1,20)?).bind(text_limit(&r.reason,3,1500)?).fetch_one(&mut *tx).await?;
    tx.commit().await?;
    o.notify(&app);
    if active && !o.demo && o.kind == "video" {
        media::close(&app, id).await;
    }
    Ok(Json(json!({"id":case})))
}
async fn dashboard(State(app): State<App>, user: User) -> Api {
    user.require_admin()?;
    let cases:Vec<Value>=sqlx::query_scalar(r#"SELECT to_jsonb(c)||jsonb_build_object('target_name',a.alias,'amount',o.final_cost,'status',o.status,'task',o.task,
 'related',coalesce((SELECT jsonb_agg(jsonb_build_object('target_name',t.alias,'category',r.category,
      'reason',r.reason,'outcome',r.outcome,'resolution',r.resolution) ORDER BY r.created_at)
      FROM cases r JOIN accounts t ON t.id=r.target WHERE r.order_id=o.id AND r.id<>c.id),'[]'::jsonb),
 'events',(SELECT jsonb_agg(to_jsonb(e)) FROM (SELECT category,actor,body,code,created_at FROM events WHERE order_id=o.id ORDER BY seq DESC LIMIT 20) e))
 FROM cases c JOIN accounts a ON c.target=a.id JOIN orders o ON o.id=c.order_id
 ORDER BY c.reviewed_at NULLS FIRST,c.created_at DESC LIMIT 100"#).fetch_all(&app.db).await?;
    let providers:Vec<Value>=sqlx::query_scalar("SELECT jsonb_build_object('id',p.account_id,'alias',a.alias,'device',p.device,'equipment',p.equipment,'hands',p.verified_handsfree,'sphere',p.verified_360) FROM providers p JOIN accounts a ON p.account_id=a.id WHERE NOT a.robot AND p.equipment IS NOT NULL ORDER BY p.seen_at DESC LIMIT 100").fetch_all(&app.db).await?;
    let stats:Value=sqlx::query_scalar("SELECT jsonb_build_object('fees',coalesce((SELECT sum(delta) FROM ledger WHERE entry='fee'),0),'orders',count(*),'live',count(*) FILTER(WHERE status='live')) FROM orders").fetch_one(&app.db).await?;
    Ok(Json(
        json!({"cases":cases,"providers":providers,"stats":stats}),
    ))
}
#[derive(Deserialize)]
struct Resolve {
    upheld: bool,
    resolution: String,
    paid: Option<i64>,
    #[serde(default)]
    full_refund: bool,
}
async fn resolve(
    State(app): State<App>,
    user: User,
    Path(id): Path<Uuid>,
    Json(r): Json<Resolve>,
) -> Api {
    user.require_admin()?;
    let mut tx = app.db.begin().await?;
    let (order, target): (Uuid, Uuid) = sqlx::query_as(
        "SELECT order_id,target FROM cases WHERE id=$1 AND outcome IS NULL FOR UPDATE",
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(missing)?;
    let o = orders::lock(&mut tx, order).await?;
    if o.customer == user.id || o.provider == Some(user.id) {
        return Err(denied());
    }
    sqlx::query(
        "UPDATE cases SET outcome=$1,reviewer=$2,reviewed_at=now(),resolution=$3 WHERE id=$4",
    )
    .bind(if r.upheld { "upheld" } else { "dismissed" })
    .bind(user.id)
    .bind(text_limit(&r.resolution, 3, 800)?)
    .bind(id)
    .execute(&mut *tx)
    .await?;
    if r.upheld {
        sqlx::query("INSERT INTO penalties(account_id,order_id,reason,as_provider) VALUES($1,$2,'complaint',$3) ON CONFLICT DO NOTHING")
      .bind(target).bind(order).bind(o.provider==Some(target)).execute(&mut *tx).await?;
    }
    let others: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM cases WHERE order_id=$1 AND outcome IS NULL)",
    )
    .bind(order)
    .fetch_one(&mut *tx)
    .await?;
    if o.status == "disputed" && !others {
        let paid = r.paid.ok_or_else(|| {
            conflict("Осталась последняя жалоба. Обновите дело и подтвердите расчёт")
        })?;
        if (paid == 0 && o.final_cost > 0) != r.full_refund {
            return Err(bad("Проверьте сумму и подтвердите полный возврат"));
        }
        orders::release(&mut tx, &o, paid, Some(user.id)).await?;
    } else if r.paid.is_some() || r.full_refund {
        return Err(conflict(
            "Расчёт недоступен. Обновите дело и проверьте встречные жалобы",
        ));
    }
    tx.commit().await?;
    o.notify(&app);
    Ok(Json(json!({"ok":true})))
}
#[derive(Deserialize)]
struct Verify {
    hands: bool,
    sphere: bool,
}
async fn verify(
    State(app): State<App>,
    user: User,
    Path(id): Path<Uuid>,
    Json(p): Json<Verify>,
) -> Api {
    user.require_admin()?;
    if user.id == id {
        return Err(denied());
    }
    let changed=sqlx::query("UPDATE providers SET verified_handsfree=$1,verified_360=$2,quality=CASE WHEN quality=0 THEN 0 WHEN $2 THEN 40 WHEN $1 AND least((equipment->>'height')::int,(equipment->>'width')::int)>=1080 THEN 30 WHEN $1 THEN 20 ELSE 10 END WHERE account_id=$3 AND equipment IS NOT NULL")
   .bind(p.hands).bind(p.sphere).bind(id).execute(&app.db).await?;
    if changed.rows_affected() == 0 {
        return Err(missing());
    }
    Ok(Json(json!({"ok":true})))
}
