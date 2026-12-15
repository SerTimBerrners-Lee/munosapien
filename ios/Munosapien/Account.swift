import SwiftUI

struct ProfileView: View {
    @EnvironmentObject var model: Store
    let me: Account
    @State private var edit = false
    @State private var language = "ru"
    @State private var name = ""

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 22) {
                HStack {
                    Heading("Профиль", large: true)
                    Spacer()
                    RoundButton(icon: "gearshape.fill", label: "Настройки") {
                        name = me.alias
                        language = me.lang
                        edit = true
                    }
                }
                HStack(spacing: 18) {
                    Image(systemName: "person").font(.system(size: 36)).frame(width: 82, height: 82).background(
                        Color.soft, in: Circle())
                    VStack(alignment: .leading, spacing: 5) {
                        Heading(me.alias)
                        Text(me.score(model.role)).fontWeight(.medium)
                    }
                }
                Segments(items: [false, true], selected: $model.role) { $0 ? "Исполнитель" : "Заказчик" }
                if model.role, let first = model.cities.first {
                    let job = me.provider ?? Work(city: first)
                    let city = job.area ?? model.cities.first { $0.slug == job.city }
                    let settings = { model.go(.work) }
                    VStack(spacing: 0) {
                        Setting("Место", city?.name ?? job.city, icon: "mappin", action: settings)
                        Setting("Оборудование", cameras[job.device] ?? "", icon: "eyeglasses", action: settings)
                        Setting("Передвижение", movements[job.movement] ?? "", icon: "figure.walk", action: settings)
                        Setting("Подключение", "За \(job.eta) мин", icon: "wifi", action: settings)
                        Setting(
                            "Рабочее время", String(format: "%02d:00 – %02d:00", job.fromHour, job.toHour),
                            icon: "clock", action: settings)
                        Setting(
                            "Длительность", "До " + minutesText(job.maxMinutes), icon: "hourglass", action: settings)
                        Setting("Ставка", job.hourly.money() + "/ч", icon: "circle.grid.2x2", action: settings)
                        Setting("Комиссия", "10%")
                        Setting("Вы получите", (job.hourly - job.hourly / 10).money() + "/ч")
                        Setting(
                            "Проверка камеры", (job.quality ?? 0) > 0 ? "+\(job.quality ?? 0)%" : "", icon: "camera"
                        ) {
                            if me.provider == nil {
                                model.save(job, destination: .diagnostic)
                            } else {
                                model.go(.diagnostic)
                            }
                        }
                    }
                    if job.online {
                        Text(job.visible == true ? "Вы на линии" : "Вне выдачи · проверьте расписание").small()
                    }
                    Button(job.online ? "Выйти с линии" : "Выйти на линию") {
                        if job.online {
                            model.offline()
                        } else {
                            var updated = job
                            updated.online = true
                            model.save(updated)
                        }
                    }.buttonStyle(PrimaryStyle()).disabled(model.busy)
                } else {
                    VStack(spacing: 0) {
                        Setting("Кошелёк", me.balance.money(), icon: "wallet.pass") { model.go(.wallet) }
                        Setting("Язык команд", supportedLanguages[me.lang] ?? "", icon: "globe") {
                            name = me.alias
                            language = me.lang
                            edit = true
                        }
                        Setting("Доступ ИИ-агентов", icon: "key") { model.go(.agents) }
                        Setting("Выйти", icon: "rectangle.portrait.and.arrow.right") { model.signOut() }
                    }
                }
            }.padding(18)
        }
        .sheet(isPresented: $edit) {
            VStack(spacing: 16) {
                TextField("Псевдоним", text: $name).field()
                Select(label: "Язык команд", value: $language, choices: supportedLanguages)
                Button("Сохранить") { model.preferences(alias: name, lang: language) { edit = false } }
                    .buttonStyle(PrimaryStyle()).disabled(model.busy || name.count < 2)
            }.sheetHeader("Настройки").presentationDetents([.medium, .large])
        }
    }
}

struct WorkView: View {
    @EnvironmentObject var model: Store
    @StateObject private var location = Position()
    @State var work: Work
    @State private var amount = ""
    @State private var query = ""
    private var city: City? { work.area ?? model.cities.first { $0.slug == work.city } }
    private var options: [String: String] {
        var all = Dictionary(uniqueKeysWithValues: model.cities.map { ($0.slug, $0.name) })
        if let city { all[city.slug] = city.name }
        return all
    }

