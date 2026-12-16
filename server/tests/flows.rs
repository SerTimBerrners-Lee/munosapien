use munosapien::{App, Config};
use reqwest::{Client, StatusCode};
use serde_json::{Value, json};
use sqlx::PgPool;
use uuid::Uuid;

const GRAM: i64 = 1_000_000_000;
struct Api {
    url: String,
    db: PgPool,
    client: Client,
    customer: String,
    provider: String,
    admin: String,
    host: Uuid,
    me: Uuid,
}

impl Api {
    async fn new(db: PgPool) -> Self {
        assert!(
            sqlx::query_scalar::<_, String>("SELECT current_database()")
                .fetch_one(&db)
                .await
                .unwrap()
                .starts_with("_sqlx_test")
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let mut cfg = Config::load().unwrap();
        assert!(cfg.sandbox);
        cfg.listen = listener.local_addr().unwrap();
        cfg.origin = format!("http://{}", cfg.listen);
        let url = cfg.origin.clone();
        let app = App::with_pool(cfg, db.clone()).await.unwrap();
        app.run_workers();
        tokio::spawn(async move { axum::serve(listener, app.router()).await.unwrap() });
        let client = Client::new();
        let mut api = Self {
            url,
            db,
            client,
            customer: String::new(),
            provider: String::new(),
            admin: String::new(),
            host: Uuid::nil(),
            me: Uuid::nil(),
        };
        let (c, p, a) = tokio::join!(api.login("demo"), api.login("host"), api.login("admin"));
        (api.customer, api.me) = c;
        (api.provider, api.host) = p;
        api.admin = a.0;
        api.post("/provider",&api.provider,json!({"city":"tokyo","lat":35.65937,"lon":139.70073,"hourly":12*GRAM,"eta":1,"max_minutes":120,"from_hour":0,"to_hour":24,"device":"glasses","movement":"walk","online":true})).await;
        api
    }
    async fn login(&self, name: &str) -> (String, Uuid) {
        let response = self
            .client
            .post(format!("{}/api/auth/login", self.url))
            .header("x-muno-client", "native")
            .json(&json!({"email":format!("{name}@muno.test"),"password":"Tokyo-284-local!"}))
            .send()
            .await
            .unwrap();
        let obj: Value = response.json().await.unwrap();
        (
            obj["token"].as_str().unwrap().to_string(),
            serde_json::from_value(obj["id"].clone()).unwrap(),
        )
    }
    async fn request(&self, path: &str, token: &str, input: Option<Value>, status: u16) -> Value {
        let url = format!("{}/api{path}", self.url);
        let req = match input {
            Some(payload) => self.client.post(&url).json(&payload),
            None => self.client.get(&url),
        };
        let response = req.bearer_auth(token).send().await.unwrap();
        let http = response.status().as_u16();
        let text = response.text().await.unwrap();
        assert_eq!(http, status, "{url} {text}");
        serde_json::from_str(&text).unwrap()
    }
    async fn post(&self, path: &str, token: &str, input: Value) -> Value {
        self.request(path, token, Some(input), 200).await
    }
    async fn get(&self, path: &str, token: &str) -> Value {
        self.request(path, token, None, 200).await
    }
    fn input(&self) -> Value {
        json!({"provider":self.host,"city":"tokyo","lat":35.65948,"lon":139.70050,"minutes":30,"budget":6*GRAM,"label":"Сибуя","task":"Прогулка по району","kind":"errand","request_key":Uuid::new_v4()})
    }
    async fn create(&self) -> String {
        let value = self.post("/orders", &self.customer, self.input()).await;
        value["id"].as_str().unwrap().to_owned()
    }
    async fn action(&self, id: &str, token: &str, name: &str) -> Value {
        self.post(
            &format!("/orders/{id}/actions"),
            token,
            json!({"action":name,"request_key":Uuid::new_v4()}),
        )
        .await
    }
    async fn clock(&self, id: &str, seconds: i32) {
        sqlx::query("UPDATE orders SET timer_start=now()-make_interval(secs=>$2) WHERE id=$1")
            .bind(Uuid::parse_str(id).unwrap())
            .bind(seconds as f64)
            .execute(&self.db)
            .await
            .unwrap();
    }
    async fn rpc(&self, token: &str, name: &str, input: Value) -> Value {
        let response=self.client.post(format!("{}/mcp",self.url)).bearer_auth(token).header("Accept","application/json, text/event-stream")
          .json(&json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":name,"arguments":input}})).send().await.unwrap();
        let status = response.status();
        let s = response.text().await.unwrap();
        assert!(status.is_success(), "{status} {s}");
        let obj: Value = serde_json::from_str(&s).unwrap();
        assert!(obj.get("error").is_none(), "{s}");
        obj["result"]["structuredContent"].clone()
    }
}

#[sqlx::test(migrations = "./migrations")]
async fn lifecycle_conservation_and_retries(db: PgPool) {
    let api = Api::new(db).await;
    let request = api.input();
    let (o, o2) = tokio::join!(
        api.post("/orders", &api.customer, request.clone()),
        api.post("/orders", &api.customer, request)
    );
    assert_eq!(o["id"], o2["id"]);
    assert_eq!(o["status"], "pending");
    let id = o["id"].as_str().unwrap();
    let me = api.get("/me", &api.customer).await;
    assert_eq!(me["balance"], 94 * GRAM);
    assert_eq!(me["held"], 6 * GRAM);
    api.action(id, &api.provider, "accept").await;
    api.action(id, &api.provider, "ready").await;
    let control = json!({"action":"command","request_key":Uuid::new_v4(),"text":"посмотри налево","control_version":0,"issued_at":chrono::Utc::now()});
    let response = api
        .post(
            &format!("/orders/{id}/actions"),
            &api.customer,
            control.clone(),
        )
        .await;
    let retried = api
        .post(&format!("/orders/{id}/actions"), &api.customer, control)
        .await;
    assert_eq!(response["events"], retried["events"]);
    assert_eq!(
        response["events"].as_array().unwrap().last().unwrap()["code"],
        "LOOK_LEFT"
    );
    api.clock(id, 900).await;
    let f = api.action(id, &api.customer, "finish").await;
    assert_eq!(f["elapsed"], 900);
    assert_eq!(f["final_cost"], 3 * GRAM);
    assert_eq!(f["fee"], 300_000_000);
    assert_eq!(api.get("/me", &api.customer).await["held"], 3 * GRAM);
    api.action(id, &api.customer, "confirm").await;
    assert_eq!(api.get("/me", &api.customer).await["held"], 0);
    assert_eq!(api.get("/me", &api.customer).await["balance"], 97 * GRAM);
    assert_eq!(
        api.get("/me", &api.provider).await["balance"],
        102 * GRAM + 700_000_000
    );
    let sum: i64 = sqlx::query_scalar(
        "SELECT sum(delta+held_delta)::bigint FROM ledger WHERE entry<>'sandbox'",
    )
    .fetch_one(&api.db)
    .await
    .unwrap();
    assert_eq!(sum, 0);
    let review = format!("/orders/{id}/review");
    api.post(
        &review,
        &api.provider,
        json!({"service":5,"connection":3,"picture":1,"note":""}),
    )
    .await;
    let before = api.get("/me", &api.customer).await;
    let score = before["ratings"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["as_provider"] == false)
        .unwrap();
    assert_eq!(score["reviews"], 0);
    assert!(score["service"].is_null());
    api.post(
        &review,
        &api.customer,
        json!({"service":4,"connection":5,"picture":1,"note":""}),
    )
    .await;
    let after = api.get("/me", &api.customer).await;
    let score = after["ratings"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["as_provider"] == false)
        .unwrap();
    assert_eq!(score["rating"].as_f64(), Some(4.0));
    assert_eq!(score["connection"].as_f64(), Some(3.0));
    assert!(score["picture"].is_null());
    let receipt = api.get(&format!("/orders/{id}"), &api.provider).await;
    assert_eq!(receipt["customer_rating"].as_f64(), Some(4.0));
}

#[sqlx::test(migrations = "./migrations")]
async fn pin_matching_and_cancellation(db: PgPool) {
    let a = Api::new(db).await;
    let mut data = a.input();
    data["provider"] = Value::Null;
    data["budget"] = json!(15 * GRAM);
    data["label"] = json!("35.65948, 139.70050");
    let o = a.post("/orders", &a.customer, data).await;
    assert_eq!(o["status"], "open");
    let id = o["id"].as_str().unwrap();
    let offers = a.get("/orders", &a.provider).await;
    assert_eq!(offers["offers"][0]["id"], id);
    assert!(!offers["offers"][0].to_string().contains("35.65948"));
    assert_eq!(offers["offers"][0]["lat"], json!(35.659));
    let taken = a.action(id, &a.provider, "accept").await;
    assert_eq!(taken["amount"], 6 * GRAM);
    assert_eq!(taken["lat"], json!(35.65948));
    assert_eq!(taken["reserved"], 6 * GRAM);
    let buyer = a.get(&format!("/orders/{id}"), &a.customer).await;
    assert_eq!(buyer["reserved"], 15 * GRAM);
    assert_eq!(buyer["amount"], 6 * GRAM);
    assert_eq!(a.get("/me", &a.customer).await["held"], 6 * GRAM);
    a.action(id, &a.customer, "cancel").await;
    assert_eq!(a.get("/me", &a.customer).await["balance"], 100 * GRAM);
    let id = a.create().await;
    let path = format!("/orders/{id}/actions");
    a.request(
        &path,
        &a.provider,
        Some(
            json!({"action":"decline","text":"произвольная команда","request_key":Uuid::new_v4()}),
        ),
        400,
    )
    .await;
    a.post(
        &path,
        &a.provider,
        json!({"action":"decline","text":"Небезопасно","request_key":Uuid::new_v4()}),
    )
    .await;
    let receipt = a.get(&format!("/orders/{id}"), &a.customer).await;
    assert_eq!(receipt["reason_text"], "Небезопасно");
    assert_eq!(receipt["status"], "cancelled");
    assert_eq!(a.get("/me", &a.customer).await["balance"], 100 * GRAM);
}

#[sqlx::test(migrations = "./migrations")]
async fn dispute_and_private_data(db: PgPool) {
    let a = Api::new(db).await;
    let id = a.create().await;
    a.request(&format!("/orders/{id}"), &a.admin, None, 404)
        .await;
    a.request("/admin", &a.customer, None, 403).await;
    a.action(&id, &a.provider, "accept").await;
    a.action(&id, &a.provider, "ready").await;
    let path = format!("/orders/{id}/actions");
    a.request(
        &path,
        &a.customer,
        Some(json!({"action":"command","text":"Следи за прохожим","request_key":Uuid::new_v4()})),
        400,
    )
    .await;
    a.request(
        &path,
        &a.provider,
        Some(json!({"action":"command","code":"STOP","request_key":Uuid::new_v4()})),
        403,
    )
    .await;
    let issue = a
        .post(
            &path,
            &a.provider,
            json!({"action":"issue","code":"UNSAFE","request_key":Uuid::new_v4()}),
        )
        .await;
    assert_eq!(
        issue["events"].as_array().unwrap().last().unwrap()["code"],
        "UNSAFE"
    );
    a.clock(&id, 900).await;
    let c = a
        .post(
            &format!("/orders/{id}/report"),
            &a.provider,
            json!({"category":"unsafe","reason":"Опасное задание"}),
        )
        .await;
    assert_eq!(
        a.get(&format!("/orders/{id}"), &a.customer).await["status"],
        "disputed"
    );
    assert_eq!(
        a.get("/me", &a.customer).await["ratings"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["as_provider"] == false)
            .unwrap()["faults"],
        0
    );
    a.post(
        &format!("/admin/cases/{}", c["id"].as_str().unwrap()),
        &a.admin,
        json!({"upheld":true,"resolution":"Нарушение подтверждено","paid":2*GRAM}),
    )
    .await;
    let me = a.get("/me", &a.customer).await;
    assert_eq!(me["balance"], 98 * GRAM);
    assert_eq!(
        me["ratings"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["as_provider"] == false)
            .unwrap()["faults"],
        1
    );
    assert_eq!(a.get("/admin", &a.admin).await["stats"]["fees"], GRAM / 5);
}

#[sqlx::test(migrations = "./migrations")]
async fn mcp_delegation(db: PgPool) {
    let a = Api::new(db).await;
    let result = a
        .client
        .post(format!("{}/mcp", a.url))
        .json(&json!({}))
        .send()
        .await
        .unwrap();
    assert_eq!(result.status(), StatusCode::UNAUTHORIZED);
    assert!(result.headers().contains_key("www-authenticate"));
    let access=a.post("/access",&a.customer,json!({"name":"Guide","scopes":["read","order","commands","finish"],"hours":1,"budget":7*GRAM})).await;
    let token = access["token"].as_str().unwrap();
    let mut input = a.input();
    input.as_object_mut().unwrap().remove("kind");
    let response = a.rpc(token, "create_order", input).await;
    assert_eq!(response["status"], "pending", "{response}");
    let limits = a.rpc(token, "get_limits", json!({})).await;
    assert_eq!(limits["network"], "sandbox");
    assert_eq!(limits["free_text"], false);
    assert_eq!(limits["remaining"], GRAM);
    assert!(
        limits["available_phrases"]
            .as_array()
            .unwrap()
            .iter()
            .any(|v| v == "Возникли трудности?")
    );
    let id = response["id"].as_str().unwrap();
    let limited = a.rpc(token, "create_order", a.input()).await;
    assert_eq!(limited["status"], 403, "{limited}");
    a.action(id, &a.provider, "accept").await;
    a.action(id, &a.provider, "ready").await;
    a.post(
        &format!("/orders/{id}/progress"),
        &a.provider,
        json!({"lat":35.667,"lon":139.69,"accuracy":10,"speed":1.0}),
    )
    .await;
    let state = a.rpc(token, "get_status", json!({"order_id":id})).await;
    assert_eq!(state["progress"]["status"], "moving");
    let hidden = a.action(id, &a.provider, "unshare").await;
    assert_eq!(hidden["location_version"], 1);
    let state = a.rpc(token, "get_location", json!({"order_id":id})).await;
    assert!(state["progress"].is_null());
    let path = format!("/orders/{id}/progress");
    a.request(
        &path,
        &a.provider,
        Some(json!({"lat":35.667,"lon":139.69,"accuracy":10,"location_version":0})),
        409,
    )
    .await;
    let state = a.rpc(token, "get_location", json!({"order_id":id})).await;
    assert!(state["progress"].is_null());
    a.post(
        &path,
        &a.provider,
        json!({"lat":35.667,"lon":139.69,"accuracy":10,"location_version":1}),
    )
    .await;
    let state = a.rpc(token, "get_location", json!({"order_id":id})).await;
    assert_eq!(state["progress"]["status"], "waiting");
    a.rpc(
        token,
        "ask_question",
        json!({"order_id":id,"request_key":Uuid::new_v4(),"text":"Почему стоим?"}),
    )
    .await;
    a.post(
        &format!("/orders/{id}/actions"),
        &a.provider,
        json!({"action":"issue","code":"BLOCKED","request_key":Uuid::new_v4()}),
    )
    .await;
    let messages = a.rpc(token, "get_messages", json!({"order_id":id})).await;
    assert_eq!(messages["events"][0]["code"], "WHY_STOP");
    assert_eq!(messages["events"][1]["code"], "BLOCKED");
    assert_eq!(messages["events"][1]["speaker"], "provider");
    let first = a
        .rpc(
            token,
            "get_messages",
            json!({"order_id":id,"limit":1,"after":0}),
        )
        .await;
    assert_eq!(first["events"][0]["code"], "WHY_STOP");
    assert_eq!(first["more_after"], true);
    let second = a
        .rpc(
            token,
            "get_messages",
            json!({"order_id":id,"limit":1,"after":first["last_seq"]}),
        )
        .await;
    assert_eq!(second["events"][0]["code"], "BLOCKED");
    assert_eq!(second["more_after"], false);
    let no_more = a
        .rpc(
            token,
            "get_events",
            json!({"order_id":id,"after":second["last_seq"]}),
        )
        .await;
    assert_eq!(no_more["events"], json!([]));
    let status = a.rpc(token, "get_status", json!({"order_id":id})).await;
    assert!(status.get("events").is_none());
    assert_eq!(status["messages"][1]["code"], "BLOCKED");
    let r = a.rpc(token, "request_photo", json!({"order_id":id})).await;
    assert_eq!(r["status"], 403);
    let end = a
        .rpc(
            token,
            "finish_order",
            json!({"order_id":id,"request_key":Uuid::new_v4()}),
        )
        .await;
    assert_eq!(end["status"], "completed");
    let grant = a.get("/access", &a.customer).await;
    let key = grant["agents"][0]["id"].as_str().unwrap();
    a.post(&format!("/access/{key}/revoke"), &a.customer, json!({}))
        .await;
    let revoked = a
        .client
        .post(format!("{}/mcp", a.url))
        .bearer_auth(token)
        .json(&json!({}))
        .send()
        .await
        .unwrap();
    assert_eq!(revoked.status(), StatusCode::UNAUTHORIZED);
}

#[sqlx::test(migrations = "./migrations")]
async fn pauses_and_no_show(db: PgPool) {
    let a = Api::new(db).await;
    let id = a.create().await;
    a.action(&id, &a.provider, "accept").await;
    sqlx::query("UPDATE orders SET deadline=now()-interval '1 second'")
        .execute(&a.db)
        .await
        .unwrap();
    tokio::time::sleep(std::time::Duration::from_millis(1300)).await;
    let expired = a.get(&format!("/orders/{id}"), &a.provider).await;
    assert_eq!(expired["status"], "expired");
    assert_eq!(a.get("/me", &a.customer).await["balance"], 100 * GRAM);
    assert_eq!(
        a.get("/me", &a.provider).await["ratings"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["as_provider"] == true)
            .unwrap()["faults"],
        1
    );
    let id = a.create().await;
    a.action(&id, &a.provider, "accept").await;
    a.action(&id, &a.provider, "ready").await;
    a.clock(&id, 200).await;
    let pause = a.action(&id, &a.customer, "pause").await;
    assert_eq!(pause["elapsed"], 200);
    assert_eq!(pause["paused_by"], json!(a.me));
    let waiting = a.action(&id, &a.provider, "ready").await;
    assert_eq!(waiting["status"], "paused");
    assert_eq!(waiting["elapsed"], 200);
    assert!(waiting["timer_start"].is_null());
    let resumed = a.action(&id, &a.customer, "start").await;
    assert_eq!(resumed["status"], "live");
    assert!(resumed["paused_by"].is_null());
    a.action(&id, &a.provider, "pause").await;
    a.request(
        &format!("/orders/{id}/actions"),
        &a.customer,
        Some(json!({"action":"start","request_key":Uuid::new_v4()})),
        409,
    )
    .await;
    a.action(&id, &a.provider, "ready").await;
    let end = a.action(&id, &a.provider, "finish").await;
    assert!(end["elapsed"].as_i64().unwrap() >= 200);
}

#[sqlx::test(migrations = "./migrations")]
async fn availability_and_privacy(db: PgPool) {
    let a = Api::new(db).await;
    let info = a.get("/providers?lat=35.659&lon=139.700", "").await;
    assert_ne!(info[0]["lat"], 35.65937);
    assert!(info[0].get("email").is_none());
    a.post("/provider/check",&a.provider,json!({"width":1080,"height":1920,"frames":60,"seconds":3.5,"latency_ms":130,"dropped":1,"privacy":true})).await;
    assert_eq!(a.get("/me", &a.provider).await["provider"]["quality"], 10);
    a.post(
        &format!("/admin/providers/{}", a.host),
        &a.admin,
        json!({"hands":true,"sphere":false}),
    )
    .await;
    assert_eq!(a.get("/me", &a.provider).await["provider"]["quality"], 30);
    a.post("/provider/offline", &a.provider, json!({})).await;
    a.request("/orders", &a.customer, Some(a.input()), 409)
        .await;
}

#[sqlx::test(migrations = "./migrations")]
async fn simultaneous_accept_only_reserves_once(db: PgPool) {
    let a = Api::new(db).await;
    a.post("/provider",&a.admin,json!({"city":"tokyo","lat":35.65937,"lon":139.70073,"hourly":12*GRAM,"eta":1,"max_minutes":60,"from_hour":0,"to_hour":24,"device":"phone","movement":"walk","online":true})).await;
    let mut booking = a.input();
    booking["provider"] = Value::Null;
    booking["budget"] = json!(9 * GRAM);
    let order = a.post("/orders", &a.customer, booking).await;
    let id = order["id"].as_str().unwrap();
    let path = format!("{}/api/orders/{id}/actions", a.url);
    let first = a
        .client
        .post(&path)
        .bearer_auth(&a.provider)
        .json(&json!({"action":"accept","request_key":Uuid::new_v4()}));
    let second = a
        .client
        .post(&path)
        .bearer_auth(&a.admin)
        .json(&json!({"action":"accept","request_key":Uuid::new_v4()}));
    let (x, y) = tokio::join!(first.send(), second.send());
    let mut statuses = [x.unwrap().status().as_u16(), y.unwrap().status().as_u16()];
    statuses.sort();
    assert_eq!(statuses, [200, 403]);
    assert_eq!(a.get("/me", &a.customer).await["held"], 6 * GRAM);
    let count: i64 = sqlx::query_scalar("SELECT count(*) FROM reservations")
        .fetch_one(&a.db)
        .await
        .unwrap();
    assert_eq!(count, 1);
}

#[sqlx::test(migrations = "./migrations")]
async fn booking_windows_and_extensions(db: PgPool) {
    let a = Api::new(db).await;
    let mut later = a.input();
    later["scheduled_at"] = json!(chrono::Utc::now() + chrono::Duration::minutes(42));
    let scheduled = a.post("/orders", &a.customer, later.clone()).await;
    let future = scheduled["id"].as_str().unwrap();
    a.action(future, &a.provider, "accept").await;
    later["request_key"] = json!(Uuid::new_v4());
    a.request("/orders", &a.customer, Some(later), 409).await;
    let now = a.create().await;
    a.action(&now, &a.provider, "accept").await;
    a.action(&now, &a.provider, "ready").await;
    let extension = json!({"action":"extend","request_key":Uuid::new_v4(),"minutes":15,"amount":3*GRAM,"expected_duration":1800});
    a.request(
        &format!("/orders/{now}/actions"),
        &a.customer,
        Some(extension.clone()),
        409,
    )
    .await;
    assert_eq!(a.get("/me", &a.customer).await["held"], 12 * GRAM);
    a.action(future, &a.customer, "cancel").await;
    let path = format!("/orders/{now}/actions");
    let original = a.get(&format!("/orders/{now}"), &a.customer).await;
    assert_eq!(original["extension_minutes"], json!([15, 30, 60]));
    let extended = a.post(&path, &a.customer, extension.clone()).await;
    let retried = a.post(&path, &a.customer, extension.clone()).await;
    assert_eq!(extended["duration"], 2700);
    assert_eq!(retried["duration"], 2700);
    let mut another = extension;
    another["request_key"] = json!(Uuid::new_v4());
    a.request(&path, &a.customer, Some(another.clone()), 409)
        .await;
    assert_eq!(a.get("/me", &a.customer).await["held"], 9 * GRAM);
    another["expected_duration"] = json!(2700);
    let new_order = a.post(&path, &a.customer, another).await;
    assert_eq!(new_order["duration"], 3600);
    assert_eq!(a.get("/me", &a.customer).await["held"], 12 * GRAM);
}

#[sqlx::test(migrations = "./migrations")]
async fn stale_presence_at_deadline_is_refunded(db: PgPool) {
    let a = Api::new(db).await;
    let id = a.create().await;
    a.action(&id, &a.provider, "accept").await;
    a.action(&id, &a.provider, "ready").await;
    sqlx::query("UPDATE orders SET deadline=now()-interval '1 second',timer_start=now()-interval '30 minutes',provider_seen=now()-interval '2 minutes'").execute(&a.db).await.unwrap();
    for _ in 0..15 {
        let result = a.get(&format!("/orders/{id}"), &a.customer).await;
        if result["status"] == "completed" {
            assert_eq!(result["elapsed"], 1680);
            assert_eq!(result["final_cost"], 5_600_000_000i64);
            assert_eq!(a.get("/me", &a.customer).await["held"], 5_600_000_000i64);
            return;
        }
        tokio::time::sleep(std::time::Duration::from_millis(180)).await;
    }
    panic!("The stale order was not finalized");
}

#[sqlx::test(migrations = "./migrations")]
async fn localization_and_command_expiry(db: PgPool) {
    use futures_util::StreamExt;
    use tokio_tungstenite::{
        connect_async,
        tungstenite::{Message, client::IntoClientRequest},
    };
    let a = Api::new(db).await;
    let response = a
        .client
        .patch(format!("{}/api/me", a.url))
        .bearer_auth(&a.provider)
        .json(&json!({"lang":"ja","alias":"Akira"}))
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let id = a.create().await;
    let accepted = a.action(&id, &a.provider, "accept").await;
    assert_eq!(accepted["task"], "周辺を散歩してください");
    a.action(&id, &a.provider, "ready").await;
    let mut request = (a.url.replace("http://", "ws://") + "/api/ws")
        .into_client_request()
        .unwrap();
    request.headers_mut().insert(
        "authorization",
        format!("Bearer {}", a.provider).parse().unwrap(),
    );
    let (mut socket, _) = connect_async(request).await.unwrap();
    let path = format!("/orders/{id}/actions");
    let first = a
        .post(
            &path,
            &a.customer,
            json!({"action":"command","request_key":Uuid::new_v4(),"text":"прямо","control_version":0,"issued_at":chrono::Utc::now()}),
        )
        .await;
    assert_eq!(
        first["events"].as_array().unwrap().last().unwrap()["body"],
        "Идите прямо"
    );
    let next = a
        .post(
            &path,
            &a.customer,
            json!({"action":"command","request_key":Uuid::new_v4(),"text":"стоп"}),
        )
        .await;
    assert_eq!(
        next["events"].as_array().unwrap().last().unwrap()["code"],
        "STOP"
    );
    let mut previous = 0;
    for (code, phrase) in [
        ("MOVE_FORWARD", "まっすぐ進んでください"),
        ("STOP", "止まってください"),
    ] {
        let delivery = tokio::time::timeout(std::time::Duration::from_secs(3), async {
            loop {
                let value = socket.next().await.unwrap().unwrap();
                if let Message::Text(payload) = value {
                    break serde_json::from_str::<Value>(&payload).unwrap();
                }
            }
        })
        .await
        .unwrap();
        assert_eq!(delivery["type"], "message");
        assert_eq!(delivery["id"], id);
        assert_eq!(delivery["supersedes"], true);
        assert_eq!(delivery["event"]["code"], code);
        assert_eq!(delivery["event"]["body"], phrase);
        assert!(!delivery.to_string().contains("Идите прямо"));
        let seq = delivery["event"]["seq"].as_i64().unwrap();
        assert!(seq > previous);
        previous = seq;
    }
    let count: i64 = sqlx::query_scalar("SELECT count(*) FROM events WHERE valid_until>now()")
        .fetch_one(&a.db)
        .await
        .unwrap();
    assert_eq!(count, 1);
    let paused = a.action(&id, &a.provider, "pause").await;
    assert!(
        paused["events"]
            .as_array()
            .unwrap()
            .iter()
            .any(|e| e["code"] == "STOP" && e["body"] == "止まってください")
    );
    let count: i64 = sqlx::query_scalar("SELECT count(*) FROM events WHERE valid_until>now()")
        .fetch_one(&a.db)
        .await
        .unwrap();
    assert_eq!(count, 0);
}

#[sqlx::test(migrations = "./migrations")]
async fn photo_requires_fresh_consent_after_a_pause(db: PgPool) {
    let a = Api::new(db).await;
    let id = a.create().await;
    a.action(&id, &a.provider, "accept").await;
    a.action(&id, &a.provider, "ready").await;
    let snapshot = format!("/orders/{id}/snapshot");
    let frame = format!("{}/api/orders/{id}/frame", a.url);
    let send = || {
        let mut jpeg = Vec::new();
        jpeg_encoder::Encoder::new(&mut jpeg, 80)
            .encode(&[115; 16 * 16 * 3], 16, 16, jpeg_encoder::ColorType::Rgb)
            .unwrap();
        let image = reqwest::multipart::Part::bytes(jpeg)
            .file_name("frame.jpg")
            .mime_str("image/jpeg")
            .unwrap();
        a.client
            .post(&frame)
            .header("x-muno", "test")
            .bearer_auth(&a.provider)
            .multipart(reqwest::multipart::Form::new().part("file", image))
            .send()
    };
    let read = |token: &str| a.client.get(&frame).bearer_auth(token).send();
    assert_eq!(send().await.unwrap().status(), StatusCode::FORBIDDEN);
    let first = a.post(&snapshot, &a.customer, json!({})).await;
    let again = a.post(&snapshot, &a.customer, json!({})).await;
    assert_eq!(first["request"], again["request"]);
    assert_eq!(send().await.unwrap().status(), StatusCode::OK);
    assert_eq!(send().await.unwrap().status(), StatusCode::FORBIDDEN);
    assert_eq!(
        read(&a.admin).await.unwrap().status(),
        StatusCode::FORBIDDEN
    );
    let result = read(&a.customer).await.unwrap();
    assert_eq!(result.status(), StatusCode::OK);
    assert_eq!(result.headers()["cache-control"], "no-store");
    assert!(result.bytes().await.unwrap().starts_with(&[255, 216, 255]));
    a.action(&id, &a.provider, "pause").await;
    assert_eq!(
        read(&a.customer).await.unwrap().status(),
        StatusCode::FORBIDDEN
    );
    let resumed = a.action(&id, &a.provider, "ready").await;
    assert_eq!(resumed["status"], "live");
    assert_eq!(
        read(&a.customer).await.unwrap().status(),
        StatusCode::NOT_FOUND
    );
}

fn movement(order: &Value) -> Value {
    json!({"action":"command","code":"MOVE_FORWARD","control_version":order["control_version"],
           "issued_at":chrono::Utc::now(),"request_key":Uuid::new_v4()})
}

#[sqlx::test(migrations = "./migrations")]
async fn directions_never_outlive_intent(db: PgPool) {
    let a = Api::new(db).await;
    let id = a.create().await;
    let path = format!("/orders/{id}/actions");
    a.action(&id, &a.provider, "accept").await;
    let live = a.action(&id, &a.provider, "ready").await;
    let delayed = movement(&live);
    let stop = a
        .post(
            &path,
            &a.customer,
            json!({"action":"command","code":"STOP","request_key":Uuid::new_v4()}),
        )
        .await;
    assert_eq!(stop["control_version"], 1);
    a.request(&path, &a.customer, Some(delayed), 409).await;
    let mut expired = movement(&stop);
    expired["issued_at"] = json!(chrono::Utc::now() - chrono::Duration::seconds(6));
    a.request(&path, &a.customer, Some(expired), 409).await;
    a.request(
        &path,
        &a.customer,
        Some(json!({"action":"command","text":"прямо","request_key":Uuid::new_v4()})),
        409,
    )
    .await;

    let mut fresh = movement(&stop);
    let now = chrono::Utc::now();
    fresh["issued_at"] = json!(now - chrono::Duration::seconds(3));
    let moved = a.post(&path, &a.customer, fresh).await;
    let expires = moved["events"].as_array().unwrap().last().unwrap()["valid_until"]
        .as_str()
        .unwrap();
    assert!(
        expires.parse::<chrono::DateTime<chrono::Utc>>().unwrap()
            <= now + chrono::Duration::seconds(2)
    );
    let before_refusal = movement(&moved);
    let blocked = a
        .post(
            &path,
            &a.provider,
            json!({"action":"issue","code":"BLOCKED","request_key":Uuid::new_v4()}),
        )
        .await;
    a.request(&path, &a.customer, Some(before_refusal), 409)
        .await;

    let before_pause = movement(&blocked);
    a.action(&id, &a.provider, "pause").await;
    let again = a.action(&id, &a.provider, "ready").await;
    a.request(&path, &a.customer, Some(before_pause), 409).await;
    let moved = a.post(&path, &a.customer, movement(&again)).await;
    let destination = a
        .post(
            &path,
            &a.customer,
            json!({"action":"destination","lat":35.658,"lon":139.701,"request_key":Uuid::new_v4()}),
        )
        .await;
    a.request(&path, &a.customer, Some(movement(&moved)), 409)
        .await;
    let count: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM events WHERE category='command' AND valid_until>now()",
    )
    .fetch_one(&a.db)
    .await
    .unwrap();
    assert_eq!(count, 0);
    a.post(&path, &a.customer, movement(&destination)).await;
}

#[sqlx::test(migrations = "./migrations")]
async fn complaint_before_video_does_not_create_ratings(db: PgPool) {
    let a = Api::new(db).await;
    let mut request = a.input();
    request["kind"] = json!("video");
    let order = a.post("/orders", &a.customer, request).await;
    let id = order["id"].as_str().unwrap();
    a.action(id, &a.provider, "accept").await;
    let case = a
        .post(
            &format!("/orders/{id}/report"),
            &a.customer,
            json!({"category":"unavailable","reason":"Нет связи до старта"}),
        )
        .await;
    let path = format!("/orders/{id}/review");
    let review = json!({"service":1,"picture":1,"connection":1,"note":""});
    a.request(&path, &a.customer, Some(review.clone()), 409)
        .await;
    a.post(
        &format!("/admin/cases/{}", case["id"].as_str().unwrap()),
        &a.admin,
        json!({"resolution":"Нет нарушения","paid":0,"upheld":false}),
    )
    .await;
    a.request(&path, &a.provider, Some(review), 409).await;
    // Historical records are retained, but do not affect the rating.
    sqlx::query("INSERT INTO reviews(order_id,author,target,service,note,created_at) VALUES ($1,$2,$3,1,'',now()-interval '2 days')")
        .bind(id.parse::<Uuid>().unwrap()).bind(a.me).bind(a.host).execute(&a.db).await.unwrap();
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT reviews FROM scores WHERE id=$1 AND as_provider")
            .bind(a.host)
            .fetch_one(&a.db)
            .await
            .unwrap(),
        0
    );
}

