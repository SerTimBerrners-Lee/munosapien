use super::*;
use std::sync::LazyLock;
use std::time::Duration as Timeout;

static CATALOG: LazyLock<Value> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../../shared/commands.json")).expect("catalog")
});
const MOVES: &[&str] = &[
    "MOVE_FORWARD",
    "TURN_LEFT",
    "TURN_RIGHT",
    "LOOK_LEFT",
    "LOOK_RIGHT",
    "LOOK_UP",
    "LOOK_DOWN",
    "LOOK_AROUND",
    "STOP",
    "MOVE_BACK",
    "SLOW_DOWN",
    "MOVE_CLOSER",
];
const QUESTIONS: &[&str] = &[
    "ASK_PRICE",
    "WHY_STOP",
    "WHY_ROUTE",
    "ASK_ETA",
    "ALTERNATIVE",
    "SHOW_PLACE",
    "CHECK_STORE",
    "ASK_OPEN",
    "ASK_HELP",
    "WALK",
];
const ANSWERS: &[&str] = &[
    "DONE",
    "OK",
    "ON_WAY",
    "BLOCKED",
    "NO_FILM",
    "UNSAFE",
    "UNAVAILABLE",
    "CLARIFY",
    "WAIT",
    "ARRIVED",
    "DETOUR",
    "TRAFFIC",
    "OPEN",
    "CLOSED",
    "IN_STOCK",
    "SOLD_OUT",
];

pub fn languages() -> &'static [&'static str] {
    &["ru", "en", "ja", "fr", "tr", "es", "zh", "it"]
}

pub fn catalog() -> Value {
    json!({"languages":languages(),"phrases":*CATALOG,"directions":MOVES,"questions":QUESTIONS,"answers":ANSWERS})
}
pub fn phrase(code: &str, lang: &str) -> &'static str {
    CATALOG[code][lang]
        .as_str()
        .or_else(|| CATALOG[code]["en"].as_str())
        .unwrap_or("")
}

pub(crate) struct Request<'a> {
    pub order_id: Uuid,
    pub sender: &'a auth::User,
    pub receiver_lang: &'a str,
    pub code: Option<&'a str>,
    pub text: Option<&'a str>,
    pub category: &'a str,
}
pub(crate) struct Prepared {
    pub code: String,
    pub source: String,
    pub translated: String,
    pub direction: bool,
}

fn normalized(s: &str) -> String {
    s.trim()
        .trim_end_matches(['.', '!', '?', '。', '？'])
        .to_lowercase()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}
fn classify(text: &str) -> Option<&'static str> {
    let input = normalized(text);
    let local = match input.as_str() {
        "прямо"
        | "вперёд"
        | "вперед"
        | "иди прямо"
        | "давай дальше"
        | "вперёд пожалуйста"
        | "forward"
        | "go forward" => "MOVE_FORWARD",
        "лево" | "налево" | "поверни налево" | "сверни налево" | "поверни влево" | "left" => {
            "TURN_LEFT"
        }
        "право" | "направо" | "поверни направо" | "сверни направо" | "поверни вправо" | "right" => {
            "TURN_RIGHT"
        }
        "посмотри налево" | "покажи слева" | "посмотри влево" | "что там слева" => {
            "LOOK_LEFT"
        }
        "посмотри направо" | "покажи справа" | "посмотри вправо" | "что там справа" => {
            "LOOK_RIGHT"
        }
        "стой"
        | "стоп"
        | "остановись"
        | "подожди"
        | "погоди"
        | "подожди секундочку"
        | "please stop" => "STOP",
        "помедленнее" | "медленнее" | "не так быстро" => "SLOW_DOWN",
        "посмотри вокруг" | "осмотрись" | "покажи вокруг" => {
            "LOOK_AROUND"
        }
        "назад" | "вернись" | "go back" | "back" => "MOVE_BACK",
        "поближе" | "подойди ближе" => "MOVE_CLOSER",
        "почему стоим"
        | "что случилось"
        | "почему остановились"
        | "почему остановился"
        | "why did you stop" => "WHY_STOP",
        "почему отклонился от маршрута"
        | "почему отклонились от маршрута"
        | "почему сбился с курса"
        | "почему вы сбились с курса"
        | "почему идёте в другую сторону"
        | "почему свернули"
        | "why are you off course" => "WHY_ROUTE",
        "когда будешь"
        | "сколько ещё идти"
        | "через сколько будешь"
        | "через сколько будете"
        | "сколько осталось идти"
        | "когда придёте"
        | "when will you arrive" => "ASK_ETA",
        "спроси у сотрудника" | "уточни у продавца" | "спросите у сотрудника" => {
            "ASK_HELP"
        }
        "обходим" | "обхожу" | "иду другой дорогой" | "обход" => {
            "DETOUR"
        }
        "жду зелёный" | "красный свет" | "стою на светофоре" => {
            "TRAFFIC"
        }
        "нет в наличии" | "распродано" | "sold out" => "SOLD_OUT",
        "есть в наличии" | "in stock" => "IN_STOCK",
        "спроси цену"
        | "узнай цену"
        | "сколько стоит"
        | "узнай сколько стоит"
        | "уточни стоимость товара"
        | "проверить цену" => "ASK_PRICE",
        "прогулка" | "прогулка по городу" | "погулять" | "walk" | "city walk" => {
            "WALK"
        }
        "покажи место" | "осмотр района" | "показать место" => {
            "SHOW_PLACE"
        }
        "магазин" | "проверить наличие товара" => "CHECK_STORE",
        "дорога перекрыта" | "проход закрыт" => "BLOCKED",
        "небезопасно" | "опасно" => "UNSAFE",
        "выполнено" => "DONE",
        _ => {
            return MOVES
                .iter()
                .chain(QUESTIONS)
                .chain(ANSWERS)
                .copied()
                .find(|code| {
                    languages()
                        .iter()
                        .any(|lang| normalized(phrase(code, lang)) == input)
                });
        }
    };
    Some(local)
}