    private func pick(_ point: Point, _ slug: String? = nil) {
        model.perform {
            let area = try await model.region(point, slug)
            work.city = area.slug
            work.area = area
            work.lat = point.lat
            work.lon = point.lon
            work.timezone = area.zone
            query = ""
        }
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 15) {
                BackTitle("Параметры работы")
                Select(
                    label: "Город",
                    value: Binding(
                        get: { work.city },
                        set: { slug in
                            guard let place = model.cities.first(where: { $0.slug == slug }) else { return }
                            work.city = slug
                            work.area = place
                            work.timezone = place.zone
                            work.lat = place.lat
                            work.lon = place.lon
                        }), choices: options)
                TextField("Найти другой город", text: $query).field()
                    .onChange(of: query) { _, value in model.lookup(value) }
                if query.count >= 2 {
                    ForEach(model.search) { place in
                        Setting(place.name, icon: "mappin") { pick(place.point, place.area?.slug) }
                    }
                }
                Button("Моё местоположение") {
                    location.enable(once: true) { position in
                        let p = Point(lat: position.coordinate.latitude, lon: position.coordinate.longitude)
                        pick(p)
                    }
                }
                if !location.problem.isEmpty { Text(location.problem).small() }
                Text(Point(lat: work.lat, lon: work.lon).label + " · " + work.timezone).small()
                Select(label: "Оборудование", value: $work.device, choices: cameras)
                Select(label: "Передвижение", value: $work.movement, choices: movements)
                LabeledContent("Подключение") {
                    Picker("Подключение", selection: $work.eta) {
                        ForEach(1...10, id: \.self) { value in Text("\(value) мин").tag(value) }
                    }.labelsHidden()
                }
                Segments(items: durations, selected: $work.maxMinutes, title: minutesText)
                HStack {
                    Text("Рабочее время")
                    Spacer()
                    Picker("Начало", selection: $work.fromHour) {
                        ForEach(0...23, id: \.self) { value in Text(String(format: "%02d:00", value)).tag(value) }
                    }.labelsHidden()
                    Picker("Окончание", selection: $work.toHour) {
                        ForEach(1...24, id: \.self) { value in Text(String(format: "%02d:00", value)).tag(value) }
                    }.labelsHidden()
                }
                Text("Ставка, GRAM/ч").small()
                TextField("Ставка", text: $amount).keyboardType(.decimalPad).field()
                if let city, let base = city.hourlyUsd {
                    let quality = work.device == model.me?.provider?.device ? (work.quality ?? 0) : 0
                    let usd = base * (1 + Double(quality) / 100)
                    if let fx = city.gramUsd, fx > 0 {
                        let target = String(format: "%.2f", usd / fx)
                        Button("Рекомендовано " + target + " GRAM/ч") { amount = target }
                    }
                    Text(
                        "ILOSTAT · \(city.country) · \(city.period ?? "") · " + String(format: "%.2f USD/ч", usd)
                            + (quality > 0 ? " (+\(quality)%)" : "")
                    ).small()
                }
                Setting("После комиссии 10%", (amount.nanos - amount.nanos / 10).money() + "/ч")
                Button("Сохранить") {
                    work.hourly = amount.nanos
                    model.save(work)
                }.buttonStyle(PrimaryStyle())
                    .disabled(
                        model.busy || work.fromHour == work.toHour || amount.nanos < gram / 100
                            || amount.nanos > 1000 * gram)
            }.padding(18)
        }.onAppear { amount = work.hourly.grams() }.onDisappear { location.stop() }
    }
}

struct Preview: View {
    @ObservedObject var camera: Camera
    var body: some View {
        ZStack {
            Color.black
            if let image = camera.image {
                Image(uiImage: image).resizable().scaledToFit()
            } else if camera.error.isEmpty {
                ProgressView().tint(.white)
            } else {
                Text(camera.error).foregroundStyle(.white).padding()
            }
        }
    }
}

struct DiagnosticView: View {
    @EnvironmentObject var model: Store
    @StateObject private var camera = Camera()
    @State private var id = "rear"
    @State private var url = ""
    @State private var testing = false
    @State private var measurement: Measurement?
    @State private var grade = 0
    @State private var seconds = 0
    @State private var choices = [String: String]()

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                BackTitle("Проверка камеры")
                if testing {
                    Preview(camera: camera).frame(height: 260).clipShape(RoundedRectangle(cornerRadius: 16))
                } else {
                    Select(label: "Источник", value: $id, choices: choices)
                    if id == "hls" {
                        SecureField("Адрес потока HTTPS", text: $url).textInputAutocapitalization(.never).field()
                    }
                }
                if let m = measurement {
                    VStack(spacing: 0) {
                        Setting("Изображение", "\(m.width) × \(m.height)")
                        Setting("Частота", String(format: "%.1f кадр/с", Double(m.frames) / m.seconds))
                        Setting("Обработка", String(format: "%.0f мс", m.latency))
                        Setting("Надбавка к ставке", "+\(grade)%")
                    }
                }
                Button(testing ? "Остановить · \(seconds)" : "Начать проверку") {
                    model.error = ""
                    testing.toggle()
                }.buttonStyle(PrimaryStyle()).disabled(id == "hls" && !url.hasPrefix("https://"))
            }.padding(18)
        }.onAppear {
            id = model.cameraID
            url = model.stream
            choices = Camera.devices()
        }
        .task(id: testing) {
            guard testing else { return }
            defer {
                camera.stop()
                testing = false
            }
            do {
                measurement = nil
                seconds = 5
                try await camera.start(device: id, url: url)
                for n in (1...5).reversed() {
                    seconds = n
                    try await Task.sleep(for: .seconds(1))
                }
                let result = try await camera.measure()
                let check: CameraGrade = try await model.api.post("/provider/check", result.fields)
                try model.saveCamera(id, id == "hls" ? url : "")
                measurement = result
                grade = check.quality
                try await model.profile()
            } catch { model.handle(error) }
        }
        .onChange(of: model.active) { _, active in
            if !active {
                testing = false
                camera.stop()
            }
        }
        .onDisappear { camera.stop() }
    }
}