#[sqlx::test(migrations = "./migrations")]
async fn one_settlement_for_both_complaints(db: PgPool) {
    let a = Api::new(db).await;
    for reversed in [false, true] {
        let id = a.create().await;
        a.action(&id, &a.provider, "accept").await;
        a.action(&id, &a.provider, "ready").await;
        a.clock(&id, 900).await;
        a.action(&id, &a.customer, "finish").await;
        let path = format!("/orders/{id}/report");
        let first = a
            .post(
                &path,
                &a.customer,
                json!({"category":"quality","reason":"Пропало изображение"}),
            )
            .await;
        let other = a
            .post(
                &path,
                &a.provider,
                json!({"category":"other","reason":"Уточнить причины"}),
            )
            .await;
        let (first, last) = if reversed {
            (other, first)
        } else {
            (first, other)
        };
        let first_path = format!("/admin/cases/{}", first["id"].as_str().unwrap());
        let last_path = format!("/admin/cases/{}", last["id"].as_str().unwrap());
        let mut decision =
            json!({"resolution":"Рассмотрено","upheld":false,"paid":0,"full_refund":true});
        a.request(&first_path, &a.admin, Some(decision.clone()), 409)
            .await;
        a.post(
            &first_path,
            &a.admin,
            json!({"resolution":"Рассмотрено","upheld":false}),
        )
        .await;
        let dashboard = a.get("/admin", &a.admin).await;
        assert_eq!(
            dashboard["cases"][0]["related"][0]["resolution"],
            "Рассмотрено"
        );
        assert_eq!(
            a.get(&format!("/orders/{id}"), &a.customer).await["status"],
            "disputed"
        );
        a.request(
            &last_path,
            &a.admin,
            Some(json!({"resolution":"Рассмотрено","upheld":false})),
            409,
        )
        .await;
        decision["full_refund"] = json!(false);
        a.request(&last_path, &a.admin, Some(decision.clone()), 400)
            .await;
        decision["paid"] = json!(GRAM + GRAM / 2);
        a.post(&last_path, &a.admin, decision.clone()).await;
        a.request(&last_path, &a.admin, Some(decision), 404).await;
        let done = a.get(&format!("/orders/{id}"), &a.customer).await;
        assert_eq!(done["status"], "settled");
        assert_eq!(done["final_cost"], 1_500_000_000);
        assert_eq!(done["fee"], 150_000_000);
    }
    assert_eq!(a.get("/me", &a.provider).await["earned"], 2_700_000_000_i64);
}

