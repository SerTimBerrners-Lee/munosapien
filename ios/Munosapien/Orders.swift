import SwiftUI

struct OrdersView: View {
    @EnvironmentObject var model: Store
    @State private var segment = 0
    private var orders: [Order] {
        switch segment {
        case 1: return model.history.offers
        case 2: return model.history.orders.filter { $0.ended && $0.status != "completed" }
        default: return model.history.orders.filter { !$0.ended || $0.status == "completed" }
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 18) {
            Heading("Заказы", large: true)
            Segments(items: [0, 1, 2], selected: $segment) { value in
                let count = model.history.offers.count
                return ["Текущие", count == 0 ? "Рядом" : "Рядом · \(count)", "История"][value]
            }
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 13) {
                    ForEach(orders) { order in
                        Button {
                            if segment != 1 { model.enter(order.id) }
                        } label: {
                            HStack(spacing: 12) {
                                Photo(slug: order.city).frame(width: 63, height: 62).clipShape(
                                    RoundedRectangle(cornerRadius: 12))
                                VStack(alignment: .leading, spacing: 4) {
                                    Text(order.label).font(.headline).lineLimit(2)
                                    Text(order.other).small()
                                    Text(order.title).small()
                                }
                                Spacer(minLength: 5)
                                let sum =
                                    segment == 1
                                    ? price(model.me?.provider?.hourly ?? 0, seconds: order.duration)
                                    : order.ended ? order.finalCost : order.amount
                                Text(sum.money()).font(.subheadline.bold()).lineLimit(1).minimumScaleFactor(0.75)
                            }.contentShape(Rectangle())
                        }.buttonStyle(.plain)
                        if segment == 1 {
                            Text(order.task)
                            Text(
                                order.scheduledAt.time.formattedTime() + " · " + minutesText(order.duration / 60)
                                    + (order.video ? " · Видео" : " · Поручение")
                            ).small()
                            Button("Принять заказ") { model.act("accept", id: order.id) }.buttonStyle(PrimaryStyle())
                                .disabled(model.busy)
                        }
                        Divider()
                    }
                }
            }.refreshable { model.go(.orders) }
            if segment == 0 { Button("Выбрать место") { model.go(.home) }.buttonStyle(PrimaryStyle()) }
        }.padding(18)
    }
}

struct Stars: View {
    let title: String
    @Binding var value: Int
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(title).small()
            HStack(spacing: 10) {
                ForEach(1...5, id: \.self) { number in
                    Button {
                        value = number
                    } label: {
                        Image(systemName: number <= value ? "star.fill" : "star").font(.title2)
                    }.accessibilityLabel(String(number))
                }
            }
        }
    }
}

struct ReviewView: View {
    @EnvironmentObject var model: Store
    @Environment(\.dismiss) var dismiss
    let order: Order
    @State private var service = 0
    @State private var connection = 0
    @State private var picture = 0
    @State private var note = ""

    var body: some View {
        VStack(alignment: .leading, spacing: 20) {
            Stars(title: order.viewer ? "Услуга" : "Задания", value: $service)
            Stars(title: "Связь", value: $connection)
            if order.viewer && order.video { Stars(title: "Изображение", value: $picture) }
            TextField("Комментарий", text: $note, axis: .vertical).lineLimit(2...5).field()
            Button("Отправить оценку") {
                var payload: [String: Any] = ["service": service, "note": note]
                if connection > 0 { payload["connection"] = connection }
                if picture > 0 { payload["picture"] = picture }
                model.submit("review", payload) { dismiss() }
            }.buttonStyle(PrimaryStyle()).disabled(model.busy || service == 0 || note.count > 500)
        }.sheetHeader("Оценить сеанс")
    }
}

struct ReportView: View {
    @EnvironmentObject var model: Store
    @Environment(\.dismiss) var dismiss
    let order: Order
    @State private var category = "unsafe"
    @State private var reason = ""
    var body: some View {
        VStack(spacing: 16) {
            Select(label: "Причина", value: $category, choices: problems)
            TextField("Что произошло?", text: $reason, axis: .vertical).lineLimit(4...9).field()
            Button(order.ended ? "Отправить жалобу" : "Завершить и отправить") {
                model.submit("report", ["reason": reason, "category": category]) { dismiss() }
            }.buttonStyle(PrimaryStyle(danger: true)).disabled(model.busy || reason.count < 3 || reason.count > 1500)
        }.sheetHeader("Сообщить о проблеме")
    }
}

struct ReceiptView: View {
    @EnvironmentObject var model: Store
    let order: Order
    @State private var review = false
    @State private var report = false

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 19) {
                BackTitle(order.title)
                HStack {
                    Photo(slug: order.city).frame(width: 78, height: 70).clipShape(RoundedRectangle(cornerRadius: 12))
                    VStack(alignment: .leading, spacing: 5) {
                        Heading(order.label)
                        Text(order.other + " · " + order.scheduledAt.time.formattedTime()).small()
                    }
                }
                VStack(spacing: 0) {
                    Setting("Длительность", clock(order.elapsed))
                    if let reason = order.reasonText { Setting("Причина", reason) }
                    if order.viewer {
                        Setting("Всего зарезервировано", (order.reserved ?? order.amount).money(9))
                        Setting("Возврат", ((order.reserved ?? order.amount) - order.finalCost).money(9))
                        Setting("Стоимость", order.finalCost.money(9))
                    } else {
                        Setting("Комиссия 10%", order.fee.money(9))
                        Setting("Вознаграждение", (order.finalCost - order.fee).money(9))
                    }
                }
                if order.status == "completed" {
                    Text("Автоматический расчёт " + order.deadline.time.formattedTime()).small()
                    if order.viewer {
                        Button("Подтвердить оплату") { model.act("confirm") { if order.startedAt != nil && !order.myReview { review = true } } }
                            .buttonStyle(PrimaryStyle()).disabled(model.busy)
                    }
                }
                if order.myReview {
                    Text("Оценка отправлена").small()
                } else if order.startedAt != nil && ["completed", "disputed", "settled"].contains(order.status) {
                    Button("Оценить сеанс") { review = true }.buttonStyle(PrimaryStyle(secondary: true))
                }
                if let dispute = order.myCase {
                    Text(dispute.resolution ?? "Жалоба принята").small()
                } else if !order.demo && order.provider != nil {
                    Button("Сообщить о проблеме") { report = true }
                }
                Button("На главную") { model.go(.home) }.buttonStyle(PrimaryStyle(secondary: true))
            }.padding(18)
        }.sheet(isPresented: $review) { ReviewView(order: order) }
            .sheet(isPresented: $report) { ReportView(order: order) }
    }
}
