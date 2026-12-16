package com.munosapien.app

import java.math.BigDecimal
import java.math.RoundingMode
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale
import java.util.UUID
import org.json.JSONArray
import org.json.JSONObject

const val GRAM = 1_000_000_000L

fun quote(rate: Long, seconds: Int): Long {
    require(rate in 0..1000L * GRAM && seconds in 0..7200)
    return (rate * seconds + 3599L) / 3600L
}

fun String.nanos(): Long {
    val s = trim().replace(',', '.')
    if (!Regex("""\d{1,5}(\.\d{0,9})?""").matches(s)) return 0
    return s.toBigDecimal().movePointRight(9).longValueExact()
}

fun Long.grams(digits: Int = 9): String =
    BigDecimal.valueOf(this, 9)
        .setScale(digits, RoundingMode.HALF_UP)
        .stripTrailingZeros()
        .toPlainString()

fun Long.price(digits: Int = 4) = grams(digits).replace('.', ',') + " GRAM"

fun minutesText(value: Int) = if (value % 60 == 0) "${value / 60} ч" else "$value мин"

fun clockText(value: Long): String {
    val s = value.coerceAtLeast(0)
    return if (s >= 3600) "%d:%02d:%02d".format(s / 3600, s / 60 % 60, s % 60)
    else "%02d:%02d".format(s / 60, s % 60)
}

fun epoch(text: String): Long = runCatching { Instant.parse(text).epochSecond }.getOrDefault(0)

fun localTime(at: Long, zone: String? = null): String {
    val fmt =
        DateTimeFormatter.ofPattern(
            if (zone == null) "d MMM, HH:mm" else "HH:mm",
            Locale.forLanguageTag("ru"),
        )
    return fmt.withZone(zone?.let { ZoneId.of(it) } ?: ZoneId.systemDefault())
        .format(Instant.ofEpochSecond(at))
}

fun requestId(): String = UUID.randomUUID().toString()

fun json(vararg values: Pair<String, Any?>) =
    JSONObject().apply {
        for ((k, v) in values) if (v != null) put(k, v)
    }

fun JSONArray.objects(): List<JSONObject> = List(length()) { getJSONObject(it) }

fun JSONArray.words(): List<String> = List(length()) { getString(it) }

fun JSONObject.maybe(key: String) = if (isNull(key)) null else getString(key)

val languages =
    linkedMapOf(
        "ru" to "Русский",
        "en" to "English",
        "ja" to "日本語",
        "fr" to "Français",
        "tr" to "Türkçe",
        "es" to "Español",
        "zh" to "中文",
        "it" to "Italiano",
    )
val devices =
    linkedMapOf(
        "phone" to "Телефон",
        "glasses" to "Очки",
        "external" to "Внешняя камера",
        "stream" to "Сетевой поток",
        "360" to "Камера 360°",
    )
val transport =
    linkedMapOf(
        "walk" to "Пешком",
        "bike" to "Велосипед",
        "ride" to "Транспорт",
        "other" to "Другое",
    )
val statuses =
    mapOf(
        "pending" to "Ждём подтверждения",
        "open" to "Поиск исполнителя",
        "accepted" to "Подключение",
        "live" to "В процессе",
        "paused" to "На паузе",
        "completed" to "Ожидает расчёта",
        "expired" to "Время истекло",
        "cancelled" to "Отменён",
        "settled" to "Завершён",
        "disputed" to "На рассмотрении",
    )
val payments =
    mapOf(
        "sandbox" to "Тестовое зачисление",
        "hold" to "Резерв",
        "extension" to "Продление",
        "payout" to "Выплата",
        "refund" to "Возврат",
        "release" to "Расчёт",
        "deposit" to "Пополнение",
        "withdrawal" to "Вывод",
    )
val progressStates =
    mapOf(
        "uncertain" to "Низкая точность",
        "arrived" to "На месте",
        "stopped" to "Остановился",
        "moving_away" to "Удаляется от точки",
        "moving" to "В пути",
        "waiting" to "Без движения",
        "stale" to "Позиция устарела",
    )
