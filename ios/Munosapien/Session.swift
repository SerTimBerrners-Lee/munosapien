import CoreLocation
import LiveKit
import SwiftUI

private enum Dialog: String, Identifiable {
    case finish, cancel, report, extend, target, request, photo
    var id: String { rawValue }
}

struct CommandsView: View {
    @EnvironmentObject var model: Store
    let order: Order
    let now: Date
    let me: Account
    let catalog: Catalog
    @StateObject private var voice = Voice()
    @State private var draft = ""
    @State private var issue = false
    @State private var enabled = true
    @State private var spoken: Int64 = -1
    private let directions = ["TURN_LEFT", "MOVE_FORWARD", "TURN_RIGHT", "MOVE_BACK", "STOP"]
    private let icons = ["arrow.left", "arrow.up", "arrow.right", "arrow.down", "hand.raised.fill"]
    private let reasons = ["BLOCKED", "UNSAFE", "UNAVAILABLE", "NO_FILM"]
    private var action: String { order.viewer ? "command" : issue ? "issue" : "reply" }
    private var messages: [Message] {
        order.events?.filter { $0.chat && ($0.actor == me.id || $0.valid(now)) } ?? []
    }
    private var incoming: Message? {
        guard let last = order.events?.last(where: { $0.chat && $0.actor != me.id }),
            last.valid(now)
        else { return nil }
        return last
    }
    private var choices: [String] {
        if order.viewer {
            return catalog.questions + (order.live ? catalog.directions.filter { !directions.contains($0) } : [])
        }
        return catalog.answers.filter { reasons.contains($0) == issue }
    }
    private func send(_ text: String, context: [String: Any] = [:]) {
        guard !text.isEmpty else { return }
        draft = text
        var payload = context
        payload["text"] = text
        model.act(action, payload) {
            draft = ""
            issue = false
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 11) {
            if order.viewer && order.live {
                HStack {
                    ForEach(directions.indices, id: \.self) { index in
                        let code = directions[index]
                        RoundButton(icon: icons[index], label: catalog.label(code, me.lang), dark: code == "STOP") {
                            if code == "STOP" { voice.stop() }
                            model.act("command", ["code": code])
                        }.disabled(code != "STOP" && model.busy)
                        if index < directions.count - 1 { Spacer(minLength: 4) }
                    }
                }
            }
            ForEach(Array(messages.suffix(3))) { message in
                let mine = message.actor == me.id
                HStack {
                    if mine { Spacer(minLength: 14) }
                    Text(message.body).font(.subheadline)
                        .padding(11).foregroundStyle(mine ? Color.white : Color.black)
                        .background(
                            message.category == "issue" && !mine
                                ? Color.orange.opacity(0.18) : mine ? Color.black : Color.soft,
                            in: RoundedRectangle(cornerRadius: 13))
                    if !mine { Spacer(minLength: 14) }
                }
            }
            ScrollView(.horizontal, showsIndicators: false) {
                HStack {
                    ForEach(choices, id: \.self) { code in
                        Button(catalog.label(code, me.lang)) { model.act(action, ["code": code]) { issue = false } }
                            .font(.subheadline).padding(10).background(Color.soft, in: Capsule()).disabled(model.busy)
                    }
                }
            }
            if !order.viewer {
                Button(issue ? "Вернуться к ответам" : "Не могу выполнить") { issue.toggle() }
                    .buttonStyle(PrimaryStyle(secondary: true))
            }
            HStack(spacing: 6) {
                RoundButton(icon: voice.hearing ? "waveform" : "mic.fill", label: "Голосовой ввод", dark: voice.hearing)
                {
                    let context = order.viewer ? order.commandContext(at: Date().addingTimeInterval(model.offset)) : [:]
                    voice.listen(me.lang) { send($0, context: context) }
                }
                TextField(issue ? "Причина отказа" : "Сообщение", text: $draft, axis: .vertical).lineLimit(1...4)
                    .field()
                RoundButton(icon: "arrow.up", label: "Отправить", dark: true) { send(draft) }
                    .disabled(draft.isEmpty || model.busy)
            }
            if !voice.error.isEmpty { Text(voice.error).small() }
            Button(enabled ? "Выключить озвучивание" : "Включить озвучивание") {
                enabled.toggle()
                if !enabled { voice.stop() }
            }.small()
        }
        .onChange(of: incoming?.id, initial: true) { _, _ in
            guard let message = incoming else {
                voice.silence()
                return
            }
            guard message.seq > spoken else { return }
            if enabled && now.timeIntervalSince(message.createdAt.time) < 6 {
                voice.speak(message.body, language: me.lang)
            }
            spoken = message.seq
        }
        .onChange(of: order.status) { _, _ in voice.stop() }
        .onDisappear { voice.stop() }
    }
}

