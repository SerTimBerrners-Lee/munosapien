use super::*;
use auth::User;
use pricing::{MAX_RATE, quote};

pub(crate) fn routes() -> Router<App> {
    Router::new()
        .route("/orders", post(create_http).get(list_http))
        .route("/orders/{id}", get(detail_http))
        .route("/orders/{id}/actions", post(act_http))
        .route("/orders/{id}/progress", post(progress))
        .route("/orders/{id}/beat", post(beat))
}

#[derive(Clone, FromRow, Debug)]
pub(crate) struct Order {
    pub id: Uuid,
    pub city: String,
    pub customer: Uuid,
    pub provider: Option<Uuid>,
    pub status: String,
    pub kind: String,
    pub duration: i32,
    pub amount: i64,
    pub rate: Option<i64>,
    pub final_cost: i64,
    pub scheduled_at: DateTime<Utc>,
    pub deadline: DateTime<Utc>,
    pub elapsed: i32,
    pub timer_start: Option<DateTime<Utc>>,
    pub started_at: Option<DateTime<Utc>>,
    pub ready_at: Option<DateTime<Utc>>,
    pub paused_by: Option<Uuid>,
    pub control_version: i64,
    pub demo: bool,
    pub location_version: i64,
    pub agent_id: Option<Uuid>,
    pub taken_over: bool,
    pub personal_extra: i64,
    pub customer_seen: Option<DateTime<Utc>>,
    pub provider_seen: Option<DateTime<Utc>>,
}
impl Order {
    pub fn authorize(&self, user: &User) -> Api<()> {
        if self.customer != user.id && Some(user.id) != self.provider {
            return Err(denied());
        }
        if user.agent.is_some() && (self.agent_id != user.agent || self.taken_over) {
            return Err(denied());
        }
        Ok(())
    }
    pub fn role(&self, user: &User) -> Api<bool> {
        self.authorize(user)?;
        Ok(self.customer == user.id)
    }
    pub fn seconds(&self, now: DateTime<Utc>) -> i32 {
        (self.elapsed
            + self
                .timer_start
                .map_or(0, |t| (now - t).num_seconds().max(0) as i32))
        .min(self.duration)
    }
    // The original agent reservation covers the first minutes. A personal
    // top-up only consumes the owner's wallet, never the agent's allowance.
    async fn refund_allowance(&self, tx: &mut Tx<'_>, before: i64, after: i64) -> Api<()> {
        let funded = self.amount - self.personal_extra;
        let refund = before.min(funded) - after.min(funded);
        if refund > 0 {
            rights::charge(tx, self.agent_id, -refund).await?;
        }
        Ok(())
    }
    // Bill no later than the last confirmed contact if a participant disappeared.
    // A delegated errand can continue while its customer is offline.
    fn observed_until(&self, now: DateTime<Utc>) -> DateTime<Utc> {
        if self.status != "live" {
            return now;
        }
        let (last, limit) = match (self.kind.as_str(), self.demo) {
            ("video", false) => (self.customer_seen.min(self.provider_seen), 22),
            ("video", true) => (self.customer_seen, 22),
            (_, false) => (self.provider_seen, 90),
            (_, true) => (None, 90),
        };
        let connected = last
            .filter(|at| *at <= now - Duration::seconds(limit))
            .unwrap_or(now);
        connected.min(self.deadline)
    }
    pub fn notify(&self, app: &App) {
        let mut users = vec![self.customer];
        users.extend(self.provider);
        app.notify(users, json!({"type":"order","id":self.id}));
    }
}