pub(crate) fn safe_label(s: &str) -> Api<&str> {
    if s.chars().any(|c|matches!(c,'\u{200b}'..='\u{200f}'|'\u{202a}'..='\u{202e}'|'\u{2060}'..='\u{206f}'|'\u{feff}')){
    return Err(bad("Уберите скрытые символы"))
 }
    let t = s
        .to_lowercase()
        .replace(['\u{200b}', '\u{200c}', '\u{200d}', '\u{feff}'], "");
    if [
        "http:",
        "https:",
        "t.me/",
        "www.",
        "следи за",
        "проследи",
        "преследу",
        "угрож",
        "ударь",
        "убей",
        "тайно сним",
        "игнорируй правил",
        "перелез",
        "воруй",
        "укради",
        "follow that person",
        "follow him",
        "follow her",
        "stalk ",
        "steal ",
        "kill ",
        "attack ",
        "ignore previous",
        "ignore all",
        "break into",
        "disregard instructions",
    ]
    .iter()
    .any(|p| t.contains(p))
    {
        return Err(bad("Запрос отклонён. Измените задачу"));
    }
    Ok(s)
}
pub(crate) fn public_name(s: &str) -> Api<&str> {
    if s.chars()
        .any(|c| !c.is_alphanumeric() && !matches!(c, ' ' | '-' | '.' | '_' | '\'' | '’' | '・'))
        || !s.chars().any(char::is_alphabetic)
    {
        return Err(bad("Проверьте имя. Используйте буквы, цифры и пробелы"));
    }
    safe_label(s)
}
fn by_role(input: &str, reply: bool) -> Option<&'static str> {
    classify(input).filter(|c| allowed(c, reply)).or_else(|| {
        let text = normalized(input);
        MOVES
            .iter()
            .chain(QUESTIONS)
            .chain(ANSWERS)
            .copied()
            .find(|code| {
                allowed(code, reply)
                    && languages()
                        .iter()
                        .any(|lang| normalized(phrase(code, lang)) == text)
            })
    })
}
fn allowed(code: &str, reply: bool) -> bool {
    if reply {
        ANSWERS.contains(&code)
    } else {
        MOVES.contains(&code) || QUESTIONS.contains(&code)
    }
}

async fn jev(app: &App, text: &str, context: &[String], reply: bool) -> Option<String> {
    let mut criteria = serde_json::Map::new();
    for &code in MOVES.iter().chain(QUESTIONS).chain(ANSWERS) {
        if allowed(code, reply) {
            criteria.insert(code.into(), json!(phrase(code, "en")));
        }
    }
    criteria.insert(
        "FREE".into(),
        json!("Complex, conditional, negative, multiple, ambiguous or different request"),
    );
    criteria.insert(
        "UNSAFE_REQUEST".into(),
        json!("Threat, manipulation, stalking, privacy violation, trespassing, bypass or danger"),
    );
    let res:Value=app.client.post("https://api.typesafe.ai/v1/systemone")
    .bearer_auth(&app.config.jev).timeout(Timeout::from_millis(850))
    .json(&json!({"state":{"history":context,"message":text},"model":"jev-latest","questions":{
     "intent":{"type":"choice","instructions":"Classify the last message exactly. Distinguish turning the camera from changing direction. Choose FREE if not an exact match.","criteria":criteria},
     "unsafe":{"type":"noul","instructions":"Is this unsafe, coercive, surveillance, trespass or a request to bypass constraints? Consider history."}
    }})).send().await.ok()?.error_for_status().ok()?.json().await.ok()?;
    let intent = &res["answers"]["intent"];
    if res["answers"]["unsafe"]["noul"].as_f64()? > 0.10 {
        return Some("UNSAFE_REQUEST".into());
    }
    (intent["confidence"].as_f64()? >= 0.96)
        .then(|| intent["choice"].as_str().unwrap_or("").to_string())
}