struct SessionView: View {
    @EnvironmentObject var model: Store
    let order: Order
    @StateObject private var stream = Stream()
    @StateObject private var geo = Position()
    @State private var joined = false
    @State private var retry = 0
    @State private var selected: Dialog?
    @State private var target: Point?
    @State private var showMap = false
    @State private var now = Date.now
    @State private var minutes = 15
    @State private var extensionKey = UUID().uuidString
    @State private var originalDuration = 0
    @State private var reason = "Не могу подключиться"

    private var time: Date { now.addingTimeInterval(model.offset) }
    private var ready: Bool { time >= order.scheduledAt.time }
    private var feed: Bool { order.video && order.active }
    private var real: Bool { order.video && !order.demo }
    private var running: Bool {
        model.active && real && order.active && ready
            && (order.viewer ? order.status != "paused" || order.readyAt != nil : joined)
    }
    private var trackID: String { "\(running)-\(retry)" }
    private var tick: Bool { model.active && order.live && (!real || stream.connected) }
    private var used: Int { order.used(time) }
    private var amount: Int64 {
        if !order.viewer && !order.started { return order.amount - order.amount / 10 }
        if !order.started { return order.amount }
        let priceNow = price(order.rate ?? 0, seconds: used)
        return order.viewer ? priceNow : priceNow - priceNow / 10
    }
    private var requested: Bool { order.events?.contains { $0.code == "photo_request" && $0.valid(time) } == true }
    private var received: Bool {
        order.live && order.events?.contains { $0.code == "photo_ready" && $0.validUntil != nil && $0.valid(time) } == true
    }
    private var photoSlug: String {
        let n = order.demoScene
        return order.city == "tokyo" ? "tokyo" + ["", "-b", "-c"][n % 3] : order.city
    }

    var body: some View {
        Group {
            if order.ended {
                ReceiptView(order: order)
            } else {
                GeometryReader { rect in
                    VStack(spacing: -16) {
                        visual.frame(height: rect.size.height * (feed ? 0.53 : 0.41))
                        controls.background(Color.white, in: RoundedRectangle(cornerRadius: 22))
                    }
                }
                .task {
                    while !Task.isCancelled {
                        now = Date()
                        try? await Task.sleep(for: .milliseconds(500))
                    }
                }
                .task(id: trackID) {
                    if running { await stream.run(order, store: model) } else { stream.stop() }
                }
                .task(id: tick) {
                    guard tick else { return }
                    while !Task.isCancelled {
                        do {
                            try await model.api.send("/orders/\(order.id)/beat")
                            try await Task.sleep(for: .seconds(6))
                        } catch {
                            if !Task.isCancelled {
                                model.handle(error)
                                try? await Task.sleep(for: .seconds(3))
                            }
                        }
                    }
                }
                .onChange(of: order.duration) { _, _ in
                    if selected == .extend { selected = nil }
                }
                .onChange(of: order.status) { _, state in
                    if state == "paused" {
                        joined = false
                        geo.stop()
                    }
                    selected = nil
                }
                .onChange(of: model.active) { _, active in
                    if !active {
                        geo.stop()
                        stream.stop()
                        joined = false
                    }
                }
                .onDisappear {
                    stream.stop()
                    geo.stop()
                }
                .sheet(item: $selected) { dialog in sheet(dialog) }
            }
        }
    }

