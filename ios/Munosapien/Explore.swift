import MapKit
import SwiftUI

extension Point {
    var coordinate: CLLocationCoordinate2D { CLLocationCoordinate2D(latitude: lat, longitude: lon) }
}

struct WorldMap: View {
    let point: Point
    var people: [Person] = []
    var selected: String?
    var live: Point?
    var select: ((Person) -> Void)?
    var pin: ((Point) -> Void)?
    @State private var camera: MapCameraPosition = .automatic

    var body: some View {
        MapReader { proxy in
            Map(position: $camera, interactionModes: [.pan, .zoom]) {
                Annotation("", coordinate: point.coordinate) {
                    Circle().fill(.black).frame(width: 22, height: 22)
                        .overlay(Circle().stroke(.white, lineWidth: 5)).shadow(radius: 4)
                }
                if let live {
                    MapPolyline(coordinates: [point.coordinate, live.coordinate])
                        .stroke(.black, style: StrokeStyle(lineWidth: 3, dash: [5, 5]))
                    Annotation("Исполнитель", coordinate: live.coordinate) {
                        Image(systemName: "person.fill").foregroundStyle(.white).padding(10).background(
                            Color.blue, in: Circle())
                    }
                }
                ForEach(people) { person in
                    Annotation("", coordinate: person.point.coordinate) {
                        Button {
                            select?(person)
                        } label: {
                            VStack(spacing: -3) {
                                Image(systemName: person.movement == "bike" ? "bicycle" : "figure.walk")
                                    .font(.system(size: 20, weight: .bold))
                                    .frame(width: 39, height: 39)
                                    .foregroundStyle(selected == person.id ? Color.white : Color.black)
                                    .background(selected == person.id ? Color.black : Color.white, in: Circle())
                                    .overlay(Circle().stroke(.white, lineWidth: 2))
                                Text("\(person.eta) мин").font(.caption2.bold()).padding(.horizontal, 6).background(
                                    .white, in: Capsule())
                            }.shadow(color: .black.opacity(0.16), radius: 3, y: 2)
                        }.buttonStyle(.plain)
                    }
                }
            }
            .mapStyle(.standard(elevation: .flat, emphasis: .muted, pointsOfInterest: .excludingAll))
            .onTapGesture { location in
                guard let pin, let coordinate = proxy.convert(location, from: .local) else { return }
                pin(Point(lat: coordinate.latitude, lon: coordinate.longitude))
            }
            .onChange(of: point, initial: true) { _, value in
                camera = .region(
                    MKCoordinateRegion(center: value.coordinate, latitudinalMeters: 1250, longitudinalMeters: 1250))
            }
        }
    }
}

struct HomeView: View {
    @EnvironmentObject var model: Store
    @StateObject private var voice = Voice()
    @State private var query = ""
    private var filtered: [City] {
        let term = query.trimmingCharacters(in: .whitespacesAndNewlines)
        return model.cities.filter { city in
            term.isEmpty
                || [city.country, city.slug, city.label, city.name].contains {
                    $0.localizedCaseInsensitiveContains(term)
                }
        }
    }