pub(crate) async fn lock(tx: &mut Tx<'_>, id: Uuid) -> Api<Order> {
    sqlx::query_as("SELECT * FROM orders WHERE id=$1 FOR UPDATE")
        .bind(id)
        .fetch_optional(&mut **tx)
        .await?
        .ok_or_else(missing)
}
pub(crate) async fn event(
    tx: &mut Tx<'_>,
    id: Uuid,
    actor: Option<Uuid>,
    code: &str,
    body: &str,
) -> Api<()> {
    sqlx::query(
        "INSERT INTO events(order_id,actor,category,code,body) VALUES($1,$2,'status',$3,$4)",
    )
    .bind(id)
    .bind(actor)
    .bind(code)
    .bind(body)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

#[derive(Deserialize, Clone)]
pub(crate) struct Create {
    pub request_key: Uuid,
    pub provider: Option<Uuid>,
    pub eta: Option<i32>,
    pub city: String,
    pub label: String,
    pub lat: f64,
    pub lon: f64,
    pub minutes: i32,
    pub budget: i64,
    pub task: String,
    pub kind: String,
    pub scheduled_at: Option<DateTime<Utc>>,
}

async fn create_http(State(app): State<App>, user: User, Json(input): Json<Create>) -> Api {
    Ok(Json(create(&app, &user, input).await?))
}
pub(crate) async fn create(app: &App, user: &User, input: Create) -> Api<Value> {
    app.limit(&format!("orders:{}", user.id), 30, 60).await?;
    if let Some(id) =
        sqlx::query_scalar("SELECT id FROM orders WHERE customer=$1 AND request_key=$2")
            .bind(user.id)
            .bind(input.request_key)
            .fetch_optional(&app.db)
            .await?
    {
        return detail(app, user, id).await;
    }
    people::coordinates(input.lat, input.lon)?;
    let label = text_limit(&input.label, 1, 160)?;
    let task = text_limit(&input.task, 1, 650)?;
    if input.provider == Some(user.id) {
        return Err(bad("Нельзя заказать услугу у себя"));
    }
    if ![15, 30, 60, 120].contains(&input.minutes)
        || !matches!(input.kind.as_str(), "errand" | "video")
        || input.budget <= 0
        || input.budget > 2 * MAX_RATE
    {
        return Err(bad("Проверьте время, тип услуги и сумму"));
    }
    let duration = input.minutes * 60;
    let now = Utc::now();
    let when = input.scheduled_at.unwrap_or(now);
    if when < now - Duration::minutes(1) || when > now + Duration::days(30) {
        return Err(bad("Выберите время в ближайшие 30 дней"));
    }
    let label = commands::safe_label(label)?;
    if label.contains(['\n', '@', '<', '>']) {
        return Err(bad("Проверьте название места"));
    }
    let normalized =
        commands::brief(app, task, &user.lang, input.provider, input.lat, input.lon).await?;
    let city = geo::resolve(app, Some(&input.city), input.lat, input.lon).await?;
    let mut tx = app.db.begin().await?;
    let mut amount = input.budget;
    let mut hourly = None;
    let mut quoted_eta = None;
    let mut demo = false;
    if let Some(provider) = input.provider {
        let (price,robot,max_minutes,eta):(i64,bool,i32,i32)=sqlx::query_as(r#"SELECT hourly,robot,max_minutes,eta FROM available
     WHERE account_id=$1 AND ST_DWithin(position,ST_SetSRID(ST_MakePoint($2,$3),4326)::geography,30500)
     AND fits_booking(timezone,from_hour,to_hour,$4,$5,eta,$6) AND free_period(account_id,$4,$5,eta)"#)
       .bind(provider).bind(input.lon).bind(input.lat).bind(when).bind(duration).bind(input.kind == "video").fetch_optional(&mut *tx).await?
       .ok_or_else(||conflict("Исполнитель сейчас недоступен"))?;
        if max_minutes < input.minutes {
            return Err(bad("Исполнитель доступен на меньшее время"));
        }
        amount = quote(price, duration);
        if amount != input.budget {
            return Err(conflict("Цена изменилась. Проверьте стоимость"));
        }
        if input.eta.is_some_and(|expected| expected != eta) {
            return Err(conflict("Изменилось время подключения. Проверьте условия"));
        }
        quoted_eta = Some(eta);
        hourly = Some(price);
        demo = robot;
    }
    if input.kind == "video" {
        // Open requests can still match someone with a one-minute ETA.
        let free: bool = sqlx::query_scalar("SELECT free_period($1,$2,$3,$4)")
            .bind(user.id)
            .bind(when)
            .bind(duration)
            .bind(quoted_eta.unwrap_or(1))
            .fetch_one(&mut *tx)
            .await?;
        if !free {
            return Err(conflict(
                "На это время уже есть заказ. Выберите другое время",
            ));
        }
    }
    let status = if input.provider.is_some() {
        "pending"
    } else {
        "open"
    };
    let deadline = when
        + if input.provider.is_some() {
            Duration::seconds(60)
        } else {
            Duration::minutes(30)
        };
    let id:Option<Uuid>=sqlx::query_scalar(r#"INSERT INTO orders
 (customer,provider,request_key,city,label,target,task,kind,status,duration,amount,original_amount,rate,scheduled_at,deadline,demo,agent_id,task_local,task_code,quoted_eta)
 VALUES($1,$2,$3,$4,$5,ST_SetSRID(ST_MakePoint($6,$7),4326)::geography,$8,$9,$10,$11,$12,$12,$13,$14,$15,$16,$17,$18,$19,$20)
 ON CONFLICT(customer,request_key) DO NOTHING RETURNING id"#)
   .bind(user.id).bind(input.provider).bind(input.request_key).bind(city).bind(label).bind(input.lon).bind(input.lat)
   .bind(normalized.body).bind(input.kind).bind(status).bind(duration).bind(amount).bind(hourly).bind(when).bind(deadline).bind(demo).bind(user.agent)
   .bind(normalized.translations).bind(normalized.code).bind(quoted_eta)
   .fetch_optional(&mut *tx).await?;
    let Some(id) = id else {
        let id = sqlx::query_scalar("SELECT id FROM orders WHERE customer=$1 AND request_key=$2")
            .bind(user.id)
            .bind(input.request_key)
            .fetch_one(&mut *tx)
            .await?;
        tx.commit().await?;
        return detail(app, user, id).await;
    };
    rights::charge(&mut tx, user.agent, amount).await?;
    finance::entry(
        &mut tx,
        Some(user.id),
        Some(id),
        "hold",
        -amount,
        amount,
        &format!("hold:{id}"),
    )
    .await?;
    event(&mut tx, id, Some(user.id), status, "").await?;
    let order = lock(&mut tx, id).await?;
    tx.commit().await?;
    order.notify(app);
    if order.provider.is_none() {
        app.notify(vec![], json!({"type":"offers"}));
    }
    detail(app, user, id).await
}

const CARD: &str = r#"SELECT jsonb_build_object(
 'id',o.id,'customer',o.customer,'provider',o.provider,'city',o.city,
 'label',CASE WHEN o.customer=$1 THEN o.label
    WHEN location.weight<100 THEN location.district||', '||location.name
    ELSE concat_ws(', ',location.name,nullif(location.country,'')) END,
 'lat',CASE WHEN o.customer=$1 OR (o.provider=$1 AND o.accepted_at IS NOT NULL) THEN ST_Y(o.target::geometry) ELSE round(ST_Y(o.target::geometry)::numeric,3) END,
 'lon',CASE WHEN o.customer=$1 OR (o.provider=$1 AND o.accepted_at IS NOT NULL) THEN ST_X(o.target::geometry) ELSE round(ST_X(o.target::geometry)::numeric,3) END,
 'task',coalesce(o.task_local->>(SELECT lang FROM accounts WHERE id=$1),o.task),'kind',o.kind,'status',o.status,'duration',o.duration,
 'amount',o.amount,'rate',o.rate,'elapsed',o.elapsed,'final_cost',o.final_cost,'fee',o.fee,'timer_start',o.timer_start,
 'reserved',CASE WHEN o.customer=$1 THEN o.original_amount ELSE o.amount END,
 'reason_text',CASE WHEN o.reason='timeout' AND o.status='completed' THEN 'Время сеанса истекло'
    WHEN o.reason='timeout' AND o.ready_at IS NOT NULL THEN 'Заказчик не подтвердил подключение'
    WHEN o.reason='timeout' AND o.accepted_at IS NOT NULL THEN 'Исполнитель не подключился вовремя'
    WHEN o.reason='timeout' THEN 'Время ожидания истекло'
    WHEN o.reason='safety' THEN 'Экстренная остановка'
    WHEN o.reason='report' THEN 'Подана жалоба'
    WHEN o.reason='unavailable' THEN 'Исполнитель недоступен'
    WHEN o.status='cancelled' THEN nullif(o.reason,'') END,
 'scheduled_at',o.scheduled_at,'created_at',o.created_at,'accepted_at',o.accepted_at,'started_at',o.started_at,
 'ended_at',o.ended_at,'ready_at',o.ready_at,'deadline',o.deadline,'reason',o.reason,'demo',o.demo,
 'customer_name',a.alias,'provider_name',b.alias,'device',p.device,'my_role',CASE WHEN o.customer=$1 THEN 'customer' ELSE 'provider' END,
 'customer_rating',CASE WHEN o.customer<>$1 AND (cs.reviews>0 OR cs.faults>0) THEN cs.rating END,
 'my_review',EXISTS(SELECT 1 FROM reviews r WHERE r.order_id=o.id AND r.author=$1),
 'my_case',(SELECT jsonb_build_object('id',r.id,'outcome',r.outcome,'resolution',r.resolution) FROM cases r WHERE r.order_id=o.id AND r.author=$1),
 'location_version',CASE WHEN o.provider=$1 THEN o.location_version END,
 'progress',CASE WHEN o.status IN ('live','accepted') THEN
    (o.progress-'anchor'-'nearest'-'last_move') ||
    jsonb_build_object('age_seconds',greatest(0,floor(extract(epoch FROM now()))::bigint-(o.progress->>'at')::bigint)) ||
    CASE WHEN extract(epoch FROM now())-(o.progress->>'at')::bigint>45
    THEN '{"status":"stale"}'::jsonb ELSE '{}'::jsonb END END,'server_time',now(),
 'control_version',o.control_version,'paused_by',o.paused_by,'eta',o.quoted_eta,'demo_scene',o.demo_scene,
 'delegated',o.customer=$1 AND o.agent_id IS NOT NULL AND NOT o.taken_over
 ) FROM orders o JOIN cities location ON o.city=location.slug JOIN accounts a ON o.customer=a.id LEFT JOIN accounts b ON b.id=o.provider
 LEFT JOIN providers p ON p.account_id=b.id
 LEFT JOIN scores cs ON cs.id=a.id AND NOT cs.as_provider AND o.customer<>$1 "#;

pub(crate) async fn list(app: &App, user: &User) -> Api<Value> {
    let rows:Vec<Value>=sqlx::query_scalar(&format!("{CARD} WHERE (o.customer=$1 OR o.provider=$1) AND ($2::uuid IS NULL OR (o.agent_id=$2 AND NOT o.taken_over))
   ORDER BY (o.status IN ('accepted','live','paused','pending','open')) DESC,o.created_at DESC LIMIT 100"))
   .bind(user.id).bind(user.agent).fetch_all(&app.db).await?;
    let offers: Vec<Value> = if user.agent.is_none() {
        sqlx::query_scalar(&format!("{CARD} JOIN available r ON r.account_id=$1 WHERE o.status='open' AND o.customer<>$1 AND o.deadline>now()
      AND ST_DWithin(o.target,r.position,30000) AND r.max_minutes*60>=o.duration AND ceil(r.hourly*o.duration/3600.0)<=o.amount
      AND fits_booking(r.timezone,r.from_hour,r.to_hour,greatest(now(),o.scheduled_at),o.duration,r.eta,o.kind='video')
      AND (o.kind<>'video' OR free_period(o.customer,greatest(now(),o.scheduled_at),o.duration,r.eta))
      AND free_period(r.account_id,greatest(now(),o.scheduled_at),o.duration,r.eta) ORDER BY o.created_at DESC LIMIT 40"))
      .bind(user.id).fetch_all(&app.db).await?
    } else {
        vec![]
    };
    Ok(json!({"orders":rows,"offers":offers}))
}
async fn list_http(State(app): State<App>, user: User) -> Api {
    Ok(Json(list(&app, &user).await?))
}

pub(crate) async fn detail(app: &App, user: &User, id: Uuid) -> Api<Value> {
    let mut order:Value=sqlx::query_scalar(&format!("{CARD} WHERE o.id=$2 AND (o.provider=$1 OR o.customer=$1) AND ($3::uuid IS NULL OR (o.agent_id=$3 AND NOT o.taken_over))"))
    .bind(user.id).bind(id).bind(user.agent).fetch_optional(&app.db).await?.ok_or_else(missing)?;
    let events:Vec<Value>=sqlx::query_scalar(r#"SELECT to_jsonb(e)-'order_id'-'body_local'||jsonb_build_object('body',CASE WHEN actor=$2 OR body_local='' THEN body ELSE body_local END)
 FROM (SELECT * FROM events WHERE order_id=$1 ORDER BY seq DESC LIMIT 100) e ORDER BY seq"#)
   .bind(id).bind(user.id).fetch_all(&app.db).await?;
    order["events"] = json!(events);
    if order["status"] == "live" && order["my_role"] == "customer" {
        let minutes: Vec<i32> = sqlx::query_scalar("SELECT extension_minutes($1)")
            .bind(id)
            .fetch_one(&app.db)
            .await?;
        order["extension_minutes"] = json!(minutes);
    }
    Ok(order)
}
async fn detail_http(State(app): State<App>, user: User, Path(id): Path<Uuid>) -> Api {
    Ok(Json(detail(&app, &user, id).await?))
}

#[derive(Deserialize, Clone)]
pub(crate) struct Action {
    pub request_key: Uuid,
    pub control_version: Option<i64>,
    pub issued_at: Option<DateTime<Utc>>,
    pub expected_duration: Option<i32>,
    pub action: String,
    pub text: Option<String>,
    pub code: Option<String>,
    pub minutes: Option<i32>,
    pub lat: Option<f64>,
    pub lon: Option<f64>,
    pub amount: Option<i64>,
}
impl Action {
    fn reason(&self) -> Api<&str> {
        let s = text_limit(self.text.as_deref().unwrap_or(""), 0, 250)?;
        if matches!(
            s,
            "" | "Не могу подключиться"
                | "Недоступное место"
                | "Невыполнимое задание"
                | "Небезопасно"
                | "Другая причина"
        ) {
            return Ok(s);
        }
        Err(bad("Выберите причину из списка"))
    }
}
async fn act_http(
    State(app): State<App>,
    user: User,
    Path(id): Path<Uuid>,
    Json(input): Json<Action>,
) -> Api {
    Ok(Json(act(&app, &user, id, input).await?))
}

async fn accept(tx: &mut Tx<'_>, order: &Order, actor: Uuid) -> Api<()> {
    if actor == order.customer
        || !matches!(order.status.as_str(), "open" | "pending")
        || order.provider.is_some_and(|p| p != actor)
    {
        return Err(denied());
    }
    let (rate,eta,max):(i64,i32,i32)=sqlx::query_as(
    "SELECT hourly,coalesce(o.quoted_eta,p.eta),max_minutes FROM available p JOIN orders o ON o.id=$2 WHERE p.account_id=$1 AND ST_DWithin(p.position,o.target,30500)
      AND fits_booking(p.timezone,p.from_hour,p.to_hour,greatest(now(),o.scheduled_at),o.duration,coalesce(o.quoted_eta,p.eta),o.kind='video')")
    .bind(actor).bind(order.id).fetch_optional(&mut **tx).await?.ok_or_else(||conflict("Проверьте статус на линии и расписание"))?;
    let price = order.rate.unwrap_or(rate);
    let final_amount = quote(price, order.duration);
    if final_amount > order.amount || order.duration > max * 60 {
        return Err(bad("Заказ не соответствует ставке или длительности работы"));
    }
    if final_amount < order.amount {
        let difference = order.amount - final_amount;
        finance::entry(
            tx,
            Some(order.customer),
            Some(order.id),
            "refund",
            difference,
            -difference,
            &format!("excess:{}", order.id),
        )
        .await?;
        rights::charge(tx, order.agent_id, -difference).await?;
    }
    let deadline = order.scheduled_at.max(Utc::now()) + Duration::minutes(eta as i64);
    sqlx::query("UPDATE orders SET status='accepted',provider=$1,accepted_at=now(),deadline=$2,amount=$3,rate=$4,quoted_eta=$6 WHERE id=$5")
   .bind(actor).bind(deadline).bind(final_amount).bind(price).bind(order.id).bind(eta).execute(&mut **tx).await?;
    event(tx, order.id, Some(actor), "accepted", "").await
}
async fn start(tx: &mut Tx<'_>, order: &Order, actor: Option<Uuid>) -> Api<()> {
    if order.scheduled_at > Utc::now() {
        return Err(conflict("Время начала ещё не наступило"));
    }
    sqlx::query("UPDATE orders SET status='live',paused_by=NULL,started_at=coalesce(started_at,now()),timer_start=now(),deadline=now()+make_interval(secs=>duration-elapsed),customer_seen=now(),provider_seen=now(),ready_at=now() WHERE id=$1").bind(order.id).execute(&mut **tx).await?;
    event(tx, order.id, actor, "live", "").await
}

async fn pause(tx: &mut Tx<'_>, order: &Order, actor: Option<Uuid>, at: DateTime<Utc>) -> Api<()> {
    let elapsed = order.seconds(order.observed_until(at));
    sqlx::query("UPDATE orders SET status='paused',elapsed=$1,deadline=now()+interval '2 minutes',timer_start=NULL,ready_at=NULL,progress=NULL,location_version=location_version+1,paused_by=$3,control_version=control_version+1 WHERE id=$2")
    .bind(elapsed).bind(order.id).bind(actor).execute(&mut **tx).await?;
    event(tx, order.id, actor, "paused", "").await
}

pub(crate) async fn finish(
    tx: &mut Tx<'_>,
    order: &Order,
    actor: Option<Uuid>,
    status: &str,
    reason: &str,
) -> Api<()> {
    let elapsed = order.seconds(order.observed_until(Utc::now()));
    let bill = pricing::split(order.amount, order.rate.unwrap_or(0), elapsed);
    sqlx::query("UPDATE orders SET status=$1,reason=$2,elapsed=$3,timer_start=NULL,ended_at=now(),deadline=now()+interval '24 hours',progress=NULL,
      final_cost=$4,fee=$5 WHERE id=$6")
   .bind(status).bind(reason).bind(elapsed).bind(bill.paid).bind(bill.fee).bind(order.id).execute(&mut **tx).await?;
    if bill.refund > 0 {
        finance::entry(
            tx,
            Some(order.customer),
            Some(order.id),
            "refund",
            bill.refund,
            -bill.refund,
            &format!("unused:{}", order.id),
        )
        .await?;
        order.refund_allowance(tx, order.amount, bill.paid).await?;
    }
    event(tx, order.id, actor, status, reason).await
}

pub(crate) async fn release(
    tx: &mut Tx<'_>,
    order: &Order,
    pay: i64,
    actor: Option<Uuid>,
) -> Api<()> {
    if !matches!(order.status.as_str(), "completed" | "disputed")
        || !(0..=order.final_cost).contains(&pay)
    {
        return Err(conflict("Недопустимая сумма выплаты"));
    }
    let refund = order.final_cost - pay;
    let fee = pay / 10;
    let id = order.id;
    finance::entry(
        tx,
        Some(order.customer),
        Some(id),
        "release",
        refund,
        -order.final_cost,
        &format!("release:{id}"),
    )
    .await?;
    if refund > 0 {
        order.refund_allowance(tx, order.final_cost, pay).await?;
    }
    finance::entry(
        tx,
        order.provider,
        Some(id),
        "payout",
        pay - fee,
        0,
        &format!("payout:{id}"),
    )
    .await?;
    finance::entry(tx, None, Some(id), "fee", fee, 0, &format!("fee:{id}")).await?;
    sqlx::query("UPDATE orders SET status='settled',final_cost=$1,fee=$2 WHERE id=$3")
        .bind(pay)
        .bind(fee)
        .bind(id)
        .execute(&mut **tx)
        .await?;
    event(tx, id, actor, "settled", "").await
}
pub(crate) async fn act(app: &App, user: &User, id: Uuid, input: Action) -> Api<Value> {
    app.limit(&format!("actions:{}", user.id), 100, 30).await?;
    let name = input.action.as_str();
    let mut prepared = None;
    let mut last_event = None;
    if matches!(name, "command" | "reply" | "issue") {
        let order: Order = sqlx::query_as("SELECT * FROM orders WHERE id=$1")
            .bind(id)
            .fetch_optional(&app.db)
            .await?
            .ok_or_else(missing)?;
        let customer = order.role(user)?;
        if customer != (name == "command")
            || !matches!(order.status.as_str(), "accepted" | "live" | "paused")
        {
            return Err(denied());
        }
        let other = if customer {
            order.provider.unwrap()
        } else {
            order.customer
        };
        if customer && input.code.is_none() {
            last_event = Some(
                sqlx::query_scalar::<_, i64>(
                    "SELECT coalesce(max(seq),0) FROM events WHERE order_id=$1",
                )
                .bind(id)
                .fetch_one(&app.db)
                .await?,
            );
        }
        let lang: String = sqlx::query_scalar("SELECT lang FROM accounts WHERE id=$1")
            .bind(other)
            .fetch_one(&app.db)
            .await?;
        prepared = Some(
            commands::prepare(
                app,
                commands::Request {
                    order_id: id,
                    sender: user,
                    receiver_lang: &lang,
                    code: input.code.as_deref(),
                    text: input.text.as_deref(),
                    category: name,
                },
            )
            .await?,
        );
    }
    let mut tx = app.db.begin().await?;
    let o = lock(&mut tx, id).await?;
    rights::recheck(&mut tx, user).await?;
    let customer = o.customer == user.id;
    let provider = o.provider == Some(user.id);
    if name != "accept" {
        o.authorize(user)?
    }
    let before=sqlx::query("INSERT INTO actions(order_id,actor,request_key,result) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING")
    .bind(id).bind(user.id).bind(input.request_key).bind(json!({"action":name})).execute(&mut *tx).await?;
    if before.rows_affected() == 0 {
        tx.commit().await?;
        return detail(app, user, id).await;
    }
    let actor = Some(user.id);
    let status = o.status.as_str();
    if o.deadline <= Utc::now() && !matches!(status, "completed" | "disputed") {
        return Err(conflict("Обновите статус заказа"));
    }
    match name {
        "accept" if user.agent.is_none() => accept(&mut tx, &o, user.id).await?,
        "decline" if provider && status == "pending" => {
            finish(&mut tx, &o, actor, "cancelled", input.reason()?).await?;
        }
        "cancel" if matches!(status, "pending" | "open" | "accepted") => {
            finish(&mut tx, &o, actor, "cancelled", input.reason()?).await?;
        }
        "ready"
            if provider
                && matches!(status, "accepted" | "paused")
                && o.scheduled_at <= Utc::now() =>
        {
            if o.kind == "errand" && status == "paused" && o.paused_by == Some(o.customer) {
                if o.ready_at.is_none() {
                    sqlx::query("UPDATE orders SET ready_at=now(),provider_seen=now() WHERE id=$1")
                        .bind(id)
                        .execute(&mut *tx)
                        .await?;
                    event(&mut tx, id, actor, "ready", "").await?;
                }
            } else if o.kind == "errand" {
                start(&mut tx, &o, actor).await?;
            } else {
                if o.ready_at.is_some() {
                    return Err(conflict("Подключение уже подтверждено исполнителем"));
                }
                if !o.demo && !media::is_publishing(app, id, user.id).await? {
                    return Err(conflict("Ожидаем обработанное видео"));
                }
                sqlx::query("UPDATE orders SET ready_at=now(),deadline=now()+interval '60 seconds' WHERE id=$1").bind(id).execute(&mut *tx).await?;
                event(&mut tx, id, actor, "ready", "").await?;
            }
        }
        "start"
            if customer
                && status == "paused"
                && o.kind == "errand"
                && o.paused_by == Some(o.customer)
                && user.agent.is_none() =>
        {
            if !o.demo
                && o.ready_at.is_none()
                && !o
                    .provider_seen
                    .is_some_and(|seen| seen > Utc::now() - Duration::seconds(90))
            {
                return Err(conflict("Дождитесь готовности исполнителя"));
            }
            start(&mut tx, &o, actor).await?;
        }
        "start"
            if customer
                && matches!(status, "accepted" | "paused")
                && o.kind == "video"
                && (o.ready_at.is_some() || o.demo) =>
        {
            if !o.demo && !media::is_publishing(app, id, o.provider.unwrap()).await? {
                return Err(conflict("Нет изображения. Повторите подключение"));
            }
            start(&mut tx, &o, actor).await?;
        }
        "pause" if status == "live" => pause(&mut tx, &o, actor, Utc::now()).await?,
        "take_over"
            if customer
                && user.agent.is_none()
                && o.agent_id.is_some()
                && !o.taken_over
                && matches!(status, "open" | "pending" | "accepted" | "live" | "paused") =>
        {
            sqlx::query(
                "UPDATE orders SET taken_over=true,control_version=control_version+1 WHERE id=$1",
            )
            .bind(id)
            .execute(&mut *tx)
            .await?;
            expire_directions(&mut tx, id).await?;
            event(&mut tx, id, actor, "taken_over", "").await?;
        }
        "unshare" if provider && matches!(status, "accepted" | "live" | "paused") => {
            sqlx::query(
                "UPDATE orders SET progress=NULL,location_version=location_version+1 WHERE id=$1",
            )
            .bind(id)
            .execute(&mut *tx)
            .await?;
            event(&mut tx, id, actor, "location_hidden", "").await?;
        }
        "finish" | "emergency" if matches!(status, "live" | "paused") => {
            finish(
                &mut tx,
                &o,
                actor,
                "completed",
                if name == "emergency" {
                    "safety"
                } else {
                    input.reason()?
                },
            )
            .await?;
        }
        "confirm" if customer && status == "completed" => {
            release(&mut tx, &o, o.final_cost, actor).await?
        }
        "extend" if customer && status == "live" => {
            let mins = input.minutes.ok_or_else(|| bad("Укажите длительность"))?;
            if ![15, 30, 60].contains(&mins) {
                return Err(bad("Проверьте длительность"));
            }
            if input.expected_duration != Some(o.duration) {
                return Err(conflict("Длительность изменилась. Проверьте заказ"));
            }
            let allowed: bool = sqlx::query_scalar("SELECT $2 = ANY(extension_minutes($1))")
                .bind(id)
                .bind(mins)
                .fetch_one(&mut *tx)
                .await?;
            if !allowed {
                return Err(conflict("Это время уже недоступно для продления"));
            }
            let extra = quote(o.rate.unwrap(), o.duration + mins * 60) - o.amount;
            if input.amount != Some(extra) {
                return Err(conflict("Подтвердите стоимость продления"));
            }
            rights::charge(&mut tx, user.agent, extra).await?;
            finance::entry(
                &mut tx,
                Some(user.id),
                Some(id),
                "extension",
                -extra,
                extra,
                &format!("extend:{id}:{}", input.request_key),
            )
            .await?;
            let personal = if user.agent.is_none() && o.agent_id.is_some() {
                extra
            } else {
                0
            };
            sqlx::query("UPDATE orders SET amount=amount+$1,original_amount=original_amount+$1,duration=duration+$2*60,deadline=deadline+make_interval(mins=>$2),personal_extra=personal_extra+$4 WHERE id=$3")
        .bind(extra).bind(mins).bind(id).bind(personal).execute(&mut *tx).await?;
            event(&mut tx, id, actor, "extend", &mins.to_string()).await?;
        }
        "destination" if customer && matches!(status, "accepted" | "live") => {
            let lat = input.lat.ok_or_else(|| bad("Укажите точку"))?;
            let lon = input.lon.ok_or_else(|| bad("Укажите точку"))?;
            people::coordinates(lat, lon)?;
            let ok=sqlx::query("UPDATE orders SET target=ST_SetSRID(ST_MakePoint($1,$2),4326)::geography,progress=NULL,control_version=control_version+1
        WHERE id=$3 AND ST_DWithin(target,ST_SetSRID(ST_MakePoint($1,$2),4326)::geography,3000)")
        .bind(lon).bind(lat).bind(id).execute(&mut *tx).await?;
            if ok.rows_affected() == 0 {
                return Err(bad("Выберите точку в пределах 3 км"));
            }
            expire_directions(&mut tx, id).await?;
            event(&mut tx, id, actor, "destination", "").await?;
        }
        "command" | "reply" | "issue" if matches!(status, "accepted" | "live" | "paused") => {
            let msg = prepared.unwrap();
            if msg.direction && status != "live" {
                return Err(conflict("Дождитесь начала сеанса"));
            }
            let valid_until = direction_deadline(&input, &msg, o.control_version, Utc::now())?;
            // A cloud response must never override a newer stop, refusal or pause.
            if msg.code != "STOP"
                && let Some(previous) = last_event
            {
                let obsolete:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM events WHERE order_id=$1 AND seq>$2 AND
               (category IN ('command','issue') OR code IN ('paused','destination','UNSAFE','NO_FILM','BLOCKED')))")
               .bind(id).bind(previous).fetch_one(&mut *tx).await?;
                if obsolete {
                    return Err(conflict("Появились новые сообщения. Проверьте команду"));
                }
            }
            let supersedes = msg.direction
                || name == "issue"
                || matches!(
                    msg.code.as_str(),
                    "UNSAFE" | "NO_FILM" | "BLOCKED" | "UNAVAILABLE"
                );
            let version = if supersedes {
                expire_directions(&mut tx, id).await?;
                sqlx::query_scalar::<_, i64>(
                    "UPDATE orders SET control_version=control_version+1,
                    demo_scene=CASE WHEN demo AND $2 THEN (demo_scene+1)%3 ELSE demo_scene END
                    WHERE id=$1 RETURNING control_version",
                )
                .bind(id)
                .bind(msg.direction && msg.code != "STOP")
                .fetch_one(&mut *tx)
                .await?
            } else {
                o.control_version
            };
            let (seq, created, valid): (i64, DateTime<Utc>, Option<DateTime<Utc>>) =
                sqlx::query_as(
                    "INSERT INTO events(order_id,actor,category,code,body,body_local,valid_until)
         VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING seq,created_at,valid_until",
                )
                .bind(id)
                .bind(actor)
                .bind(name)
                .bind(&msg.code)
                .bind(&msg.source)
                .bind(&msg.translated)
                .bind(valid_until)
                .fetch_one(&mut *tx)
                .await?;
            // Only committed messages may be pushed. Each side gets a different body.
            if !o.demo {
                let other = if customer {
                    o.provider.ok_or_else(denied)?
                } else {
                    o.customer
                };
                tx.commit().await?;
                for (recipient, body) in [(other, msg.translated), (user.id, msg.source)] {
                    app.notify(vec![recipient],json!({
                    "type":"message","id":id,"status":status,"supersedes":supersedes,"control_version":version,
                    "event":{"seq":seq,"actor":actor,"category":name,"code":msg.code,"body":body,
                        "created_at":created,"valid_until":valid}
                }));
                }
                return detail(app, user, id).await;
            }
            if o.demo && customer {
                let reply = match msg.code.as_str() {
                    "WHY_STOP" => "BLOCKED",
                    "WHY_ROUTE" => "DETOUR",
                    "ASK_OPEN" => "OPEN",
                    "ASK_ETA" => "ON_WAY",
                    "CHECK_STORE" => "IN_STOCK",
                    "ASK_PRICE" => "PRICE",
                    _ => "DONE",
                };
                let body =
                    commands::phrase(reply, &user.lang).replace("{value}", demo_price(&o.city));
                sqlx::query("INSERT INTO events(order_id,actor,category,code,body,details) VALUES($1,$2,'reply',$3,$4,$5)")
             .bind(id).bind(o.provider).bind(reply).bind(body).bind(json!({"reply_to":seq,"demo":true})).execute(&mut *tx).await?;
            }
        }
        _ => return Err(conflict("Действие недоступно на этом этапе заказа")),
    }
    let updated = lock(&mut tx, id).await?;
    tx.commit().await?;
    updated.notify(app);
    if updated.status != o.status {
        app.notify(vec![], json!({"type":"availability"}));
        if !o.demo
            && o.kind == "video"
            && matches!(
                updated.status.as_str(),
                "completed" | "cancelled" | "expired"
            )
        {
            media::close(app, id).await;
        }
    }
    detail(app, user, id).await
}

// Example amounts for the eight demo walks, never used for billing.
fn demo_price(city: &str) -> &'static str {
    match city {
        "tokyo" => "250 JPY",
        "paris" | "rome" => "3 EUR",
        "istanbul" => "80 TRY",
        "london" => "3 GBP",
        "bangkok" => "50 THB",
        "dubai" => "10 AED",
        _ => "3 USD",
    }
}

// The client samples the order version and server-aligned clock when the user
// gives the instruction. A delayed request cannot acquire a fresh five seconds.
fn direction_deadline(
    input: &Action,
    msg: &commands::Prepared,
    version: i64,
    now: DateTime<Utc>,
) -> Api<Option<DateTime<Utc>>> {
    if !msg.direction {
        return Ok(None);
    }
    if msg.code == "STOP" {
        return Ok(Some(now + Duration::seconds(5)));
    }
    let issued = input
        .issued_at
        .ok_or_else(|| conflict("Обновите заказ перед командой"))?;
    if input.control_version != Some(version)
        || issued <= now - Duration::seconds(5)
        || issued > now + Duration::seconds(1)
    {
        return Err(conflict("Команда устарела. Проверьте обстановку"));
    }
    Ok(Some(issued.min(now) + Duration::seconds(5)))
}

async fn expire_directions(tx: &mut Tx<'_>, id: Uuid) -> Api<()> {
    sqlx::query("UPDATE events SET valid_until=now() WHERE order_id=$1 AND valid_until>now() AND category='command'")
        .bind(id).execute(&mut **tx).await?;
    Ok(())
}

async fn beat(State(app): State<App>, user: User, Path(id): Path<Uuid>) -> Api {
    let row=sqlx::query("UPDATE orders SET provider_seen=CASE WHEN provider=$1 THEN now() ELSE provider_seen END,
   customer_seen=CASE WHEN customer=$1 THEN now() ELSE customer_seen END WHERE id=$2 AND $1 IN(customer,provider) AND status='live'")
   .bind(user.id).bind(id).execute(&app.db).await?;
    Ok(Json(json!({"active":row.rows_affected()==1})))
}

#[derive(Deserialize)]
struct Fix {
    #[serde(default)]
    location_version: i64,
    lat: f64,
    lon: f64,
    accuracy: f64,
    speed: Option<f64>,
}

// Keep one reference fix only. Some devices report a position but no speed.
// Use the accuracy radius of both fixes to avoid treating GPS jitter as a walk.
fn position(fix: &Fix, old: &Value, meters: f64, now: i64) -> Value {
    let fresh = old["at"]
        .as_i64()
        .is_some_and(|at| (0..45).contains(&(now - at)))
        && old["status"] != "uncertain";
    let reliable = fix.accuracy <= 40.;
    let anchor = &old["anchor"];
    let speed = fix.speed.filter(|v| (0.0..=120.0).contains(v));
    let previous = if fresh {
        anchor["lat"].as_f64().zip(anchor["lon"].as_f64())
    } else {
        None
    };
    let moved = previous.is_some_and(|(lat, lon)| {
        let dy = (lat - fix.lat).to_radians();
        let dx = (lon - fix.lon).to_radians();
        let hav = (dy / 2.).sin().powi(2)
            + lat.to_radians().cos() * fix.lat.to_radians().cos() * (dx / 2.).sin().powi(2);
        let distance = 12_742_000. * hav.sqrt().min(1.).asin();
        let uncertainty = fix
            .accuracy
            .hypot(anchor["accuracy"].as_f64().unwrap_or(fix.accuracy));
        distance > uncertainty.max(12.)
    });
    let walking = reliable && (moved || speed.is_some_and(|v| v >= 0.4));
    let last_move = if walking {
        Some(now)
    } else if fresh {
        old["last_move"].as_i64()
    } else {
        None
    };
    let anchor = if !reliable {
        Value::Null
    } else if previous.is_none() || walking {
        json!({"lat":fix.lat,"lon":fix.lon,"accuracy":fix.accuracy,"at":now})
    } else {
        anchor.clone()
    };
    let stopped = anchor["at"].as_i64().is_some_and(|at| now - at >= 90);
    let nearest = if reliable && fresh {
        old["nearest"].as_f64().unwrap_or(meters).min(meters)
    } else {
        meters
    };
    let status = if !reliable {
        "uncertain"
    } else if meters < 35.0 {
        "arrived"
    } else if stopped {
        "stopped"
    } else if meters - nearest > 150.0 {
        "moving_away"
    } else if walking || (speed.is_none() && last_move.is_some_and(|at| now - at < 30)) {
        "moving"
    } else {
        "waiting"
    };
    json!({"at":now,"lat":fix.lat,"lon":fix.lon,"accuracy":fix.accuracy,"meters":meters.round(),"speed":speed,
  "nearest":nearest,"anchor":anchor,"last_move":last_move,"status":status})
}

async fn progress(
    State(app): State<App>,
    user: User,
    Path(id): Path<Uuid>,
    Json(fix): Json<Fix>,
) -> Api {
    people::coordinates(fix.lat, fix.lon)?;
    if !(0.0..=200.0).contains(&fix.accuracy) {
        return Err(bad("Низкая точность позиции"));
    }
    app.limit(&format!("fix:{id}:{}", user.id), 30, 30).await?;
    let mut tx = app.db.begin().await?;
    let order = lock(&mut tx, id).await?;
    if order.provider != Some(user.id) || !matches!(order.status.as_str(), "live" | "accepted") {
        return Err(denied());
    }
    if order.location_version != fix.location_version {
        return Err(conflict("Передача геопозиции остановлена"));
    }
    let (prev,meters):(Option<Value>,f64)=sqlx::query_as("SELECT progress,ST_Distance(target,ST_SetSRID(ST_MakePoint($1,$2),4326)::geography) FROM orders WHERE id=$3")
   .bind(fix.lon).bind(fix.lat).bind(id).fetch_one(&mut *tx).await?;
    let now = Utc::now().timestamp();
    let old = prev.unwrap_or_default();
    let data = position(&fix, &old, meters, now);
    let status = data["status"].as_str().unwrap_or("uncertain");
    let changed =
        old["status"] != status && matches!(status, "arrived" | "stopped" | "moving_away");
    if changed {
        event(&mut tx, id, Some(user.id), status, "").await?;
    }
    sqlx::query("UPDATE orders SET progress=$1,provider_seen=CASE WHEN kind='errand' THEN now() ELSE provider_seen END WHERE id=$2").bind(&data).bind(id).execute(&mut *tx).await?;
    tx.commit().await?;
    order.notify(&app);
    Ok(Json(data))
}

pub(crate) async fn sweep(app: &App) -> Api<()> {
    for _ in 0..50 {
        let mut tx = app.db.begin().await?;
        let order:Option<Order>=sqlx::query_as(r#"SELECT * FROM orders WHERE
      (deadline<=now() AND status IN ('open','pending','accepted','live','paused','completed'))
      OR (demo AND status='pending' AND scheduled_at<=now()-interval '2 seconds')
      OR (status='live' AND kind='video' AND (customer_seen<now()-interval '22 seconds' OR (NOT demo AND provider_seen<now()-interval '22 seconds')))
      OR (status='live' AND kind='errand' AND NOT demo AND provider_seen<now()-interval '90 seconds')
      ORDER BY deadline ASC LIMIT 1 FOR UPDATE SKIP LOCKED"#).fetch_optional(&mut *tx).await?;
        let Some(o) = order else { break };
        match o.status.as_str() {
            "pending" if o.demo && o.deadline > Utc::now() => {
                if accept(&mut tx, &o, o.provider.unwrap()).await.is_err() {
                    tx.rollback().await?;
                    // Another customer may have taken this demo slot.
                    let mut retry = app.db.begin().await?;
                    let newer = lock(&mut retry, o.id).await?;
                    if newer.status == "pending" {
                        finish(&mut retry, &newer, None, "cancelled", "unavailable").await?;
                    }
                    retry.commit().await?;
                    o.notify(app);
                    continue;
                }
                let accepted = lock(&mut tx, o.id).await?;
                if o.kind == "errand" {
                    start(&mut tx, &accepted, o.provider).await?;
                } else {
                    sqlx::query("UPDATE orders SET ready_at=now() WHERE id=$1")
                        .bind(o.id)
                        .execute(&mut *tx)
                        .await?;
                }
            }
            "completed" => release(&mut tx, &o, o.final_cost, None).await?,
            "live" if o.deadline > Utc::now() => {
                pause(&mut tx, &o, None, Utc::now()).await?;
            }
            "live" | "paused" => finish(&mut tx, &o, None, "completed", "timeout").await?,
            _ => {
                if o.status == "accepted" && o.ready_at.is_none() {
                    sqlx::query("INSERT INTO penalties(account_id,order_id,reason,as_provider) VALUES($1,$2,'no_show',true) ON CONFLICT DO NOTHING")
             .bind(o.provider).bind(o.id).execute(&mut *tx).await?;
                }
                finish(&mut tx, &o, None, "expired", "timeout").await?;
            }
        }
        tx.commit().await?;
        if !o.demo
            && o.kind == "video"
            && matches!(o.status.as_str(), "live" | "paused" | "accepted")
        {
            media::close(app, o.id).await;
        }
        o.notify(app);
        app.notify(vec![], json!({"type":"availability"}));
    }
    Ok(())
}

#[cfg(test)]
mod position_tests {
    use super::*;
    #[test]
    fn no_speed_or_stale_fixes() {
        let mut fix = Fix {
            location_version: 0,
            lat: 35.0,
            lon: 139.0,
            accuracy: 11.,
            speed: None,
        };
        let mut p = Value::Null;
        for i in 0..=5 {
            fix.lat += 0.00001;
            p = position(&fix, &p, 700., 20 * i);
            assert_eq!(p["status"], if i < 5 { "waiting" } else { "stopped" });
        }
        fix.lat += 0.0005;
        p = position(&fix, &p, 650., 110);
        assert_eq!(p["status"], "moving");
        fix.lat += 0.0016;
        p = position(&fix, &p, 830., 140);
        assert_eq!(p["status"], "moving_away");
        p = position(&fix, &p, 830., 205);
        assert_eq!(p["status"], "waiting");
        fix.accuracy = 93.;
        p = position(&fix, &p, 4., 220);
        assert_eq!(p["status"], "uncertain");
        fix.accuracy = 9.;
        assert_eq!(position(&fix, &p, 12., 230)["status"], "arrived");
        assert_eq!(position(&fix, &p, 830., 230)["status"], "waiting");
    }
}