    private var visual: some View {
        ZStack {
            Color.black
            if feed {
                if order.demo {
                    Photo(slug: photoSlug)
                } else if order.viewer, let remote = stream.remote {
                    SwiftUIVideoView(remote, layoutMode: .fit, mirrorMode: .off, isRendering: $stream.rendering)
                } else if !order.viewer && joined {
                    Preview(camera: stream.camera)
                } else {
                    Text(order.status == "paused" ? "Эфир на паузе" : "Подключение").foregroundStyle(.white)
                }
            }
            if !feed || showMap {
                WorldMap(
                    point: order.point, live: order.progress?.point,
                    pin: { point in
                        if order.active && order.viewer && order.status != "paused" {
                            target = point
                            selected = .target
                        }
                    })
            }
            VStack {
                HStack(spacing: 8) {
                    RoundButton(icon: "xmark", label: "К заказам", white: true) { model.back() }
                    let timer = clock(
                        order.live ? order.duration - used : Int(order.deadline.time.timeIntervalSince(time)))
                    HStack(spacing: 6) {
                        if order.live { Circle().fill(.red).frame(width: 8, height: 8) }
                        Text(order.demo && feed ? "Демо · фото" : order.title)
                        Text(timer).monospacedDigit()
                    }.font(.subheadline.bold()).lineLimit(1).minimumScaleFactor(0.65)
                        .padding(11).foregroundStyle(.white).background(.black, in: Capsule())
                    Spacer(minLength: 0)
                    if feed {
                        RoundButton(icon: showMap ? "video" : "map", label: "Карта", white: true) { showMap.toggle() }
                    }
                }
                Spacer()
                if order.started {
                    HStack(spacing: 12) {
                        if order.live {
                            RoundButton(icon: "pause.fill", label: "Пауза", white: true) { model.act("pause") }
                        }
                        Button("Завершить") { selected = .finish }
                            .padding(13).font(.subheadline.bold()).foregroundStyle(.white)
                            .background(Color.danger, in: Capsule())
                        if order.viewer && order.live, let first = order.extensionMinutes?.first {
                            RoundButton(icon: "plus", label: "Продлить", white: true) {
                                originalDuration = order.duration
                                minutes = first
                                extensionKey = UUID().uuidString
                                selected = .extend
                            }
                        }
                        if !order.viewer {
                            RoundButton(
                                icon: "exclamationmark.triangle.fill", label: "Экстренная остановка", white: true
                            ) {
                                joined = false
                                stream.stop()
                                model.act("emergency")
                            }
                        }
                    }.padding(.bottom, 16)
                }
            }.padding(14)
        }.clipped()
    }