struct WalletView: View {
    @EnvironmentObject var model: Store
    let me: Account
    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 17) {
                Heading("Кошелёк", large: true)
                VStack(alignment: .leading, spacing: 10) {
                    Text(me.sandbox ? "Тестовый баланс" : me.network == "mainnet" ? "TON Mainnet" : "TON Testnet").font(
                        .subheadline)
                    Text(me.balance.money(9)).font(.title.bold()).tracking(-1).minimumScaleFactor(0.65)
                    LabeledContent("В резерве", value: me.held.money(9))
                    LabeledContent("Заработано", value: me.earned.money(9))
                }.foregroundStyle(.white).padding(22).background(.black, in: RoundedRectangle(cornerRadius: 20))
                if !me.sandbox, let url = URL(string: Endpoint.base.absoluteString + "/#wallet") {
                    Link("Пополнение и вывод в TON Connect", destination: url).buttonStyle(PrimaryStyle())
                }
                Heading("Операции")
                ForEach(model.wallet) { line in
                    Button {
                        if let id = line.orderId { model.enter(id) }
                    } label: {
                        HStack {
                            Image(systemName: line.delta >= 0 ? "arrow.down.left" : "arrow.up.right")
                            VStack(alignment: .leading, spacing: 4) {
                                Text(operations[line.entry] ?? line.entry).fontWeight(.semibold)
                                Text(line.createdAt.time.formattedTime()).small()
                            }
                            Spacer(minLength: 7)
                            Text(line.delta.money(9)).fontWeight(.medium)
                        }.foregroundStyle(.black)
                    }.disabled(line.orderId == nil)
                    Divider()
                }
            }.padding(18)
        }.refreshable { model.go(.wallet) }
    }
}

struct AgentsView: View {
    @EnvironmentObject var model: Store
    @State private var create = false
    @State private var name = ""
    @State private var limit = "0"
    @State private var hours = 24
    @State private var selected: Set<String> = ["read"]
    @State private var revoke: Grant?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 17) {
                BackTitle("ИИ-агенты")
                if let access = model.access {
                    Text("Адрес MCP").small()
                    Text(access.url).textSelection(.enabled).field()
                    ForEach(access.agents) { grant in
                        VStack(alignment: .leading, spacing: 8) {
                            Heading(grant.name)
                            Text(grant.used.money() + " из " + grant.budget.money())
                            Text("До " + grant.expiresAt.time.formattedTime()).small()
                            Text(grant.scopes.compactMap { scopes[$0] }.joined(separator: " · ")).small()
                            Button("Отозвать доступ") { revoke = grant }.fontWeight(.semibold)
                        }.field()
                    }
                }
                Button("Подключить агента") {
                    name = ""
                    limit = "0"
                    hours = 24
                    selected = ["read"]
                    create = true
                }.buttonStyle(PrimaryStyle())
            }.padding(18)
        }
        .sheet(isPresented: $create, onDismiss: { model.secret = "" }) {
            if model.secret.isEmpty {
                VStack(alignment: .leading, spacing: 14) {
                    TextField("Название", text: $name).field()
                    Text("Лимит, GRAM").small()
                    TextField("Лимит", text: $limit).keyboardType(.decimalPad).field()
                    LabeledContent("Срок") {
                        Picker("Срок", selection: $hours) {
                            Text("Час").tag(1)
                            Text("Сутки").tag(24)
                            Text("Неделя").tag(168)
                            Text("30 дней").tag(720)
                        }.labelsHidden()
                    }
                    ForEach(scopes.keys.sorted(), id: \.self) { scope in
                        Toggle(
                            scopes[scope] ?? scope,
                            isOn: Binding(
                                get: { selected.contains(scope) },
                                set: { on in if on { selected.insert(scope) } else { selected.remove(scope) } }
                            )
                        ).disabled(scope == "read")
                    }
                    Button("Создать ключ") { model.issue(name, budget: limit.nanos, hours: hours, rights: selected) }
                        .buttonStyle(PrimaryStyle()).disabled(model.busy || name.isEmpty)
                }.sheetHeader("Новый агент")
            } else {
                VStack(alignment: .leading, spacing: 17) {
                    Text("Скопируйте ключ до закрытия окна").small()
                    Text(model.secret).textSelection(.enabled).font(.body.monospaced()).field()
                    Button("Готово") { create = false }.buttonStyle(PrimaryStyle())
                }.sheetHeader("Ключ доступа")
            }
        }
        .sheet(item: $revoke) { grant in
            VStack(alignment: .leading, spacing: 14) {
                Text(grant.name)
                Button("Отозвать") {
                    model.revoke(grant.id)
                    revoke = nil
                }.buttonStyle(PrimaryStyle(danger: true))
            }.sheetHeader("Отозвать доступ?").presentationDetents([.medium])
        }
    }
}
