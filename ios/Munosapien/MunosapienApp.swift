import SwiftUI

@main
struct MunosapienApp: App {
    @StateObject private var model = Store()
    @Environment(\.scenePhase) private var phase

    var body: some Scene {
        WindowGroup {
            RootView()
                .environmentObject(model)
                .environment(\.locale, Locale(identifier: "ru_RU"))
                .preferredColorScheme(.light)
                .tint(.black)
                .task {
                    model.foreground(phase == .active)
                    await model.bootstrap()
                }
                .onChange(of: phase) { _, value in model.foreground(value == .active) }
        }
    }
}

extension Color {
    static let soft = Color(white: 0.945)
    static let muted = Color(white: 0.37)
    static let danger = Color(red: 0.74, green: 0.12, blue: 0.2)
}

struct PrimaryStyle: ButtonStyle {
    var secondary = false
    var danger = false
    @Environment(\.isEnabled) private var enabled
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.font(.system(size: 17, weight: .semibold)).tracking(-0.45)
            .foregroundStyle(secondary ? Color.black : Color.white)
            .padding(.horizontal, 12).padding(.vertical, 14)
            .frame(maxWidth: .infinity, minHeight: 52)
            .background(
                danger ? Color.danger : secondary ? Color.soft : Color.black, in: RoundedRectangle(cornerRadius: 13)
            )
            .opacity(!enabled ? 0.45 : configuration.isPressed ? 0.75 : 1)
    }
}

struct RoundButton: View {
    let icon: String
    let label: String
    var dark = false
    var white = false
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Image(systemName: icon).font(.system(size: 19, weight: .semibold))
                .frame(width: 44, height: 44)
                .foregroundStyle(dark ? Color.white : Color.black)
                .background(dark ? Color.black : white ? Color.white : Color.soft, in: Circle())
        }.accessibilityLabel(label)
    }
}

struct Heading: View {
    let text: String
    var large = false
    init(_ text: String, large: Bool = false) {
        self.text = text
        self.large = large
    }
    var body: some View {
        Text(text).font(.system(size: large ? 33 : 25, weight: .bold))
            .tracking(large ? -1.5 : -0.85).multilineTextAlignment(.leading)
    }
}

struct BackTitle: View {
    @EnvironmentObject var model: Store
    let text: String
    init(_ value: String) { text = value }
    var body: some View {
        HStack(spacing: 14) {
            RoundButton(icon: "arrow.left", label: "Назад") { model.back() }
            Heading(text)
            Spacer(minLength: 0)
        }
    }
}

struct Warning: View {
    @EnvironmentObject var model: Store
    var body: some View {
        if !model.error.isEmpty {
            HStack {
                Text(model.error).font(.subheadline)
                Spacer()
                Button {
                    model.error = ""
                } label: {
                    Image(systemName: "xmark")
                }
            }.padding(12).background(Color.red.opacity(0.08), in: RoundedRectangle(cornerRadius: 12)).foregroundStyle(
                Color.danger)
        }
    }
}

struct Setting: View {
    let text: String
    let value: String
    var icon: String?
    var action: (() -> Void)?
    init(_ title: String, _ value: String = "", icon: String? = nil, action: (() -> Void)? = nil) {
        self.text = title
        self.value = value
        self.icon = icon
        self.action = action
    }
    var body: some View {
        Button {
            action?()
        } label: {
            HStack(spacing: 11) {
                if let icon { Image(systemName: icon).font(.system(size: 19)).frame(width: 24) }
                Text(text).font(.system(size: 16, weight: .semibold)).tracking(-0.35).multilineTextAlignment(.leading)
                Spacer(minLength: 4)
                if !value.isEmpty {
                    Text(value).font(.system(size: 15, weight: .medium)).multilineTextAlignment(.trailing)
                }
                if action != nil { Image(systemName: "chevron.right").font(.footnote.weight(.semibold)) }
            }.foregroundStyle(.black).frame(minHeight: 54).contentShape(Rectangle())
        }.disabled(action == nil)
        Divider()
    }
}

struct Segments<Value: Hashable>: View {
    let items: [Value]
    @Binding var selected: Value
    let title: (Value) -> String

    var body: some View {
        HStack(spacing: 0) {
            ForEach(items, id: \.self) { value in
                Button {
                    selected = value
                } label: {
                    Text(title(value)).font(.system(size: 15, weight: .semibold)).tracking(-0.4).lineLimit(1)
                        .minimumScaleFactor(0.76)
                        .padding(.horizontal, 3).frame(maxWidth: .infinity, minHeight: 43)
                        .foregroundStyle(selected == value ? Color.white : Color.black)
                        .background(
                            selected == value ? Color.black : Color.clear, in: RoundedRectangle(cornerRadius: 17))
                }
            }
        }.background(Color.soft, in: RoundedRectangle(cornerRadius: 17))
    }
}

extension View {
    func field() -> some View {
        font(.body).padding(14).frame(maxWidth: .infinity, minHeight: 49, alignment: .leading)
            .background(Color.soft, in: RoundedRectangle(cornerRadius: 12))
    }

    func small() -> some View { font(.subheadline).foregroundStyle(Color.muted) }