    var body: some View {
        VStack(spacing: 16) {
            HStack {
                Text("Munosapien").font(.system(size: 32, weight: .heavy)).tracking(-1.65)
                Spacer(minLength: 5)
                if model.me == nil {
                    Button("Войти") { model.showingLogin = true }
                        .font(.subheadline.bold()).padding(.horizontal, 17).padding(.vertical, 10)
                        .foregroundStyle(.white).background(.black, in: Capsule())
                }
            }
            HStack(spacing: 9) {
                HStack(spacing: 11) {
                    Image(systemName: "magnifyingglass").font(.system(size: 21, weight: .medium))
                    TextField(
                        "", text: $query,
                        prompt: Text(voice.hearing ? "Слушаю…" : "Куда отправимся?").foregroundStyle(.black)
                    )
                    .font(.system(size: 17, weight: .semibold)).tracking(-0.5).autocorrectionDisabled()
                    Button {
                        if query.isEmpty { voice.listen(model.me?.lang ?? "ru") { query = $0 } } else { query = "" }
                    } label: {
                        Image(systemName: query.isEmpty ? "mic.fill" : "xmark").font(.system(size: 20))
                    }.accessibilityLabel("Голосовой поиск")
                }.padding(.horizontal, 14).frame(height: 54).background(
                    Color.soft, in: RoundedRectangle(cornerRadius: 16))
                RoundButton(icon: "map", label: "Карта") { if let city = model.cities.first { model.choose(city) } }
            }
            if !voice.error.isEmpty { Text(voice.error).small() }
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 0) {
                    if query.isEmpty {
                        Heading("Сейчас популярно").padding(.bottom, 15)
                    } else {
                        ForEach(model.search) { place in
                            Setting(place.name, icon: "mappin") {
                                model.pin(place.point, title: place.name, area: place.area)
                            }
                        }
                    }
                    ForEach(filtered) { city in
                        let lead = city.slug == filtered.first?.slug && query.isEmpty
                        Button {
                            model.choose(city)
                        } label: {
                            VStack(alignment: .leading, spacing: 0) {
                                if lead {
                                    Photo(slug: city.slug).aspectRatio(1.43, contentMode: .fit).clipShape(
                                        RoundedRectangle(cornerRadius: 17))
                                }
                                HStack(spacing: 14) {
                                    if !lead {
                                        Photo(slug: city.slug).frame(width: 78, height: 60).clipShape(
                                            RoundedRectangle(cornerRadius: 11))
                                    }
                                    VStack(alignment: .leading, spacing: 5) {
                                        Text(city.name).font(.system(size: lead ? 25 : 21, weight: .bold)).tracking(
                                            -0.6)
                                        HStack(spacing: 6) {
                                            if city.online > 0 { Circle().fill(.green).frame(width: 7, height: 7) }
                                            Text("\(city.online) онлайн ·")
                                            TimelineView(.periodic(from: .now, by: 20)) { context in
                                                Text(context.date.formattedTime(in: city.zone))
                                            }
                                        }.small()
                                    }
                                    Spacer()
                                    Image(systemName: "arrow.right").font(.system(size: 20, weight: .semibold))
                                }.padding(.vertical, 11)
                            }.contentShape(Rectangle())
                        }.buttonStyle(.plain)
                        Divider()
                    }
                }
            }.scrollIndicators(.hidden)
        }.padding(.horizontal, 18).padding(.top, 13)
            .onChange(of: query) { _, value in model.lookup(value) }
            .onDisappear { voice.stop() }
    }
}

struct PersonRow: View {
    let person: Person
    let selected: Bool
    let length: Int
    var icon: String {
        if person.movement == "bike" { return "bicycle" }
        if person.device == "glasses" { return "eyeglasses" }
        return person.device == "phone" ? "iphone" : "camera"
    }
    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: icon).font(.system(size: 26, weight: .semibold))
                .frame(width: 53, height: 58).background(Color.soft, in: RoundedRectangle(cornerRadius: 11))
            VStack(alignment: .leading, spacing: 4) {
                Text(person.alias + (person.demo ? " · Демо" : "")).font(.headline).lineLimit(1)
                if person.reviews > 0 { Text(String(format: "★ %.2f", person.rating)).small() }
                Text("\(cameras[person.device] ?? "") · \(person.eta) мин").font(.caption).foregroundStyle(Color.muted)
                Text("\(movements[person.movement] ?? "") · до \(minutesText(person.maxMinutes))").font(.caption)
                    .foregroundStyle(Color.muted)
            }
            Spacer(minLength: 2)
            VStack(alignment: .trailing, spacing: 5) {
                Text(price(person.hourly, seconds: length * 60).money()).font(.headline)
                Text(person.hourly.money() + "/ч").font(.caption).foregroundStyle(Color.muted)
            }.lineLimit(1).minimumScaleFactor(0.72)
        }.padding(10)
            .overlay(RoundedRectangle(cornerRadius: 14).stroke(selected ? Color.black : Color.clear, lineWidth: 2))
            .contentShape(Rectangle())
    }
}

struct PeopleView: View {
    @EnvironmentObject var model: Store
    @StateObject private var location = Position()
    @State private var expanded = false
    @State private var filters = false
    @State private var fast = false
    @State private var hands = false
    private var shown: [Person] { model.people.filter { (!fast || $0.eta == 1) && (!hands || $0.quality >= 20) } }
    private var chosen: Person? { shown.first { $0.id == model.selected?.id } ?? shown.first }