#[sqlx::test(migrations = "./migrations")]
async fn overlapping_video_is_rejected_before_holding_funds(db: PgPool) {
    let a = Api::new(db).await;
    let mut booking = a.input();
    booking["kind"] = json!("video");
    let first = a.post("/orders", &a.customer, booking).await;
    a.action(first["id"].as_str().unwrap(), &a.provider, "accept")
        .await;
    a.post("/provider",&a.admin,json!({"city":"tokyo","lat":35.65937,"lon":139.70073,"hourly":12*GRAM,"eta":1,"max_minutes":60,"from_hour":0,"to_hour":24,"device":"phone","movement":"walk","online":true})).await;
    let other = a.get("/me", &a.admin).await;
    for provider in [other["id"].clone(), Value::Null] {
        let mut second = a.input();
        second["provider"] = provider;
        second["kind"] = json!("video");
        a.request("/orders", &a.customer, Some(second), 409).await;
    }
    assert_eq!(a.get("/me", &a.customer).await["held"], 6 * GRAM);
    let mut task = a.input();
    task["provider"] = other["id"].clone();
    let errand = a.post("/orders", &a.customer, task).await;
    a.action(errand["id"].as_str().unwrap(), &a.admin, "accept")
        .await;
}

#[sqlx::test(migrations = "./migrations")]
async fn promised_eta_and_shift_boundary(db: PgPool) {
    let a = Api::new(db).await;
    let mut input = a.input();
    input["eta"] = json!(10);
    a.request("/orders", &a.customer, Some(input), 409).await;
    let id = a.create().await;
    sqlx::query("UPDATE providers SET eta=10, hourly=$2 WHERE account_id=$1")
        .bind(a.host)
        .bind(20 * GRAM)
        .execute(&a.db)
        .await
        .unwrap();
    let accepted = a.action(&id, &a.provider, "accept").await;
    assert_eq!(accepted["eta"], 1);
    assert_eq!(accepted["rate"], 12 * GRAM);
    let deadline = accepted["deadline"]
        .as_str()
        .unwrap()
        .parse::<chrono::DateTime<chrono::Utc>>()
        .unwrap();
    assert!((50..=61).contains(&(deadline - chrono::Utc::now()).num_seconds()));

    for (beginning, video, expected) in [
        ("09:44:30", false, false),
        ("09:35:00", false, true),
        ("09:35:00", true, false),
        ("09:34:00", true, true),
    ] {
        let ok: bool = sqlx::query_scalar(
            "SELECT fits_booking('UTC',0,10,('2026-12-16 '||$1||'Z')::timestamptz,900,10,$2)",
        )
        .bind(beginning)
        .bind(video)
        .fetch_one(&a.db)
        .await
        .unwrap();
        assert_eq!(ok, expected, "{beginning} with video={video}");
    }

    // A 22:00 to 01:00 shift is evaluated in the provider's time zone.
    for (zone, utc, expected) in [
        ("Asia/Tokyo", "14:50:00", true),
        ("Asia/Tokyo", "15:34:00", true),
        ("Asia/Tokyo", "15:34:01", false),
        ("Europe/Paris", "14:50:00", false),
        ("America/New_York", "04:50:00", true),
    ] {
        let ok: bool = sqlx::query_scalar(
            "SELECT fits_booking($1,22,1,('2026-12-16 '||$2||'Z')::timestamptz,900,10,true)",
        )
        .bind(zone)
        .bind(utc)
        .fetch_one(&a.db)
        .await
        .unwrap();
        assert_eq!(ok, expected, "{zone}, start at {utc} UTC");
    }
}