val durations = listOf(15, 30, 60, 120)
val problems =
    linkedMapOf(
        "unsafe" to "Небезопасно",
        "unavailable" to "Невыполнимо",
        "abuse" to "Оскорбление",
        "payment" to "Оплата",
        "quality" to "Качество",
        "other" to "Другое",
    )
val accessRights =
    linkedMapOf(
        "read" to "Статус и переписка",
        "order" to "Создавать заказы",
        "commands" to "Управлять и общаться",
        "photo" to "Запрашивать снимки",
        "extend" to "Продлевать",
        "finish" to "Завершать",
    )
val tasks = listOf("Прогулка по району", "Уточните стоимость товара", "Покажите указанное место")

data class Geo(val lat: Double, val lon: Double) {
    constructor(j: JSONObject) : this(j.getDouble("lat"), j.getDouble("lon"))

    fun label() = String.format(Locale.US, "%.5f, %.5f", lat, lon)
}

data class City(val raw: JSONObject) {
    val name = raw.getString("name")
    val slug = raw.getString("slug")
    val country = raw.getString("country")
    val label =
        if (slug.startsWith("gn-")) "$name, $country" else raw.getString("district") + ", " + name
    val zone = raw.getString("zone")
    val point = Geo(raw)
    val online = raw.getInt("online")
    val base = raw.optDouble("hourly_usd", 0.0)
    val gramUsd = raw.optDouble("gram_usd", 0.0)
    val period = raw.optString("period", "")
    val photo = BuildConfig.BASE_URL + "/cities/$slug.webp"
}

data class Place(val city: City, val point: Geo = city.point, val title: String = city.label)

data class Person(val raw: JSONObject) {
    val id = raw.getString("id")
    val name = raw.getString("alias")
    val point = Geo(raw)
    val device = raw.getString("device")
    val movement = raw.getString("movement")
    val rate = raw.getLong("hourly")
    val eta = raw.getInt("eta")
    val max = raw.getInt("max_minutes")
    val stars = if (raw.getInt("reviews") > 0) "★ %.2f".format(raw.getDouble("rating")) else ""
    val quality = raw.getInt("quality")
    val demo = raw.getBoolean("demo")
}

data class Work(
    val city: String,
    val point: Geo,
    val zone: String,
    val hourly: String = "12",
    val device: String = "phone",
    val move: String = "walk",
    val eta: Int = 1,
    val max: Int = 120,
    val from: Int = 0,
    val to: Int = 24,
    val online: Boolean = false,
    val grade: Int = 0,
    val area: City? = null,
) {
    constructor(
        j: JSONObject
    ) : this(
        j.getString("city"),
        Geo(j),
        j.getString("timezone"),
        j.getLong("hourly").grams(),
        j.getString("device"),
        j.getString("movement"),
        j.getInt("eta"),
        j.getInt("max_minutes"),
        j.getInt("from_hour"),
        j.getInt("to_hour"),
        j.getBoolean("online"),
        j.getInt("quality"),
        j.optJSONObject("area")?.let(::City),
    )

    constructor(c: City) : this(c.slug, c.point, c.zone)

    fun body() =
        json(
            "city" to city,
            "lat" to point.lat,
            "lon" to point.lon,
            "timezone" to zone,
            "hourly" to hourly.nanos(),
            "device" to device,
            "movement" to move,
            "eta" to eta,
            "max_minutes" to max,
            "from_hour" to from,
            "to_hour" to to,
            "online" to online,
        )
}

data class Account(val raw: JSONObject) {
    val id = raw.getString("id")
    val name = raw.getString("alias")
    val lang = raw.getString("lang")
    val balance = raw.getLong("balance")
    val held = raw.getLong("held")
    val earned = raw.getLong("earned")
    val work = raw.optJSONObject("provider")?.let(::Work)
    val sandbox = raw.getBoolean("sandbox")

    fun score(provider: Boolean): String {
        val rating =
            raw.optJSONArray("ratings")?.objects()?.firstOrNull {
                it.optBoolean("as_provider") == provider
            }
        return if (rating != null && (rating.optInt("reviews") > 0 || rating.optInt("faults") > 0))
            "★ %.2f".format(rating.getDouble("rating"))
        else "Новый профиль"
    }
}