    func sheetHeader(_ title: String) -> some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    self
                    Warning()
                }.padding(20)
            }
            .navigationTitle(title).navigationBarTitleDisplayMode(.inline)
        }.presentationDragIndicator(.visible)
    }
}

struct Select: View {
    let label: String
    @Binding var value: String
    let choices: [String: String]
    var body: some View {
        HStack {
            Text(label).font(.subheadline.weight(.semibold))
            Spacer()
            Picker(label, selection: $value) {
                ForEach(choices.keys.sorted(), id: \.self) { key in Text(choices[key] ?? key).tag(key) }
            }.labelsHidden()
        }.frame(minHeight: 42)
    }
}

struct Photo: View {
    let slug: String
    var body: some View {
        GeometryReader { rect in
            AsyncImage(url: Endpoint.image(slug)) { image in
                image.resizable().scaledToFill()
            } placeholder: {
                Color.soft
            }
            .frame(width: rect.size.width, height: rect.size.height)
            .clipped()
        }
    }
}

struct RootView: View {
    @EnvironmentObject var model: Store
    private let tabs: [(Screen, String, String)] = [
        (.home, "Главная", "house"), (.orders, "Заказы", "bag"), (.wallet, "Кошелёк", "wallet.pass"),
        (.profile, "Профиль", "person"),
    ]

    var body: some View {
        VStack(spacing: 0) {
            if model.busy { ProgressView().progressViewStyle(.linear) }
            if !model.error.isEmpty && !model.showingLogin { Warning().padding(.horizontal, 16) }
            Group {
                if model.cities.isEmpty {
                    if model.error.isEmpty {
                        ProgressView()
                    } else {
                        Button("Повторить") {
                            Task {
                                model.error = ""
                                await model.bootstrap()
                            }
                        }
                    }
                } else {
                    switch model.page {
                    case .home: HomeView()
                    case .people: PeopleView()
                    case .checkout: CheckoutView()
                    case .orders: OrdersView()
                    case .profile: if let account = model.me { ProfileView(me: account) }
                    case .work:
                        if let city = model.cities.first { WorkView(work: model.me?.provider ?? Work(city: city)) }
                    case .wallet: if let account = model.me { WalletView(me: account) }
                    case .agents: AgentsView()
                    case .diagnostic: DiagnosticView()
                    case .room: if let order = model.current { SessionView(order: order).id(order.id) }
                    }
                }
            }.frame(maxWidth: .infinity, maxHeight: .infinity)
            if tabs.contains(where: { $0.0 == model.page }) {
                if let order = model.ongoing, model.page != .orders {
                    Button {
                        model.enter(order.id)
                    } label: {
                        HStack {
                            Circle().fill(.green).frame(width: 9, height: 9)
                            Text(!order.viewer && order.status == "pending" ? "Новый заказ" : "Текущий заказ")
                            Spacer()
                            Image(systemName: "arrow.right")
                        }
                    }.buttonStyle(PrimaryStyle()).padding(.horizontal, 16).padding(.bottom, 9)
                }
                Divider()
                HStack {
                    ForEach(tabs.indices, id: \.self) { index in
                        let item = tabs[index]
                        let active = model.page == item.0
                        Button {
                            model.go(item.0)
                        } label: {
                            VStack(spacing: 5) {
                                Image(systemName: item.2 + (active ? ".fill" : "")).font(.system(size: 21))
                                Text(item.1).font(.system(size: 12, weight: .semibold))
                            }.frame(maxWidth: .infinity).padding(.vertical, 9)
                                .foregroundStyle(active ? Color.black : Color.muted)
                        }
                    }
                }
            }
        }
        .sheet(isPresented: $model.showingLogin, onDismiss: { model.cancelLogin() }) { LoginView() }
    }
}

struct LoginView: View {
    @EnvironmentObject var model: Store
    @State private var email = ""
    @State private var password = ""
    @State private var alias = ""
    @State private var create = false

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            if create { TextField("Псевдоним", text: $alias).textContentType(.nickname).field() }
            TextField("Электронная почта", text: $email).textInputAutocapitalization(.never).keyboardType(.emailAddress)
                .autocorrectionDisabled().textContentType(.emailAddress).field()
            SecureField("Пароль", text: $password).textContentType(create ? .newPassword : .password).field()
            Button(create ? "Зарегистрироваться" : "Войти") {
                model.authenticate(email: email, password: password, name: alias, create: create)
            }.buttonStyle(PrimaryStyle()).disabled(model.busy)
            Button(create ? "Уже есть аккаунт" : "Создать аккаунт") {
                create.toggle()
                model.error = ""
            }
            .font(.subheadline.weight(.semibold))
            if model.health?.mode == "sandbox" {
                Divider()
                Text("Тестовый вход").small()
                HStack {
                    Button("Заказчик") { model.authenticate(email: "demo@muno.test", password: "Tokyo-284-local!") }
                    Button("Исполнитель") { model.authenticate(email: "host@muno.test", password: "Tokyo-284-local!") }
                }.buttonStyle(PrimaryStyle(secondary: true))
            }
        }.sheetHeader(create ? "Регистрация" : "Войти")
    }
}
