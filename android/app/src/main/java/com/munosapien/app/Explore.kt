package com.munosapien.app

import android.app.DatePickerDialog
import android.app.TimePickerDialog
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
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
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil3.compose.AsyncImage
import java.time.ZonedDateTime

@Composable
fun HomeScreen(model: AppModel) {
    var search by remember { mutableStateOf("") }
    val now = timeNow(15000)
    fun update(input: String) {
        search = input
        model.places(input)
    }
    val filtered =
        model.cities.filter {
            listOf(it.name, it.slug, it.label, it.country).any { value ->
                value.contains(search.trim(), true)
            }
        }
    Column(
        Modifier.fillMaxSize().padding(horizontal = 18.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        Spacer(Modifier.height(2.dp))
        Header("Munosapien") {
            if (model.me == null)
                Button(
                    onClick = { model.login = true },
                    contentPadding = PaddingValues(horizontal = 18.dp),
                ) {
                    Text("Войти")
                }
        }
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(9.dp),
        ) {
            Row(
                Modifier.weight(1f)
                    .clip(Rounded)
                    .background(Soft)
                    .padding(start = 12.dp, end = 4.dp)
                    .height(54.dp),
                horizontalArrangement = Arrangement.spacedBy(9.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Icon(Icons.Default.Search, "Поиск")
                BasicTextField(
                    search,
                    { update(it) },
                    Modifier.weight(1f),
                    singleLine = true,
                    textStyle =
                        TextStyle(fontSize = 17.sp, fontWeight = FontWeight.Bold, color = Ink),
                    decorationBox = { field ->
                        Box {
                            if (search.isEmpty())
                                Text(
                                    "Куда отправимся?",
                                    fontSize = 17.sp,
                                    fontWeight = FontWeight.Bold,
                                    letterSpacing = (-.5).sp,
                                    maxLines = 1,
                                )
                            field()
                        }
                    },
                )
                if (search.isNotEmpty())
                    IconButton(onClick = { update("") }) { Icon(Icons.Default.Close, "Очистить") }
                else Voice(model.me?.lang ?: "ru", { model.error = it }, ::update)
            }
            RoundIcon(Icons.Default.LocationOn, "Выбрать точку") {
                model.choose(model.place ?: Place(model.cities.first()))
            }
        }
        LazyColumn(Modifier.fillMaxWidth(), contentPadding = PaddingValues(bottom = 10.dp)) {
            if (search.isBlank())
                item {
                    Title(
                        "Сейчас популярно",
                        modifier = Modifier.padding(top = 2.dp, bottom = 15.dp),
                    )
                }
            if (search.isNotBlank()) {
                item {
                    Setting("Выбрать точку на карте") { model.choose(Place(model.cities.first())) }
                }
                items(model.results) { p -> Setting(p.title) { model.choose(p) } }
            }
            items(filtered, key = { it.slug }) { city ->
                val lead = city == filtered.firstOrNull() && search.isBlank()
                Column(Modifier.fillMaxWidth().clickable { model.choose(Place(city)) }) {
                    if (lead)
                        AsyncImage(
                            model = city.photo,
                            contentDescription = city.name,
                            modifier = Modifier.fillMaxWidth().aspectRatio(1.43f).clip(Rounded),
                            contentScale = ContentScale.Crop,
                        )
                    Row(
                        Modifier.fillMaxWidth().padding(vertical = 11.dp),
                        horizontalArrangement = Arrangement.spacedBy(14.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        if (!lead)
                            AsyncImage(
                                model = city.photo,
                                contentDescription = null,
                                modifier = Modifier.size(78.dp, 60.dp).clip(Shape),
                                contentScale = ContentScale.Crop,
                            )
                        Column(Modifier.weight(1f)) {
                            Text(
                                city.name,
                                fontWeight = FontWeight.Bold,
                                fontSize = if (lead) 24.sp else 20.sp,
                                letterSpacing = (-.7).sp,
                            )
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                            ) {
                                if (city.online > 0)
                                    Box(Modifier.size(7.dp).background(Green, CircleShape))
                                Small("${city.online} онлайн · ${localTime(now,city.zone)}")
                            }
                        }
                        Icon(Icons.AutoMirrored.Filled.ArrowForward, null)
                    }
                    HorizontalDivider(color = Soft)
                }
            }
        }
    }
}

@Composable
fun FindScreen(model: AppModel) {
    val place = model.place ?: return
    var full by remember { mutableStateOf(false) }
    var filters by remember { mutableStateOf(false) }
    var hands by remember { mutableStateOf(false) }
    var instant by remember { mutableStateOf(false) }
    val people = model.people.filter { (!hands || it.quality >= 20) && (!instant || it.eta == 1) }
    val selected = people.firstOrNull { model.selected?.id == it.id } ?: people.firstOrNull()
    Box(Modifier.fillMaxSize()) {
        WorldMap(
            place.point,
            Modifier.fillMaxWidth().fillMaxHeight(if (full) .19f else .43f),
            people,
            selected?.id,
            select = { model.selected = it },
            pin = model::pin,
            error = { model.error = "Не удалось загрузить карту" },
        )
        Box(Modifier.padding(15.dp)) {
            RoundIcon(Icons.AutoMirrored.Filled.ArrowBack, "Назад", Color.White) { model.back() }
        }
        Surface(
            Modifier.fillMaxWidth()
                .fillMaxHeight(if (full) .86f else .62f)
                .align(Alignment.BottomCenter),
            shape = RoundedCornerShape(topStart = 24.dp, topEnd = 24.dp),
            color = Color.White,
            shadowElevation = 8.dp,
        ) {
            Column(
                Modifier.padding(horizontal = 16.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Box(
                    Modifier.fillMaxWidth().height(22.dp).clickable { full = !full },
                    contentAlignment = Alignment.Center,
                ) {
                    Box(Modifier.size(42.dp, 5.dp).background(Color.LightGray, CircleShape))
                }
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        place.title,
                        Modifier.weight(1f),
                        fontWeight = FontWeight.ExtraBold,
                        fontSize = 23.sp,
                        letterSpacing = (-.7).sp,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                    )
                    TextButton(onClick = { filters = true }) { Text("Фильтры") }
                }
                Segments(durations, model.length, ::minutesText) {
                    model.length = it
                    model.find()
                }
                LazyColumn(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(7.dp)) {
                    items(people, key = { it.id }) { p ->
                        Row(
                            Modifier.fillMaxWidth()
                                .clip(Rounded)
                                .border(
                                    2.dp,
                                    if (selected?.id == p.id) Ink else Color.Transparent,
                                    Rounded,
                                )
                                .clickable { model.selected = p }
                                .padding(10.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            Box(
                                Modifier.size(48.dp, 57.dp).background(Soft, Shape),
                                contentAlignment = Alignment.Center,
                            ) {
                                Icon(
                                    if (p.device == "phone") Icons.Default.Phone
                                    else Icons.Default.Face,
                                    null,
                                    Modifier.size(28.dp),
                                )
                            }
                            Column(Modifier.weight(1f)) {
                                Text(
                                    p.name + if (p.demo) " · Демо" else "",
                                    fontWeight = FontWeight.Bold,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                                if (p.stars.isNotEmpty()) Small(p.stars)
                                Small("${devices[p.device]} · ${p.eta} мин")
                                Small("${transport[p.movement]} · до ${minutesText(p.max)}")
                            }
                            Column(horizontalAlignment = Alignment.End) {
                                Text(
                                    quote(p.rate, model.length * 60).price(),
                                    fontWeight = FontWeight.Bold,
                                    fontSize = 15.sp,
                                )
                                Small("${p.rate.price()}/ч")
                            }
                        }
                    }
                }
                if (selected != null)
                    Action("Заказать за " + quote(selected.rate, model.length * 60).price()) {
                        model.checkout(selected)
                    }
                TextButton(onClick = { model.checkout(null) }, modifier = Modifier.fillMaxWidth()) {
                    Text("Оставить заявку на точке")
                }
            }
        }
    }
    if (filters)
        Sheet("Фильтры", { filters = false }) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Checkbox(instant, { instant = it })
                Text("За минуту")
            }
            Row(verticalAlignment = Alignment.CenterVertically) {
                Checkbox(hands, { hands = it })
                Text("Свободные руки")
            }
            Segments(listOf(1000, 3000, 10000, 30000), model.radius, { "${it/1000} км" }) {
                model.radius = it
                model.find()
            }
            LocationControl(
                model.online,
                false,
                {
                    model.pin(Geo(it.latitude, it.longitude))
                    filters = false
                },
                { model.error = it },
            )
            Action("Показать") { filters = false }
        }
}