    private var controls: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                HStack {
                    Text(order.other).font(.title3.bold())
                    Spacer()
                    Text((!order.viewer && !order.started ? "До " : "") + amount.money()).fontWeight(.semibold)
                }
                Text(order.label + " · " + minutesText(order.duration / 60)).small()
                if !order.viewer && !order.started {
                    Text(order.video ? "Эфир с камерой" : "Поручение").font(.headline)
                    if order.invitation, let eta = order.eta {
                        Text("Подключение за \(eta) мин").small()
                    } else if order.readyAt == nil {
                        Text("Подключиться до " + order.deadline.time.formatted(date: .abbreviated, time: .shortened)).small()
                    }
                    Text("Доход после комиссии 10%").small()
                }
                if !order.live || !order.viewer { Text(order.task) }
                if order.delegated {
                    Button("Взять управление") { model.act("take_over") }
                        .buttonStyle(PrimaryStyle(secondary: true)).disabled(model.busy)
                }
                if !ready { Text("Начало " + order.scheduledAt.time.formattedTime()).small() }
                if let progress = order.progress { Text(progress.label(time)).small() }
                if !order.active {
                    if !order.viewer && order.status == "pending" {
                        Button("Принять заказ") { model.act("accept") }.buttonStyle(PrimaryStyle()).disabled(model.busy)
                    }
                    Button(order.viewer ? "Отменить заказ" : "Отказаться") { selected = .cancel }.buttonStyle(
                        PrimaryStyle(secondary: true))
                } else {
                    if !stream.error.isEmpty {
                        Text(stream.error).foregroundStyle(Color.danger)
                        Button("Переподключиться") {
                            retry += 1
                            joined = true
                        }.buttonStyle(PrimaryStyle(secondary: true))
                    }
                    if ready { startActions }
                    if requested && !order.viewer && order.live {
                        Button("Запрошен снимок") { selected = .request }.buttonStyle(PrimaryStyle(secondary: true))
                    }
                    if received && order.viewer {
                        Button("Открыть снимок") { selected = .photo }.buttonStyle(PrimaryStyle(secondary: true))
                    }
                    if let me = model.me, let catalog = model.catalog {
                        CommandsView(order: order, now: time, me: me, catalog: catalog)
                    }
                    if !order.viewer && order.status != "paused" {
                        Button(geo.enabled ? "Скрыть геопозицию" : "Поделиться позицией", action: location).font(
                            .subheadline)
                        if !geo.problem.isEmpty { Text(geo.problem).small() }
                    }
                    HStack {
                        if order.viewer && order.live && !order.demo {
                            Button(requested ? "Запрошено" : "Запросить снимок") { model.submit("snapshot") }.disabled(
                                requested)
                        }
                        if !order.started { Button("Отменить") { selected = .cancel } }
                        Spacer()
                        if !order.demo { Button("Жалоба") { selected = .report }.foregroundStyle(Color.danger) }
                    }.font(.subheadline.weight(.medium))
                }
            }.padding(17)
        }.scrollDismissesKeyboard(.interactively)
    }

    @ViewBuilder private var startActions: some View {
        if !order.viewer && real && !joined {
            Button("Подключить камеру") { joined = true }.buttonStyle(PrimaryStyle())
        }
        if !order.live {
            if !order.viewer && order.readyAt == nil && (!real || stream.connected) {
                Button(order.started && !order.customerPause ? "Продолжить" : "Я готов") { model.act("ready") }
                    .buttonStyle(PrimaryStyle()).disabled(model.busy)
            }
            if !order.viewer && order.readyAt != nil { Text("Ждём подтверждения заказчика").small() }
            if order.viewer && (order.customerPause || (feed && (order.readyAt != nil || order.demo))) {
                Button(order.started ? "Продолжить" : "Начать сеанс") { model.act("start") }
                    .buttonStyle(PrimaryStyle()).disabled(model.busy || (real && !stream.connected))
            }
        }
    }

    private func location() {
        if geo.enabled {
            geo.stop()
            model.act("unshare")
            return
        }
        geo.enable { p in
            Task {
                var fields: [String: Any] = [
                    "location_version": order.locationVersion ?? 0,
                    "lat": p.coordinate.latitude, "lon": p.coordinate.longitude, "accuracy": p.horizontalAccuracy,
                ]
                if p.speed >= 0 { fields["speed"] = p.speed }
                do { try await model.api.send("/orders/\(order.id)/progress", fields) } catch { model.handle(error) }
            }
        }
    }

    @ViewBuilder private func sheet(_ dialog: Dialog) -> some View {
        switch dialog {
        case .finish:
            VStack(alignment: .leading, spacing: 15) {
                Setting(clock(used), amount.money(9))
                Button("Завершить сеанс") { model.act("finish") { selected = nil } }
                    .buttonStyle(PrimaryStyle(danger: true)).disabled(model.busy)
            }.sheetHeader("Завершить сеанс?").presentationDetents([.medium])
        case .cancel:
            VStack(alignment: .leading, spacing: 15) {
                if order.viewer {
                    Setting("Возврат", order.amount.money())
                } else {
                    Picker("Причина", selection: $reason) {
                        ForEach(
                            ["Не могу подключиться", "Недоступное место", "Небезопасно", "Другая причина"], id: \.self
                        ) { value in Text(value).tag(value) }
                    }
                }
                Button(order.viewer ? "Отменить заказ" : "Отказаться") {
                    model.act(
                        !order.viewer && order.status == "pending" ? "decline" : "cancel",
                        ["text": order.viewer ? "" : reason]
                    ) { selected = nil }
                }.buttonStyle(PrimaryStyle(danger: true)).disabled(model.busy)
            }.sheetHeader(order.viewer ? "Отмена заказа" : "Отказ от заказа").presentationDetents([.medium])
        case .report: ReportView(order: order)
        case .target:
            if let target {
                VStack(alignment: .leading, spacing: 15) {
                    Text(target.label)
                    Button("Направить к точке") {
                        model.act("destination", ["lat": target.lat, "lon": target.lon]) { selected = nil }
                    }.buttonStyle(PrimaryStyle()).disabled(model.busy)
                }.sheetHeader("Изменить точку?").presentationDetents([.medium])
            }
        case .extend:
            let available = order.extensionMinutes ?? []
            VStack(alignment: .leading, spacing: 17) {
                if !available.isEmpty {
                    Segments(items: available, selected: $minutes, title: minutesText)
                        .disabled(model.busy)
                        .onChange(of: minutes) { _, _ in extensionKey = UUID().uuidString }
                }
                if available.contains(minutes) && order.duration == originalDuration {
                    Button("Продлить за " + order.extra(minutes).money()) {
                        model.act("extend", [
                            "minutes": minutes, "amount": order.extra(minutes),
                            "expected_duration": originalDuration, "request_key": extensionKey,
                        ]) { selected = nil }
                    }.buttonStyle(PrimaryStyle()).disabled(model.busy)
                } else {
                    Text("Выбранное время уже недоступно").small()
                }
            }.sheetHeader("Продлить сеанс").presentationDetents([.medium])
        case .photo:
            ReceivedPhoto(id: order.id).onChange(of: received) { _, ready in if !ready { selected = nil } }
        case .request:
            SharePhoto(id: order.id, live: order.video ? stream.camera : nil)
                .onChange(of: requested) { _, available in if !available { selected = nil } }
        }
    }
}

