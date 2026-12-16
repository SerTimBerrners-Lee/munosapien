import Combine
import Foundation

enum Screen: Hashable {
    case home, people, checkout, orders, room, wallet, profile, work, diagnostic, agents
}

@MainActor
final class Store: ObservableObject {
    let api = Client()
    @Published var page: Screen = .home
    @Published var me: Account?
    @Published var health: Health?
    @Published var cities: [City] = []
    @Published var search: [Place] = []
    @Published var catalog: Catalog?
    @Published var showingLogin = false
    @Published var role = false
    @Published var target: Target?
    @Published var people: [Person] = []
    @Published var selected: Person?
    @Published var minutes = 30
    @Published var radius = 3000
    @Published var current: Order?
    @Published var history = History(orders: [], offers: [])
    @Published var wallet: [Ledger] = []
    @Published var access: Access?
    @Published var secret = ""
    @Published var error = ""
    @Published var busy = false
    @Published var active = false
    @Published var cameraID = UserDefaults.standard.string(forKey: "cameraID") ?? "rear"
    @Published var stream = Vault.read("stream") ?? ""
    @Published var offset: TimeInterval = 0
    private var socket: URLSessionWebSocketTask?
    private var updates: Task<Void, Never>?
    private var heartbeat: Task<Void, Never>?
    private var pending: (() -> Void)?
    private var version = 0
    private var query: Task<Void, Never>?
    private var nearby: Task<Void, Never>?

    var ongoing: Order? {
        history.orders.first { !$0.viewer && $0.status == "pending" } ?? history.orders.first { !$0.ended }
    }

    func handle(_ problem: Error) {
        if problem is CancellationError || (problem as? URLError)?.code == .cancelled { return }
        if let failure = problem as? ClientError {
            if failure.code == 401 && me != nil {
                clear()
                showingLogin = true
            }
            error = failure.message
        } else if problem is DecodingError {
            error = "Не удалось прочитать ответ сервиса"
        } else {
            error = "Соединение прервано. Повторите попытку"
        }
    }

    func perform(_ job: @escaping @MainActor () async throws -> Void) {
        guard !busy else { return }
        busy = true
        error = ""
        Task {
            defer { busy = false }
            do { try await job() } catch { handle(error) }
        }
    }

    func bootstrap() async {
        do {
            health = try await api.get("/health")
            cities = try await api.get("/cities")
            catalog = try await api.get("/catalog")
            if api.token != nil {
                try await profile()
                role = me?.provider?.online ?? false
                try await orders()
                watch()
            }
        } catch let failure as ClientError where failure.code == 401 {
            clear()
        } catch { handle(error) }
    }

    func foreground(_ value: Bool) {
        active = value
        heartbeat?.cancel()
        if !active {
            updates?.cancel()
            updates = nil
            socket?.cancel(with: .goingAway, reason: nil)
            socket = nil
            return
        }
        watch()
        heartbeat = Task {
            var tick = 0
            while !Task.isCancelled {
                do {
                    if me != nil {
                        if page == .room { try await detail() }
                        if tick % 4 == 0 {
                            if me?.provider?.online == true { try await api.send("/provider/heartbeat") }
                            try await profile()
                            try await orders()
                        }
                    }
                    if tick % 5 == 0 && page == .people { find() }
                    if tick > 0 && tick % 6 == 0 && page == .home { cities = try await api.get("/cities") }
                } catch { handle(error) }
                tick += 1
                try? await Task.sleep(for: .seconds(5))
            }
        }
    }

    private func watch() {
        guard me != nil, active, updates == nil else { return }
        let generation = version
        updates = Task {
            while !Task.isCancelled && generation == version {
                do {
                    let channel = try api.socket()
                    socket = channel
                    while !Task.isCancelled && version == generation {
                        let message = try await channel.receive()
                        guard case .string(let text) = message,
                            let data = text.data(using: .utf8),
                            let event = try JSONSerialization.jsonObject(with: data) as? [String: Any],
                            let type = event["type"] as? String
                        else { continue }
                        switch type {
                        case "message":
                            let decoder = JSONDecoder()
                            decoder.keyDecodingStrategy = .convertFromSnakeCase
                            if page == .room, var order = current,
                                let update = try? decoder.decode(Delivery.self, from: data),
                                update.id == order.id, update.status == order.status
                            {
                                guard update.controlVersion >= order.controlVersion else { continue }
                                order.controlVersion = update.controlVersion
                                order.events = update.merged(with: order.events ?? [])
                                current = order
                            } else {
                                if page == .room { try await detail() }
                                try await orders()
                            }
                        case "availability":
                            if page == .people { find() }
                            if page == .home { cities = try await api.get("/cities") }
                        case "wallet":
                            try await profile()
                            if page == .wallet { try await loadWallet() }
                        default:
                            if page == .room { try await detail() }
                            try await orders()
                        }
                    }
                } catch {
                    if !Task.isCancelled && version == generation {
                        socket?.cancel(with: .goingAway, reason: nil)
                        try? await Task.sleep(for: .seconds(3))
                    }
                }
            }
        }
    }