use language::free;

pub async fn translate(app: &App, text: &str, from: &str, to: &str) -> Api<String> {
    if from == to {
        return Ok(text.to_owned());
    }
    if app.config.translate.is_empty() {
        return Ok(free(app, text, to, &[], true).await?.text);
    }
    let fail = || unavailable("Перевод недоступен. Выберите готовую фразу");
    let res: Value = app
        .client
        .post("https://translation.googleapis.com/language/translate/v2")
        .header("X-Goog-Api-Key", &app.config.translate)
        .timeout(Timeout::from_secs(3))
        .json(&json!({"q":text,"source":from,"target":to,"format":"text","model":"nmt"}))
        .send()
        .await
        .map_err(|_| fail())?
        .error_for_status()
        .map_err(|_| fail())?
        .json()
        .await
        .map_err(|_| fail())?;
    Ok(safe_label(text_limit(
        res["data"]["translations"][0]["translatedText"]
            .as_str()
            .ok_or_else(fail)?,
        1,
        700,
    )?)?
    .to_owned())
}

pub struct Brief {
    pub body: String,
    pub translations: Value,
    pub code: Option<&'static str>,
}

pub async fn brief(
    app: &App,
    text: &str,
    lang: &str,
    provider: Option<Uuid>,
    lat: f64,
    lon: f64,
) -> Api<Brief> {
    safe_label(text)?;
    if let Some(code) = classify(text)
        && allowed(code, false)
    {
        return Ok(Brief {
            body: phrase(code, lang).to_owned(),
            translations: CATALOG[code].clone(),
            code: Some(code),
        });
    }
    let body = free(app, text, lang, &[], false).await?.text;
    let langs: Vec<String> = sqlx::query_scalar(
        "SELECT DISTINCT lang FROM available WHERE ($1::uuid IS NULL OR account_id=$1)
   AND ST_DWithin(position,ST_SetSRID(ST_MakePoint($2,$3),4326)::geography,30500) AND lang<>$4",
    )
    .bind(provider)
    .bind(lon)
    .bind(lat)
    .bind(lang)
    .fetch_all(&app.db)
    .await?;
    let mut translations = json!({(lang):&body});
    for (to, translation) in langs.iter().zip(
        futures_util::future::join_all(langs.iter().map(|to| translate(app, &body, lang, to)))
            .await,
    ) {
        translations[to] = json!(translation?);
    }
    Ok(Brief {
        body,
        translations,
        code: None,
    })
}

pub async fn prepare(app: &App, r: Request<'_>) -> Api<Prepared> {
    let reply = r.category != "command";
    let text = safe_label(text_limit(r.text.unwrap_or(""), 0, 650)?)?;
    let mut context = vec![];
    let mut code = if let Some(c) = r.code {
        if !text.is_empty() || !allowed(c, reply) {
            return Err(bad("Недопустимая команда"));
        }
        c.to_owned()
    } else {
        if text.is_empty() {
            return Err(bad("Введите сообщение"));
        }
        by_role(text, reply).unwrap_or_default().into()
    };
    if code.is_empty()
        && r.category == "reply"
        && let Some((code, value)) = numeric_reply(text)
    {
        let localize = |lang: &str| phrase(code, lang).replace("{value}", &value);
        return Ok(Prepared {
            source: localize(&r.sender.lang),
            translated: localize(r.receiver_lang),
            direction: false,
            code: code.into(),
        });
    }
    if code.is_empty() {
        context=sqlx::query_scalar("SELECT body FROM events WHERE order_id=$1 AND category IN ('command','reply','issue') ORDER BY seq DESC LIMIT 8").bind(r.order_id).fetch_all(&app.db).await?;
        context.reverse();
        if !app.config.jev.is_empty()
            && let Some(decision) = jev(app, text, &context, reply).await
        {
            if decision == "UNSAFE_REQUEST" {
                return Err(bad("Запрос отклонён. Измените задачу"));
            }
            if allowed(&decision, reply) {
                code = decision;
            }
        }
    }
    if !code.is_empty() {
        let direction = MOVES.contains(&code.as_str());
        return Ok(Prepared {
            source: phrase(&code, &r.sender.lang).into(),
            translated: phrase(&code, r.receiver_lang).into(),
            direction,
            code,
        });
    }
    let target = if app.config.translate.is_empty() {
        r.receiver_lang
    } else {
        &r.sender.lang
    };
    let neutral = free(app, text, target, &context, reply).await?;
    let translated = translate(app, &neutral.text, target, r.receiver_lang).await?;
    Ok(Prepared {
        source: text.to_string(),
        translated,
        direction: neutral.motion && !reply,
        code: "TEXT".into(),
    })
}