#[sqlx::test(migrations = "./migrations")]
async fn agent_status_and_personal_funding(db: PgPool) {
    let a = Api::new(db).await;
    for revoke in [false, true] {
        let access=a.post("/access",&a.customer,json!({"name":"Guide","scopes":["read","order","commands","extend","finish"],"hours":1,"budget":6*GRAM})).await;
        let token = access["token"].as_str().unwrap();
        let order = a.rpc(token, "create_order", a.input()).await;
        let id = order["id"].as_str().unwrap();
        a.action(id, &a.provider, "accept").await;
        a.action(id, &a.provider, "ready").await;
        let path = format!("/orders/{id}/actions");
        let info = json!({"order_id":id});
        let current = a.rpc(token, "get_status", info.clone()).await;
        let moved = a
            .rpc(
                token,
                "send_instruction",
                json!({"order_id":id,"text":"прямо","request_key":Uuid::new_v4(),
            "issued_at":current["server_time"],"control_version":current["control_version"]}),
            )
            .await;
        assert_eq!(moved["control_version"], 1);
        a.post(
            &format!("/orders/{id}/progress"),
            &a.provider,
            json!({"lat":35.667,"lon":139.69,"accuracy":10,"speed":1.0}),
        )
        .await;
        sqlx::query("UPDATE orders SET progress=jsonb_set(progress,'{at}',to_jsonb((progress->>'at')::bigint-47)) WHERE id=$1")
            .bind(id.parse::<Uuid>().unwrap()).execute(&a.db).await.unwrap();
        let question =
            json!({"order_id":id,"text":"Возникли трудности?","request_key":Uuid::new_v4()});
        for (name, args) in [
            ("get_location", info.clone()),
            ("ask_question", question),
            ("get_status", info.clone()),
            ("get_events", info.clone()),
            ("get_messages", info.clone()),
        ] {
            let state = a.rpc(token, name, args).await;
            assert_eq!(state["progress"]["status"], "stale", "{name} {state}");
            assert!(state["progress"]["age_seconds"].as_i64().unwrap() >= 47);
        }
        a.action(id, &a.provider, "unshare").await;
        assert!(a.rpc(token, "get_location", info.clone()).await["progress"].is_null());
        let grant: Uuid = sqlx::query_scalar("SELECT agent_id FROM orders WHERE id=$1")
            .bind(id.parse::<Uuid>().unwrap())
            .fetch_one(&a.db)
            .await
            .unwrap();
        if revoke {
            a.post(&format!("/access/{grant}/revoke"), &a.customer, json!({}))
                .await;
        } else {
            let owner = a.action(id, &a.customer, "take_over").await;
            assert_eq!(owner["delegated"], false);
            assert_eq!(a.rpc(token, "get_status", info).await["status"], 404);
            assert_eq!(
                a.rpc(token, "list_orders", json!({})).await["orders"],
                json!([])
            );
        }
        let extended=a.post(&path,&a.customer,json!({"action":"extend","minutes":15,"amount":3*GRAM,"request_key":Uuid::new_v4(),"expected_duration":1800})).await;
        assert_eq!(extended["amount"], 9 * GRAM);
        a.clock(id, if revoke { 900 } else { 2100 }).await;
        let bill = a.action(id, &a.customer, "finish").await;
        let used: i64 = sqlx::query_scalar("SELECT used FROM grants WHERE id=$1")
            .bind(grant)
            .fetch_one(&a.db)
            .await
            .unwrap();
        assert_eq!(used, bill["final_cost"].as_i64().unwrap().min(6 * GRAM));
        let case = a
            .post(
                &format!("/orders/{id}/report"),
                &a.customer,
                json!({"category":"payment","reason":"Проверить возврат"}),
            )
            .await;
        a.post(
            &format!("/admin/cases/{}", case["id"].as_str().unwrap()),
            &a.admin,
            json!({"resolution":"Услуга оказана частично","upheld":false,"paid":2*GRAM}),
        )
        .await;
        let used: i64 = sqlx::query_scalar("SELECT used FROM grants WHERE id=$1")
            .bind(grant)
            .fetch_one(&a.db)
            .await
            .unwrap();
        assert_eq!(used, 2 * GRAM);
    }
    assert_eq!(a.get("/me", &a.customer).await["balance"], 96 * GRAM);
}

