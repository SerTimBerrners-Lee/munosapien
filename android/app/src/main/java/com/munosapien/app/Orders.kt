package com.munosapien.app

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.*
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil3.compose.AsyncImage

@Composable
fun OrderList(model: AppModel) {
    var segment by remember { mutableIntStateOf(0) }
    val list =
        when (segment) {
            1 -> model.offers
            2 -> model.orders.filter { it.ended && it.status != "completed" }
            else -> model.orders.filter { !it.ended || it.status == "completed" }
        }
    Column(
        Modifier.fillMaxSize().padding(18.dp),
        verticalArrangement = Arrangement.spacedBy(17.dp),
    ) {
        Header("Заказы") {
            RoundIcon(Icons.Default.Refresh, "Обновить") { model.navigate(Page.ORDERS) }
        }
        Segments(
            listOf(0, 1, 2),
            segment,
            {
                listOf(
                    "Текущие",
                    if (model.offers.isEmpty()) "Рядом" else "Рядом · ${model.offers.size}",
                    "История",
                )[it]
            },
        ) {
            segment = it
        }
        LazyColumn(Modifier.weight(1f)) {
            items(list, key = { it.id }) { o ->
                Column(
                    Modifier.fillMaxWidth()
                        .clickable(enabled = segment != 1) { model.enter(o.id) }
                        .padding(vertical = 11.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Row(
                        horizontalArrangement = Arrangement.spacedBy(11.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        AsyncImage(
                            model = BuildConfig.BASE_URL + "/cities/${o.slug}.webp",
                            contentDescription = null,
                            modifier = Modifier.size(62.dp).clip(Shape),
                            contentScale = ContentScale.Crop,
                        )
                        Column(Modifier.weight(1f)) {
                            Text(
                                o.title,
                                fontWeight = FontWeight.Bold,
                                maxLines = 2,
                                overflow = TextOverflow.Ellipsis,
                            )
                            Small(o.other)
                            Small(o.targetName)
                        }
                        val value =
                            if (segment == 1)
                                quote(model.me?.work?.hourly?.nanos() ?: 0L, o.duration)
                            else if (o.ended) o.finalCost else o.amount
                        Text(value.price(), fontWeight = FontWeight.Bold, fontSize = 14.sp)
                    }
                    if (segment == 1) {
                        Text(o.task)
                        Small(
                            localTime(o.startAt) +
                                " · " +
                                minutesText(o.duration / 60) +
                                " · " +
                                if (o.video) "Видео" else "Поручение"
                        )
                        Action("Принять заказ", enabled = !model.busy) {
                            model.act("accept", id = o.id)
                        }
                    }
                }
                HorizontalDivider(color = Soft)
            }
        }
        if (segment == 0) Action("Выбрать место") { model.navigate(Page.HOME) }
    }
}

@Composable
private fun Rate(label: String, value: Int, change: (Int) -> Unit) {
    Column {
        Small(label)
        Row {
            (1..5).forEach { i ->
                IconButton(onClick = { change(i) }, modifier = Modifier.size(40.dp)) {
                    Icon(
                        Icons.Default.Star,
                        "$i",
                        tint = if (i <= value) Ink else Color.LightGray,
                        modifier = Modifier.size(32.dp),
                    )
                }
            }
        }
    }
}

@Composable
fun Review(model: AppModel, o: Order, close: () -> Unit) {
    var service by remember { mutableIntStateOf(0) }
    var connection by remember { mutableIntStateOf(0) }
    var picture by remember { mutableIntStateOf(0) }
    var text by remember { mutableStateOf("") }
    Sheet("Оценить сеанс", close) {
        Rate(if (o.customer) "Услуга" else "Задания", service) { service = it }
        Rate("Связь", connection) { connection = it }
        if (o.video && o.customer) Rate("Изображение", picture) { picture = it }
        Input("Комментарий", text, multi = true, max = 500) { text = it }
        ErrorText(model.error)
        Action("Отправить оценку", enabled = !model.busy && service > 0) {
            model.submit(
                "review",
                json(
                    "service" to service,
                    "connection" to connection.takeIf { it > 0 },
                    "picture" to picture.takeIf { it > 0 },
                    "note" to text,
                ),
                close,
            )
        }
    }
}

@Composable
fun Report(model: AppModel, o: Order, close: () -> Unit) {
    var category by remember { mutableStateOf("unsafe") }
    var reason by remember { mutableStateOf("") }
    Sheet("Сообщить о проблеме", close) {
        Choice("Причина", category, problems) { category = it }
        Input("Что произошло?", reason, multi = true, max = 1500) { reason = it }
        ErrorText(model.error)
        Action(
            if (o.ended) "Отправить жалобу" else "Завершить и отправить",
            enabled = !model.busy && reason.trim().length >= 3,
            danger = true,
        ) {
            model.submit("report", json("category" to category, "reason" to reason), close)
        }
    }
}

@Composable
fun Receipt(model: AppModel, o: Order) {
    var review by remember { mutableStateOf(false) }
    var report by remember { mutableStateOf(false) }
    val billed = o.status in listOf("completed", "settled", "disputed")
    Stack {
        Header(o.targetName, model::back)
        Title(o.title)
        Small(o.other + " · " + localTime(o.startAt))
        Column {
            Setting("Длительность", clockText(o.raw.getLong("elapsed")))
            if (!o.raw.isNull("reason_text")) Setting("Причина", o.raw.getString("reason_text"))
            if (o.customer) {
                Setting("Всего зарезервировано", o.raw.optLong("reserved", o.amount).price(9))
                Setting("Возврат", (o.raw.optLong("reserved", o.amount) - o.finalCost).price(9))
                Setting("Стоимость", o.finalCost.price(9))
            } else {
                Setting("Комиссия 10%", o.fee.price(9))
                Setting("Вознаграждение", (o.finalCost - o.fee).price(9))
            }
        }
        if (o.status == "completed") {
            Small("Автоматический расчёт " + localTime(o.deadline))
            if (o.customer)
                Action("Подтвердить оплату", enabled = !model.busy) {
                    model.act("confirm") { if (o.hasStarted && !o.reviewed) review = true }
                }
        }
        if (billed && o.hasStarted && !o.reviewed) Action("Оценить сеанс", secondary = true) { review = true }
        if (o.reviewed) Small("Оценка отправлена")
        val dispute = o.raw.optJSONObject("my_case")
        if (dispute != null) Text(dispute.maybe("resolution") ?: "Жалоба принята")
        else if (o.provider != null && !o.demo)
            TextButton(onClick = { report = true }) { Text("Сообщить о проблеме") }
        Action("На главную", secondary = true) { model.navigate(Page.HOME) }
    }
    if (review) Review(model, o) { review = false }
    if (report) Report(model, o) { report = false }
}