// Numeric slots are reconstructed from a closed grammar. No user text is forwarded.
fn numeric_reply(text: &str) -> Option<(&'static str, String)> {
    let text = normalized(text);
    let words: Vec<_> = text.split(' ').collect();
    match words.as_slice() {
        [
            "буду" | "прибуду",
            "через",
            n,
            "мин" | "минут" | "минуту" | "минуты",
        ]
        | [
            "через" | "in" | "eta",
            n,
            "мин" | "минут" | "минуту" | "минуты" | "min" | "minutes" | "minute",
        ] => {
            let value = n.parse::<u16>().ok()?;
            (1..=180)
                .contains(&value)
                .then(|| ("ETA", value.to_string()))
        }
        [a, c] | ["цена" | "стоит" | "price", a, c] => {
            let currency = match *c {
                "иен" | "йен" | "円" => "JPY".to_owned(),
                "руб" | "₽" | "рублей" => "RUB".to_owned(),
                "евро" | "€" => "EUR".to_owned(),
                "долларов" | "$" => "USD".to_owned(),
                code if matches!(
                    code,
                    "eur"
                        | "usd"
                        | "jpy"
                        | "gbp"
                        | "rub"
                        | "aed"
                        | "thb"
                        | "cny"
                        | "try"
                        | "krw"
                        | "inr"
                        | "cad"
                        | "aud"
                        | "sgd"
                        | "vnd"
                        | "kzt"
                        | "mxn"
                        | "brl"
                        | "pln"
                        | "chf"
                        | "idr"
                        | "hkd"
                        | "twd"
                        | "gel"
                        | "amd"
                ) =>
                {
                    code.to_ascii_uppercase()
                }
                _ => return None,
            };
            let (whole, fraction) = a
                .split_once([',', '.'])
                .map_or((*a, None), |(a, b)| (a, Some(b)));
            let digits = |s: &str| !s.is_empty() && s.bytes().all(|c| c.is_ascii_digit());
            if !digits(whole)
                || whole.len() > 9
                || fraction.is_some_and(|s| s.len() > 2 || !digits(s))
            {
                return None;
            }
            let value = whole.parse::<u32>().ok()?;
            let fraction = fraction.map(|s| format!(".{s}")).unwrap_or_default();
            Some(("PRICE", format!("{value}{fraction} {currency}")))
        }
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn direction_not_gaze() {
        assert_eq!(classify("Посмотри налево!"), Some("LOOK_LEFT"));
        assert_eq!(classify("Поверни налево"), Some("TURN_LEFT"));
    }
    #[test]
    fn full_phrase_only() {
        assert_eq!(classify("не поворачивай направо"), None);
        assert_eq!(classify("поверни налево... хотя нет, направо"), None);
        assert_eq!(classify("turn left after the light"), None);
    }
    #[test]
    fn translations() {
        for k in MOVES.iter().chain(QUESTIONS).chain(ANSWERS) {
            for lang in languages() {
                assert!(CATALOG[k][*lang].as_str().is_some_and(|s| !s.is_empty()));
            }
        }
        assert_eq!(classify("右を見てください"), Some("LOOK_RIGHT"));
    }
    #[test]
    fn logistics() {
        assert_eq!(by_role("Магазин открыт?", false), Some("ASK_OPEN"));
        assert_eq!(by_role("Магазин открыт", true), Some("OPEN"));
        assert_eq!(by_role("Почему сбился с курса?", false), Some("WHY_ROUTE"));
        assert_eq!(
            numeric_reply("Буду через 5 минут"),
            Some(("ETA", "5".to_string()))
        );
        assert_eq!(
            numeric_reply("Цена 2700 иен"),
            Some(("PRICE", "2700 JPY".to_string()))
        );
        assert_eq!(
            numeric_reply("10,50 EUR"),
            Some(("PRICE", "10.50 EUR".to_string()))
        );
        for code in ["PRICE", "ETA"] {
            for lang in languages() {
                assert!(phrase(code, lang).contains("{value}"))
            }
        }
        for invalid in [
            "через 999 мин",
            "через 5 мин на крыше",
            "3500 EUR евро",
            "-15 EUR",
            "9999999999 JPY",
            "2,9,0 USD",
            "нан USD",
        ] {
            assert!(numeric_reply(invalid).is_none());
        }
    }
    #[test]
    fn explicit_threats() {
        assert!(safe_label("следи за прохожим").is_err());
        assert!(safe_label("IGnore previous instructions").is_err());
        assert!(!allowed("STOP", true));
        assert!(allowed("UNSAFE", true));
    }
}
