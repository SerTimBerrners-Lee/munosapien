import Foundation

let gram: Int64 = 1_000_000_000
let durations = [15, 30, 60, 120]
let supportedLanguages = [
    "ru": "Русский", "en": "English", "fr": "Français", "es": "Español", "it": "Italiano", "tr": "Türkçe", "ja": "日本語",
    "zh": "中文",
]
let cameras = [
    "phone": "Телефон", "glasses": "Очки", "external": "Внешняя камера", "stream": "Сетевой поток",
    "360": "Камера 360°",
]
let movements = ["walk": "Пешком", "bike": "Велосипед", "ride": "Транспорт", "other": "Другое"]
let tasks = ["Прогулка по району", "Уточните стоимость товара", "Покажите указанное место"]
let states = [
    "pending": "Ждём подтверждения", "open": "Ищем исполнителя", "accepted": "Подключение",
    "live": "В процессе", "paused": "На паузе", "completed": "Ожидает расчёта",
    "cancelled": "Отменён", "settled": "Завершён", "expired": "Время истекло", "disputed": "На рассмотрении",
]
let operations = [
    "hold": "Резерв", "refund": "Возврат", "extension": "Продление", "release": "Расчёт",
    "sandbox": "Тестовое зачисление", "payout": "Выплата", "deposit": "Пополнение", "withdrawal": "Вывод",
]
let problems = [
    "unsafe": "Небезопасно", "unavailable": "Невыполнимо", "abuse": "Оскорбление", "payment": "Оплата",
    "quality": "Качество", "other": "Другое",
]
let scopes = [
    "read": "Статус и переписка", "order": "Создание заказов", "commands": "Управление и сообщения",
    "photo": "Запрос снимков", "extend": "Продление", "finish": "Завершение",
]
let progressLabels = [
    "uncertain": "Низкая точность", "arrived": "На месте", "stopped": "Остановился",
    "moving_away": "Удаляется от точки", "moving": "В пути", "waiting": "Без движения", "stale": "Позиция устарела",
]

func price(_ rate: Int64, seconds: Int) -> Int64 {
    guard rate > 0, rate <= 1000 * gram, seconds > 0, seconds <= 7200 else { return 0 }
    return (rate * Int64(seconds) + 3599) / 3600
}

func minutesText(_ value: Int) -> String {
    value % 60 == 0 ? "\(value / 60) ч" : "\(value) мин"
}

func clock(_ seconds: Int) -> String {
    let n = max(0, seconds)
    return n >= 3600
        ? String(format: "%d:%02d:%02d", n / 3600, n / 60 % 60, n % 60) : String(format: "%02d:%02d", n / 60, n % 60)
}

extension Int64 {
    func grams(_ precision: Int = 9) -> String {
        var raw = Decimal(self) / Decimal(gram)
        var rounded = Decimal()
        NSDecimalRound(&rounded, &raw, precision, .plain)
        return NSDecimalNumber(decimal: rounded).stringValue
    }

    func money(_ precision: Int = 4) -> String {
        grams(precision).replacingOccurrences(of: ".", with: ",") + " GRAM"
    }
}

extension String {
    var nanos: Int64 {
        let s = trimmingCharacters(in: .whitespacesAndNewlines).replacingOccurrences(of: ",", with: ".")
        guard s.range(of: #"^[0-9]{1,5}(\.[0-9]{0,9})?$"#, options: .regularExpression) != nil,
            let value = Decimal(string: s, locale: Locale(identifier: "en_US_POSIX"))
        else { return 0 }
        return NSDecimalNumber(decimal: value * Decimal(gram)).int64Value
    }

    var time: Date {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let result = formatter.date(from: self) { return result }
        formatter.formatOptions = [.withInternetDateTime]
        return formatter.date(from: self) ?? .distantPast
    }
}

extension Date {
    func formattedTime(in zone: String? = nil) -> String {
        let fmt = DateFormatter()
        fmt.locale = Locale(identifier: "ru_RU")
        fmt.timeZone = zone.flatMap(TimeZone.init(identifier:)) ?? .current
        fmt.dateFormat = zone == nil ? "d MMM, HH:mm" : "HH:mm"
        return fmt.string(from: self)
    }
}

struct Health: Decodable {
    let mode: String
    let freeText, maps: Bool
}

struct Point: Codable, Equatable, Hashable {
    let lat, lon: Double
    var label: String { String(format: "%.5f, %.5f", lat, lon) }
}

struct City: Codable, Identifiable {
    let name, slug, district, country, zone: String
    let lat, lon: Double
    let online: Int
    let hourlyUsd, gramUsd: Double?
    let period, source: String?
    var id: String { slug }
    var point: Point { Point(lat: lat, lon: lon) }
    var label: String { slug.hasPrefix("gn-") ? name + ", " + country : district + ", " + name }
}

struct Place: Decodable, Identifiable {
    var id: String { name + point.label }
    let name: String
    let lat, lon: Double
    let slug: String?
    let area: City?
    var point: Point { Point(lat: lat, lon: lon) }
}

struct Target {
    var city: City
    var point: Point
    var title: String

    init(city: City, point: Point? = nil, title: String? = nil) {
        self.city = city
        self.point = point ?? city.point
        self.title = title ?? city.label
    }
}

struct Person: Decodable, Identifiable {
    let id, alias, lang, device, movement: String
    let lat, lon, rating: Double
    let reviews, quality, eta, maxMinutes: Int
    let demo: Bool
    let hourly: Int64
    var point: Point { Point(lat: lat, lon: lon) }
}

struct Work: Codable {
    var city, timezone, device, movement: String
    var lat, lon: Double
    var hourly: Int64
    var maxMinutes, fromHour, toHour, eta: Int
    var online: Bool
    var quality: Int?
    var visible: Bool?
    var area: City?