    var body: some View {
        if let target = model.target {
            GeometryReader { rect in
                VStack(spacing: -18) {
                    WorldMap(
                        point: target.point, people: shown, selected: chosen?.id, select: { model.selected = $0 },
                        pin: { model.pin($0) }
                    )
                    .frame(height: rect.size.height * (expanded ? 0.18 : 0.41))
                    .overlay(alignment: .topLeading) {
                        RoundButton(icon: "arrow.left", label: "Назад", white: true) { model.back() }.padding(14)
                            .shadow(radius: 3)
                    }
                    VStack(spacing: 11) {
                        Button {
                            withAnimation { expanded.toggle() }
                        } label: {
                            Capsule().fill(.gray.opacity(0.45)).frame(width: 44, height: 5).padding(9)
                        }.accessibilityLabel("Развернуть панель")
                        HStack {
                            Heading(target.title).lineLimit(2)
                            Spacer()
                            Button("Фильтры") { filters = true }.font(.subheadline.weight(.semibold))
                        }
                        Segments(items: durations, selected: $model.minutes, title: minutesText)
                        ScrollView {
                            LazyVStack(spacing: 8) {
                                ForEach(shown) { person in
                                    Button {
                                        model.selected = person
                                    } label: {
                                        PersonRow(
                                            person: person, selected: person.id == chosen?.id, length: model.minutes)
                                    }.buttonStyle(.plain)
                                }
                            }.padding(2)
                        }.frame(maxHeight: .infinity)
                        if let person = chosen {
                            Button("Заказать за " + price(person.hourly, seconds: model.minutes * 60).money()) {
                                model.checkout(person)
                            }
                            .buttonStyle(PrimaryStyle())
                        }
                        Button("Оставить заявку на точке") { model.checkout(nil) }.font(.subheadline.weight(.semibold))
                            .padding(.bottom, 9)
                    }.padding(.horizontal, 16).background(.white, in: RoundedRectangle(cornerRadius: 24))
                        .gesture(
                            DragGesture(minimumDistance: 38).onEnded { v in
                                withAnimation { expanded = v.translation.height < 0 }
                            })
                }
            }
            .onChange(of: model.minutes) { _, _ in model.find() }
            .sheet(isPresented: $filters) {
                VStack(alignment: .leading, spacing: 14) {
                    Toggle("Подключение за минуту", isOn: $fast)
                    Toggle("Свободные руки", isOn: $hands)
                    Segments(items: [1000, 3000, 10000, 30000], selected: $model.radius) { String($0 / 1000) + " км" }
                    Button("Моё местоположение") {
                        location.enable(once: true) { position in
                            model.pin(Point(lat: position.coordinate.latitude, lon: position.coordinate.longitude))
                            filters = false
                        }
                    }
                    if !location.problem.isEmpty { Text(location.problem).small() }
                    Button("Показать") {
                        filters = false
                        model.find()
                    }.buttonStyle(PrimaryStyle())
                }.sheetHeader("Фильтры").presentationDetents([.medium, .large]).onDisappear { location.stop() }
            }
        }
    }
}

struct CheckoutView: View {
    @EnvironmentObject var model: Store
    @State private var amount = "10"
    @State private var video = true
    @State private var draft: String?
    private var task: String { draft ?? tasks[video ? 0 : 1] }
    @State private var later = false
    @State private var date = Date.now.addingTimeInterval(600)
    @State private var requestKey = UUID().uuidString

    var body: some View {
        if let me = model.me, let target = model.target {
            let budget = model.selected.map { price($0.hourly, seconds: model.minutes * 60) } ?? amount.nanos
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    BackTitle("Подтвердите заказ")
                    if let person = model.selected {
                        PersonRow(person: person, selected: false, length: model.minutes)
                        if person.demo { Text("Демо · без реального исполнителя").small() }
                    }
                    Setting(target.title, minutesText(model.minutes), icon: "mappin")
                    Segments(items: [true, false], selected: $video) { $0 ? "С эфиром" : "Поручение" }
                    TextField("Задача", text: Binding(get: { task }, set: { draft = $0 }), axis: .vertical)
                        .lineLimit(2...5).field()
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack {
                            ForEach(tasks, id: \.self) { value in
                                Button(value) { draft = value }.font(.subheadline).padding(9).background(
                                    Color.soft, in: Capsule())
                            }
                        }
                    }
                    if model.selected == nil {
                        Text("Максимальная сумма, GRAM").small()
                        TextField("Сумма", text: $amount).keyboardType(.decimalPad).field()
                    }
                    Toggle("Запланировать", isOn: $later)
                    if later {
                        DatePicker("Начало", selection: $date, in: Date.now...Date.now.addingTimeInterval(2_592_000))
                    }
                    Setting(me.sandbox ? "Тестовый баланс" : "Баланс", me.balance.money(), icon: "wallet.pass") {
                        model.go(.wallet)
                    }
                    Button("Зарезервировать " + budget.money()) {
                        model.reserve(requestKey, task: task, amount: budget, video: video, start: later ? date : nil)
                    }.buttonStyle(PrimaryStyle()).disabled(
                        model.busy || budget <= 0 || budget > me.balance || task.isEmpty)
                }.padding(18)
            }.scrollDismissesKeyboard(.interactively)
        }
    }
}