@Composable
fun Checkout(model: AppModel) {
    val context = LocalContext.current
    val target = model.place ?: return
    val person = model.selected
    val me = model.me ?: return
    var video by remember { mutableStateOf(true) }
    var draft by remember { mutableStateOf<String?>(null) }
    val task = draft ?: if (video) tasks.first() else tasks[1]
    var amount by remember { mutableStateOf("10") }
    var start by remember { mutableStateOf<ZonedDateTime?>(null) }
    val budget = person?.let { quote(it.rate, model.length * 60) } ?: amount.nanos()
    val key = remember(video, task, budget, start) { requestId() }
    Stack {
        Header("Подтвердите заказ", model::back)
        if (person != null) {
            Title(person.name)
            Small("${devices[person.device]} · за ${person.eta} мин · ${person.rate.price()}/ч")
        }
        Setting(target.title, minutesText(model.length))
        Segments(listOf(true, false), video, { if (it) "С эфиром" else "Поручение" }) {
            video = it
        }
        Input("Задача", task, multi = true) { draft = it }
        Row(
            Modifier.horizontalScroll(rememberScrollState()),
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            tasks.forEach { t -> SuggestionChip(onClick = { draft = t }, label = { Text(t) }) }
        }
        Setting("Начало", start?.let { localTime(it.toEpochSecond()) } ?: "Сейчас") {
            val date = start ?: ZonedDateTime.now().plusMinutes(10)
            DatePickerDialog(
                    context,
                    { _, y, m, d ->
                        TimePickerDialog(
                                context,
                                { _, h, minute ->
                                    start =
                                        ZonedDateTime.of(y, m + 1, d, h, minute, 0, 0, date.zone)
                                },
                                date.hour,
                                date.minute,
                                true,
                            )
                            .show()
                    },
                    date.year,
                    date.monthValue - 1,
                    date.dayOfMonth,
                )
                .show()
        }
        if (start != null) TextButton(onClick = { start = null }) { Text("Начать сейчас") }
        if (person == null) Input("Максимальная сумма, GRAM", amount, number = true) { amount = it }
        Setting(if (me.sandbox) "Тестовый баланс" else "Баланс", me.balance.price()) {
            model.navigate(Page.WALLET)
        }
        if (person?.demo == true) Small("Демо · без реального исполнителя")
        Action(
            "Зарезервировать ${budget.price()}",
            enabled = !model.busy && budget > 0 && budget <= me.balance && task.isNotBlank(),
        ) {
            model.reserve(key, video, task, budget, start?.toInstant()?.toString())
        }
    }
}