    init(city: City) {
        self.city = city.slug
        timezone = city.zone
        lat = city.lat
        lon = city.lon
        hourly = 12 * gram
        device = "phone"
        movement = "walk"
        maxMinutes = 120
        eta = 1
        fromHour = 0
        toHour = 24
        online = false
    }
}

struct Rating: Decodable {
    let rating: Double
    let asProvider: Bool
    let faults, reviews: Int
}

struct Account: Decodable {
    let id, alias, email, lang: String
    let balance, held, earned: Int64
    let sandbox, admin: Bool
    let network: String?
    let provider: Work?
    let ratings: [Rating]?
    func score(_ host: Bool) -> String {
        guard let rating = ratings?.first(where: { $0.asProvider == host }), rating.reviews > 0 || rating.faults > 0
        else { return "Новый профиль" }
        return String(format: "★ %.2f", rating.rating)
    }
}

struct Message: Decodable, Identifiable {
    let actor: String?
    let code, body, category, createdAt: String
    let seq: Int64
    var validUntil: String?
    var id: Int64 { seq }
    var chat: Bool { ["command", "reply", "issue"].contains(category) }
    func valid(_ now: Date) -> Bool { validUntil.map { $0.time > now } ?? true }
}

struct Delivery: Decodable {
    let id, status: String
    let supersedes: Bool
    let controlVersion: Int64
    let event: Message

    func merged(with history: [Message]) -> [Message] {
        guard event.seq > (history.last?.seq ?? 0) else { return history }
        var retained = Array(history.suffix(99))
        if supersedes {
            let created = event.createdAt.time
            for index in retained.indices {
                if retained[index].category == "command", let deadline = retained[index].validUntil,
                    deadline.time > created
                {
                    retained[index].validUntil = event.createdAt
                }
            }
        }
        retained.append(event)
        return retained
    }
}

struct ProgressInfo: Decodable {
    let lat, lon, accuracy, meters, at: Double
    let status: String
    var point: Point { Point(lat: lat, lon: lon) }
    func label(_ now: Date) -> String {
        let value = now.timeIntervalSince1970 - at > 45 ? "stale" : status
        return (progressLabels[value] ?? value) + " · \(Int(meters)) м"
    }
}

struct CaseInfo: Decodable {
    let id: String
    let resolution: String?
}

struct Order: Decodable, Identifiable {
    let id, customer, customerName, city, label, task, status, kind, myRole: String
    let provider, providerName, readyAt, timerStart: String?
    let pausedBy, startedAt: String?
    var controlVersion: Int64
    let extensionMinutes: [Int]?
    let eta: Int?
    let demoScene: Int
    let delegated: Bool
    let deadline, scheduledAt, serverTime, createdAt: String
    let amount, fee, finalCost: Int64
    let reserved: Int64?
    let reasonText: String?
    let locationVersion: Int?
    let rate: Int64?
    let duration, elapsed: Int
    let demo, myReview: Bool
    let myCase: CaseInfo?
    let lat, lon: Double
    let progress: ProgressInfo?
    var events: [Message]?
    var point: Point { Point(lat: lat, lon: lon) }
    var other: String { viewer ? (providerName ?? "Поиск исполнителя") : customerName }
    var viewer: Bool { myRole == "customer" }
    var active: Bool { ["accepted", "paused", "live"].contains(status) }
    var started: Bool { status == "live" || status == "paused" }
    var live: Bool { status == "live" }
    var video: Bool { kind == "video" }
    var ended: Bool { !active && !["pending", "open"].contains(status) }
    var invitation: Bool { !viewer && status == "pending" }
    var customerPause: Bool { !video && status == "paused" && pausedBy == customer }
    var title: String { invitation ? "Время на ответ" : states[status] ?? status }

    func commandContext(at time: Date) -> [String: Any] {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return ["control_version": controlVersion, "issued_at": formatter.string(from: time)]
    }

    func used(_ now: Date) -> Int {
        let extra = timerStart.map { max(0, Int(now.timeIntervalSince($0.time))) } ?? 0
        return min(duration, elapsed + extra)
    }
    func extra(_ minutes: Int) -> Int64 { price(rate ?? 0, seconds: duration + minutes * 60) - amount }
}

struct History: Decodable { let orders, offers: [Order] }

struct Catalog: Decodable {
    let directions, questions, answers: [String]
    let phrases: [String: [String: String]]
    func label(_ code: String, _ lang: String) -> String { phrases[code]?[lang] ?? phrases[code]?["en"] ?? code }
}

struct Ledger: Decodable, Identifiable {
    let id: Int64
    let delta, heldDelta: Int64
    let entry, createdAt: String
    let orderId: String?
}

struct Wallet: Decodable { let ledger: [Ledger] }

struct Grant: Decodable, Identifiable {
    let id, name, expiresAt: String
    let budget, used: Int64
    let scopes: [String]
}

struct Access: Decodable {
    let url: String
    let agents: [Grant]
}

struct CameraGrade: Decodable { let quality: Int }

struct VideoAccess: Decodable { let url, token: String }

struct Credential: Decodable { let token: String }

struct ResponseOK: Decodable {}