data class Event(val raw: JSONObject) {
    val seq = raw.getLong("seq")
    val code = raw.optString("code")
    val who = raw.maybe("actor")
    val body = raw.optString("body")
    val category = raw.getString("category")
    val expires = raw.maybe("valid_until")?.let(::epoch)
    val created = epoch(raw.getString("created_at"))

    fun current(now: Long) = expires == null || expires > now
}

data class Order(val raw: JSONObject) {
    val id = raw.getString("id")
    val point = Geo(raw)
    val status = raw.getString("status")
    val customer = raw.getString("my_role") == "customer"
    val provider = raw.maybe("provider")
    val other =
        if (customer) raw.maybe("provider_name") ?: "Поиск исполнителя"
        else raw.getString("customer_name")
    val title = raw.getString("label")
    val slug = raw.getString("city")
    val task = raw.getString("task")
    val video = raw.getString("kind") == "video"
    val demo = raw.getBoolean("demo")
    val active = status in listOf("accepted", "live", "paused")
    val live = status == "live"
    val ended = !active && status !in listOf("open", "pending")
    val ready = !raw.isNull("ready_at")
    val reviewed = raw.optBoolean("my_review")
    val hasStarted = !raw.isNull("started_at")
    val delegated = raw.optBoolean("delegated")
    val controlVersion = raw.optLong("control_version")
    val invitation = !customer && status == "pending"
    val customerPause = !video && status == "paused" && !raw.isNull("paused_by") &&
        raw.optString("paused_by") == raw.optString("customer")
    val extensionMinutes = raw.optJSONArray("extension_minutes")?.let { values ->
        List(values.length()) { values.getInt(it) }
    }.orEmpty()
    val amount = raw.getLong("amount")
    val rate = raw.optLong("rate")
    val finalCost = raw.getLong("final_cost")
    val fee = raw.getLong("fee")
    val duration = raw.getInt("duration")
    val startAt = epoch(raw.getString("scheduled_at"))
    val deadline = epoch(raw.getString("deadline"))
    val events = raw.optJSONArray("events")?.objects()?.map(::Event).orEmpty()
    val progress = raw.optJSONObject("progress")
    val targetName = if (invitation) "Время на ответ" else statuses[status] ?: status
    val server = Instant.parse(raw.getString("server_time"))
    private var offsetMillis = server.toEpochMilli() - System.currentTimeMillis()

    fun commandContext() = json(
        "control_version" to controlVersion,
        "issued_at" to Instant.now().plusMillis(offsetMillis).toString(),
    )

    fun receive(delivery: JSONObject): Order? {
        if (delivery.optString("id") != id || delivery.optString("status") != status) return null

        val version = delivery.optLong("control_version", controlVersion)
        if (version < controlVersion) return this

        val latest = Event(delivery.getJSONObject("event"))
        if (latest.seq <= (events.lastOrNull()?.seq ?: 0L)) return this

        val retained = JSONArray()
        val expires = delivery.optBoolean("supersedes")
        for (event in events.takeLast(99)) {
            if (expires && event.category == "command" && (event.expires ?: 0) > latest.created) {
                retained.put(
                    JSONObject(event.raw.toString())
                        .put("valid_until", latest.raw.getString("created_at"))
                )
            } else {
                retained.put(event.raw)
            }
        }
        retained.put(latest.raw)
        val next = JSONObject()
        raw.keys().forEach { key -> if (key != "events") next.put(key, raw.get(key)) }
        next.put("events", retained)
        next.put("control_version", version)
        return Order(next).also { it.offsetMillis = offsetMillis }
    }

    fun now(local: Long) = local + offsetMillis / 1000

    fun used(now: Long): Int {
        val extra = raw.maybe("timer_start")?.let { (now - epoch(it)).coerceAtLeast(0) } ?: 0L
        return (raw.getInt("elapsed") + extra).coerceIn(0, duration.toLong()).toInt()
    }

    fun extra(min: Int) = quote(rate, duration + min * 60) - amount
}

data class Catalog(val raw: JSONObject) {
    val questions = raw.getJSONArray("questions").words()
    val answers = raw.getJSONArray("answers").words()
    val steps = raw.getJSONArray("directions").words()

    fun label(code: String, lang: String) =
        raw.getJSONObject("phrases").getJSONObject(code).optString(lang, code)
}