    func requireAccount(_ continuation: @escaping () -> Void) {
        if me != nil {
            continuation()
            return
        }
        pending = continuation
        showingLogin = true
    }

    func cancelLogin() {
        showingLogin = false
        pending = nil
        error = ""
    }

    func authenticate(email: String, password: String, name: String = "", create: Bool = false) {
        perform { [self] in
            let credential: Credential = try await api.post(
                create ? "/auth/register" : "/auth/login",
                ["email": email, "password": password, "alias": name, "lang": "ru"])
            try api.signIn(credential.token)
            version += 1
            try await profile()
            try await orders()
            role = me?.provider?.online ?? false
            watch()
            showingLogin = false
            pending?()
            pending = nil
        }
    }

    func signOut() {
        perform { [self] in
            defer { clear() }
            try await api.send("/auth/logout")
        }
    }

    private func clear() {
        version += 1
        updates?.cancel()
        updates = nil
        socket?.cancel(with: .normalClosure, reason: nil)
        socket = nil
        try? api.signIn(nil)
        try? saveCamera("rear", "")
        me = nil
        access = nil
        current = nil
        secret = ""
        role = false
        selected = nil
        search = []
        wallet = []
        history = History(orders: [], offers: [])
        page = .home
    }

    func profile() async throws {
        let generation = version
        let result: Account = try await api.get("/me")
        if version == generation { me = result }
    }

    private func orders() async throws {
        let generation = version
        let result: History = try await api.get("/orders")
        if version == generation { history = result }
    }

    private func loadWallet() async throws {
        let generation = version
        let result: Wallet = try await api.get("/wallet")
        if generation == version { wallet = result.ledger }
    }

    func go(_ next: Screen) {
        if next != .home && next != .people && me == nil {
            requireAccount { [weak self] in self?.go(next) }
            return
        }
        error = ""
        if next != .room { current = nil }
        if next != .agents { secret = "" }
        page = next
        Task {
            do {
                switch next {
                case .home: cities = try await api.get("/cities")
                case .people: find()
                case .orders: try await orders()
                case .wallet:
                    try await profile()
                    try await loadWallet()
                case .profile: try await profile()
                case .agents: access = try await api.get("/access")
                default: break
                }
            } catch { handle(error) }
        }
    }

    func back() {
        switch page {
        case .work, .diagnostic, .agents: go(.profile)
        case .checkout: go(.people)
        case .room: go(.orders)
        default: go(.home)
        }
    }

    func region(_ point: Point, _ slug: String? = nil) async throws -> City {
        let city = slug.map { "&city=" + $0 } ?? ""
        return try await api.get("/area?lat=\(point.lat)&lon=\(point.lon)" + city)
    }

    func lookup(_ text: String) {
        query?.cancel()
        search = []
        guard text.count >= 2 else { return }
        query = Task {
            do {
                try await Task.sleep(for: .milliseconds(350))
                let safe = text.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? ""
                let places: [Place] = try await api.get("/places?q=" + safe)
                if !Task.isCancelled { search = places.filter { $0.slug == nil } }
            } catch { handle(error) }
        }
    }

    func choose(_ city: City, _ point: Point? = nil, _ label: String? = nil) {
        target = Target(city: city, point: point, title: label)
        selected = nil
        people = []
        go(.people)
    }

    func pin(_ point: Point, title: String? = nil, area: City? = nil) {
        if let area {
            choose(area, point, title)
            return
        }
        perform { [self] in
            let city = try await region(point)
            choose(city, point, title ?? point.label)
        }
    }

    func find() {
        guard let point = target?.point else { return }
        nearby?.cancel()
        nearby = Task {
            do {
                let found: [Person] = try await api.get(
                    "/providers?lat=\(point.lat)&lon=\(point.lon)&minutes=\(minutes)&radius=\(radius)")
                if Task.isCancelled || page != .people { return }
                people = found.filter { $0.id != me?.id }
                selected = people.first { $0.id == selected?.id } ?? people.first
            } catch { handle(error) }
        }
    }