private struct ReceivedPhoto: View {
    @EnvironmentObject var model: Store
    let id: String
    @State private var image: UIImage?
    @State private var problem = ""
    var body: some View {
        Group {
            if let image {
                Image(uiImage: image).resizable().scaledToFit()
            } else if !problem.isEmpty {
                Text(problem)
            } else {
                ProgressView()
            }
        }.sheetHeader("Снимок")
            .task {
                do {
                    let data = try await model.api.picture(id)
                    image = UIImage(data: data)
                    if image == nil { problem = "Не удалось открыть снимок" }
                } catch { problem = "Снимок недоступен" }
            }
    }
}

private struct SharePhoto: View {
    @EnvironmentObject var model: Store
    @Environment(\.dismiss) var dismiss
    let id: String
    let live: Camera?
    @StateObject private var source = Camera()
    private var selected: Camera { live ?? source }
    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Preview(camera: selected).frame(height: 260).clipShape(RoundedRectangle(cornerRadius: 15))
            Text("Доступ на 3 минуты").small()
            Button("Отправить кадр") {
                model.perform {
                    let bytes = try selected.jpeg()
                    try await model.api.share(id, jpeg: bytes)
                    dismiss()
                }
            }.buttonStyle(PrimaryStyle()).disabled(model.busy || !model.active)
        }.sheetHeader("Поделиться снимком?")
            .task(id: model.active) {
                guard live == nil && model.active else {
                    source.stop()
                    return
                }
                do { try await source.start(device: model.cameraID, url: model.stream) } catch { model.handle(error) }
            }.onDisappear { source.stop() }
    }
}