#[sqlx::test(migrations = "./migrations")]
async fn oauth_one_use_and_scope(db: PgPool) {
    use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
    use sha2::{Digest, Sha256};
    use url::Url;

    let a = Api::new(db).await;
    let uri = "http://127.0.0.1:15566/callback";
    let registration = a
        .client
        .post(format!("{}/oauth/register", a.url))
        .json(&json!({"client_name":"Travel","redirect_uris":[uri]}))
        .send()
        .await
        .unwrap();
    assert_eq!(registration.status(), StatusCode::CREATED);
    let data = registration.json::<Value>().await.unwrap();
    let client = data["client_id"].as_str().unwrap();
    let verifier = "x".repeat(54);
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(&verifier));
    let mut choice = json!({"response_type":"code","client_id":client,"redirect_uri":uri,"code_challenge":challenge,"code_challenge_method":"S256","scope":"read","state":"expected","resource":format!("{}/mcp",a.url),"allow":true,"budget":0});
    let redirect = a.post("/access/request", &a.customer, choice.clone()).await;
    let target = Url::parse(redirect["redirect"].as_str().unwrap()).unwrap();
    let fields: std::collections::BTreeMap<_, _> = target.query_pairs().collect();
    assert_eq!(fields["state"], "expected");
    let code = fields["code"].as_ref();
    choice["redirect_uri"] = json!("http://127.0.0.1:15566/other");
    a.request("/access/request", &a.customer, Some(choice), 403)
        .await;
    let request = |key: &str| {
        a.client.post(format!("{}/oauth/token", a.url)).form(&[
            ("client_id", client),
            ("code", code),
            ("code_verifier", key),
            ("grant_type", "authorization_code"),
            ("redirect_uri", uri),
        ])
    };
    assert_eq!(
        request(&"y".repeat(54)).send().await.unwrap().status(),
        StatusCode::FORBIDDEN
    );
    let granted = request(&verifier).send().await.unwrap();
    assert_eq!(granted.status(), StatusCode::OK);
    assert_eq!(granted.headers()["cache-control"], "no-store");
    let value: Value = granted.json().await.unwrap();
    assert_eq!(value["scope"], "read");
    let token = value["access_token"].as_str().unwrap();
    let denied = a.rpc(token, "create_order", a.input()).await;
    assert_eq!(denied["status"], 403);
    assert_eq!(
        request(&verifier).send().await.unwrap().status(),
        StatusCode::FORBIDDEN
    );
    a.request("/me", token, None, 401).await;
}