    func checkout(_ person: Person?) {
        requireAccount { [self] in
            selected = person
            go(.checkout)
        }
    }

    func reserve(_ requestKey: String, task: String, amount: Int64, video: Bool, start: Date?) {
        guard let target else { return }
        perform { [self] in
            var fields: [String: Any] = [
                "request_key": requestKey, "city": target.city.slug, "label": target.title,
                "lat": target.point.lat, "lon": target.point.lon, "task": task, "minutes": minutes,
                "budget": amount, "kind": video ? "video" : "errand",
            ]
            if let selected {
                fields["provider"] = selected.id
                fields["eta"] = selected.eta
            }
            if let start { fields["scheduled_at"] = ISO8601DateFormatter().string(from: start) }
            let order: Order = try await api.post("/orders", fields)
            set(order)
            go(.room)
            try await profile()
            try await orders()
        }
    }

    private func set(_ order: Order) {
        if let existing = current, existing.id == order.id {
            if existing.controlVersion > order.controlVersion || existing.serverTime.time > order.serverTime.time { return }
            if existing.status == order.status, (existing.events?.last?.seq ?? 0) > (order.events?.last?.seq ?? 0) {
                return
            }
        }
        offset = order.serverTime.time.timeIntervalSinceNow
        current = order
    }

    func enter(_ id: String) {
        perform { [self] in
            let order: Order = try await api.get("/orders/" + id)
            set(order)
            go(.room)
        }
    }

    func detail() async throws {
        guard let existing = current else { return }
        let order: Order = try await api.get("/orders/" + existing.id)
        if current?.id == existing.id && page == .room {
            set(order)
            if order.status != existing.status { try await profile() }
        }
    }

    func act(_ name: String, _ extra: [String: Any] = [:], id: String? = nil, after: @escaping () -> Void = {}) {
        guard let orderID = id ?? current?.id else { return }
        var fields = extra
        if name == "command", let current {
            fields.merge(current.commandContext(at: Date().addingTimeInterval(offset))) { original, _ in original }
        }
        if fields["request_key"] == nil { fields["request_key"] = UUID().uuidString }
        fields["action"] = name
        let data = fields
        let send: @MainActor () async throws -> Void = { [self] in
            let order: Order
            do {
                order = try await api.post("/orders/\(orderID)/actions", data)
            } catch {
                if name == "extend" {
                    try? await detail()
                    if let expected = data["expected_duration"] as? Int, let current,
                        current.id == orderID, current.duration > expected
                    {
                        after()
                        try await profile()
                        return
                    }
                }
                throw error
            }
            if current?.id == orderID || page == .orders {
                set(order)
                if page != .room { go(.room) }
            }
            after()
            if !["command", "reply", "issue"].contains(name) {
                try await profile()
                try await orders()
            }
        }
        if name == "emergency" || (name == "command" && (extra["code"] as? String) == "STOP") {
            Task { do { try await send() } catch { handle(error) } }
        } else {
            perform(send)
        }
    }

    func submit(_ path: String, _ fields: [String: Any] = [:], after: @escaping () -> Void = {}) {
        guard let id = current?.id else { return }
        perform { [self] in
            try await api.send("/orders/\(id)/" + path, fields)
            after()
            try await detail()
            try await profile()
        }
    }

    func preferences(alias: String, lang: String, after: @escaping () -> Void) {
        perform { [self] in
            try await api.send("/me", ["alias": alias, "lang": lang], method: "PATCH")
            try await profile()
            after()
        }
    }

    func save(_ work: Work, destination: Screen = .profile) {
        perform { [self] in
            try await api.save(work)
            try await profile()
            go(destination)
        }
    }

    func offline() {
        perform { [self] in
            try await api.send("/provider/offline")
            try await profile()
            try await orders()
        }
    }

    func saveCamera(_ id: String, _ url: String) throws {
        try Vault.save("stream", url)
        UserDefaults.standard.set(id, forKey: "cameraID")
        cameraID = id
        stream = url
    }

    func issue(_ name: String, budget: Int64, hours: Int, rights: Set<String>) {
        perform { [self] in
            let result: Credential = try await api.post(
                "/access", ["name": name, "budget": budget, "hours": hours, "scopes": Array(rights)])
            secret = result.token
            access = try await api.get("/access")
        }
    }

    func revoke(_ id: String) {
        perform { [self] in
            try await api.send("/access/\(id)/revoke")
            access = try await api.get("/access")
        }
    }
}
