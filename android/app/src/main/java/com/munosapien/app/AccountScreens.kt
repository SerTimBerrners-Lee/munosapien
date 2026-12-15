package com.munosapien.app

import android.content.Intent
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.*
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.net.toUri
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import org.json.JSONObject

@Composable
fun ProfileScreen(model: AppModel) {
    val me = model.me ?: return
    var settings by remember { mutableStateOf(false) }
    val role = model.providerMode
    val job = me.work ?: Work(model.cities.first())
    val city = job.area ?: model.cities.firstOrNull { it.slug == job.city } ?: model.cities.first()
    Stack {
        Header("Профиль") {
            RoundIcon(Icons.Default.Settings, "Настройки") { settings = true }
        }
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(17.dp),
        ) {
            Box(
                Modifier.size(78.dp).background(Soft, CircleShape),
                contentAlignment = Alignment.Center,
            ) {
                Icon(Icons.Default.Person, null, Modifier.size(40.dp))
            }
            Column {
                Title(me.name)
                Text(me.score(role))
            }
        }
        Segments(listOf(false, true), role, { if (it) "Исполнитель" else "Заказчик" }) {
            model.providerMode = it
        }
        if (role) {
            Column {
                val edit = { model.navigate(Page.WORK) }
                Setting("Место", city.name, click = edit)
                Setting("Оборудование", devices[job.device].orEmpty(), click = edit)
                Setting("Передвижение", transport[job.move].orEmpty(), click = edit)
                Setting("Подключение", "За ${job.eta} мин", click = edit)
                Setting("Рабочее время", "%02d:00 – %02d:00".format(job.from, job.to), click = edit)
                Setting("Длительность", "До ${minutesText(job.max)}", click = edit)
                Setting("Ставка", "${job.hourly.nanos().price()}/ч", click = edit)
                Setting("Комиссия", "10%")
                Setting(
                    "Вы получите",
                    (job.hourly.nanos() - job.hourly.nanos() / 10).price() + "/ч",
                )
                Setting("Проверка камеры", if (job.grade > 0) "+${job.grade}%" else "") {
                    if (me.work == null) model.save(job, Page.CAMERA)
                    else model.navigate(Page.CAMERA)
                }
            }
            if (job.online)
                Text(
                    if (me.raw.getJSONObject("provider").optBoolean("visible")) "Вы на линии"
                    else "Вне выдачи · проверьте расписание",
                    color = Green,
                )
            Action(if (job.online) "Выйти с линии" else "Выйти на линию", enabled = !model.busy) {
                if (job.online) model.offline() else model.save(job.copy(online = true))
            }
        } else
            Column {
                Setting("Кошелёк", me.balance.price()) { model.navigate(Page.WALLET) }
                Setting("Язык команд", languages[me.lang].orEmpty()) { settings = true }
                Setting("Доступ ИИ-агентов") { model.navigate(Page.AGENTS) }
                Setting("Выйти") { model.signOut() }
            }
    }
    if (settings) {
        var name by remember { mutableStateOf(me.name) }
        var language by remember { mutableStateOf(me.lang) }
        Sheet("Настройки", { settings = false }) {
            Input("Псевдоним", name, max = 40) { name = it }
            Choice("Язык команд", language, languages) { language = it }
            ErrorText(model.error)
            Action("Сохранить", enabled = !model.busy && name.trim().length >= 2) {
                model.preferences(name, language) { settings = false }
            }
        }
    }
}

@Composable
fun WorkSettings(model: AppModel) {
    var job by remember { mutableStateOf(model.me?.work ?: Work(model.cities.first())) }
    var query by remember { mutableStateOf("") }
    val city = job.area ?: model.cities.firstOrNull { it.slug == job.city } ?: model.cities.first()
    val supplement = if (model.me?.work?.device == job.device) job.grade else 0
    val usd = city.base * (1 + supplement / 100.0)
    val rate =
        if (city.gramUsd > 0 && usd > 0) "%.2f".format(java.util.Locale.US, usd / city.gramUsd)
        else ""
    Stack {
        Header("Параметры работы", model::back)
        Choice("Город", job.city, (model.cities + city).associate { it.slug to it.name }) { slug ->
            val next = (model.cities + city).first { it.slug == slug }
            job = job.copy(city = slug, point = next.point, zone = next.zone, area = next)
        }
        Input("", query, placeholder = "Найти другой город") { value ->
            query = value
            model.places(value)
        }
        if (query.trim().length >= 2) {
            model.results.forEach { place ->
                Setting(place.title) {
                    model.task {
                        val next = model.region(place.point, place.city.slug)
                        job =
                            job.copy(
                                city = next.slug,
                                point = place.point,
                                zone = next.zone,
                                area = next,
                            )
                        query = ""
                        model.places("")
                    }
                }
            }
        }
        LocationControl(
            model.online,
            false,
            { position ->
                val p = Geo(position.latitude, position.longitude)
                model.task {
                    val nearest = model.region(p)
                    job =
                        job.copy(
                            point = p,
                            city = nearest.slug,
                            zone = nearest.zone,
                            area = nearest,
                        )
                    query = ""
                    model.places("")
                }
            },
            { model.error = it },
        )
        Small(job.point.label() + " · " + job.zone)
        Choice("Оборудование", job.device, devices) { job = job.copy(device = it) }
        Choice("Передвижение", job.move, transport) { job = job.copy(move = it) }
        Row(horizontalArrangement = Arrangement.spacedBy(9.dp)) {
            Choice(
                "Подключение",
                job.eta,
                (1..10).associateWith(::minutesText),
                Modifier.weight(1f),
            ) {
                job = job.copy(eta = it)
            }
            Choice(
                "Длительность",
                job.max,
                durations.associateWith(::minutesText),
                Modifier.weight(1f),
            ) {
                job = job.copy(max = it)
            }
        }
        Row(horizontalArrangement = Arrangement.spacedBy(9.dp)) {
            Choice(
                "Начало",
                job.from,
                (0..23).associateWith { "%02d:00".format(it) },
                Modifier.weight(1f),
            ) {
                job = job.copy(from = it)
            }
            Choice(
                "Окончание",
                job.to,
                (1..24).associateWith { "%02d:00".format(it) },
                Modifier.weight(1f),
            ) {
                job = job.copy(to = it)
            }
        }
        Input("Ставка, GRAM/ч", job.hourly, number = true) { job = job.copy(hourly = it) }
        if (usd > 0) {
            if (rate.isNotEmpty())
                TextButton(onClick = { job = job.copy(hourly = rate) }) {
                    Text("Рекомендовано $rate GRAM/ч")
                }
            Small(
                "ILOSTAT · ${city.country} · ${city.period} · %.2f USD/ч".format(usd) +
                    if (supplement > 0) " (+$supplement%)" else ""
            )
        }
        Setting("После комиссии 10%", (job.hourly.nanos() - job.hourly.nanos() / 10).price() + "/ч")
        Action(
            "Сохранить",
            enabled =
                !model.busy && job.hourly.nanos() in GRAM / 100..GRAM * 1000 && job.from != job.to,
        ) {
            model.save(job)
        }
    }
}

@Composable
fun CameraSettings(model: AppModel) {
    val ctx = LocalContext.current
    val sources = remember { cameraOptions(ctx) }
    var id by remember { mutableStateOf(model.cameraId) }
    var url by remember { mutableStateOf(model.streamUrl) }
    var running by remember { mutableStateOf(false) }
    var countdown by remember { mutableIntStateOf(0) }
    var stats by remember { mutableStateOf<JSONObject?>(null) }
    var result by remember { mutableIntStateOf(-1) }
    var issue by remember { mutableStateOf("") }
    Stack {
        Header("Проверка камеры", model::back)
        if (!running) {
            Choice("Источник видео", id, sources) { id = it }
            if (id == "rtsp")
                Input("Адрес потока", url, secret = true, placeholder = "rtsp://") { url = it }
        }
        if (running && model.online) {
            val camera = remember { MaskedCamera() }
            Capture(camera, id, url, Modifier.fillMaxWidth().aspectRatio(1.34f).clip(Rounded))
            LaunchedEffect(camera) {
                try {
                    val start = camera.now()
                    while (
                        camera.started == 0L &&
                            camera.error.isEmpty() &&
                            camera.now() - start < 18000
                    ) delay(200)
                    if (camera.started == 0L) throw IllegalStateException()
                    for (i in 5 downTo 1) {
                        countdown = i
                        delay(1000)
                        if (camera.error.isNotEmpty()) throw IllegalStateException()
                    }
                    val diagnostic = camera.metrics()
                    result = model.diagnostic(diagnostic)
                    stats = diagnostic
                    model.setCamera(id, if (id == "rtsp") url else "")
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    issue =
                        camera.error.ifBlank {
                            if (e is HttpFailure) e.message.orEmpty()
                            else "Проверьте доступ к источнику"
                        }
                } finally {
                    running = false
                    countdown = 0
                }
            }
        }
        stats?.let {
            Setting("Изображение", "${it.getInt("width")} × ${it.getInt("height")}")
            Setting("Частота", "%.1f кадр/с".format(it.getInt("frames") / it.getDouble("seconds")))
            Setting("Обработка", "%.0f мс".format(it.getDouble("latency_ms")))
            Setting("Надбавка к рекомендации", "+$result%")
        }
        ErrorText(issue)
        Action(
            if (running) if (countdown > 0) "Проверка · $countdown" else "Подключение"
            else "Начать проверку",
            enabled = !running && (id != "rtsp" || url.startsWith("rtsp://")),
        ) {
            issue = ""
            stats = null
            running = true
        }
        if (running) Action("Остановить", secondary = true) { running = false }
    }
}

@Composable
fun WalletScreen(model: AppModel) {
    val me = model.me ?: return
    val context = LocalContext.current
    LazyColumn(
        Modifier.fillMaxSize(),
        contentPadding = PaddingValues(18.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        item { Header("Кошелёк") }
        item {
            Column(
                Modifier.fillMaxWidth().background(Ink, Rounded).padding(22.dp),
                verticalArrangement = Arrangement.spacedBy(9.dp),
            ) {
                Text(
                    if (me.sandbox) "Тестовый баланс"
                    else if (me.raw.optString("network") == "mainnet") "TON Mainnet"
                    else "TON Testnet",
                    color = Color.White,
                )
                Text(
                    me.balance.price(9),
                    fontWeight = FontWeight.Bold,
                    color = Color.White,
                    fontSize = 28.sp,
                )
                Text("В резерве · ${me.held.price(9)}", color = Color.LightGray)
                Text("Заработано · ${me.earned.price(9)}", color = Color.LightGray)
            }
        }
        if (!me.sandbox)
            item {
                Action("Пополнение и вывод в TON Connect") {
                    context.startActivity(
                        Intent(Intent.ACTION_VIEW, (BuildConfig.BASE_URL + "/#wallet").toUri())
                    )
                }
            }
        item { Title("Операции") }
        items(model.wallet) { line ->
            val id = line.maybe("order_id")
            Row(
                Modifier.fillMaxWidth()
                    .clickable(enabled = id != null) { id?.let(model::enter) }
                    .padding(vertical = 9.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(Modifier.weight(1f)) {
                    Text(payments[line.getString("entry")].orEmpty(), fontWeight = FontWeight.Bold)
                    Small(localTime(epoch(line.getString("created_at"))))
                }
                Text(line.getLong("delta").price(9), fontWeight = FontWeight.SemiBold)
            }
            HorizontalDivider(color = Soft)
        }
    }
}

@Composable
fun AgentsScreen(model: AppModel) {
    var create by remember { mutableStateOf(false) }
    var revoke by remember { mutableStateOf<JSONObject?>(null) }
    Stack {
        Header("ИИ-агенты", model::back)
        Small("Адрес MCP")
        SelectionContainer { Text(model.remote, fontWeight = FontWeight.SemiBold) }
        for (agent in model.agents) {
            Column(
                Modifier.fillMaxWidth().background(Soft, Rounded).padding(15.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Title(agent.getString("name"))
                Text("${agent.getLong("used").price()} из ${agent.getLong("budget").price()}")
                Small("До " + localTime(epoch(agent.getString("expires_at"))))
                Small(
                    agent
                        .getJSONArray("scopes")
                        .words()
                        .mapNotNull { accessRights[it] }
                        .joinToString(" · ")
                )
                TextButton(onClick = { revoke = agent }) { Text("Отозвать доступ") }
            }
        }
        Action("Подключить агента") { create = true }
    }
    if (create && model.secret.isEmpty()) {
        var name by remember { mutableStateOf("") }
        var amount by remember { mutableStateOf("0") }
        var hours by remember { mutableIntStateOf(24) }
        var rights by remember { mutableStateOf(setOf("read")) }
        Sheet("Новый агент", { create = false }) {
            Input("Название", name, max = 80) { name = it }
            Input("Лимит, GRAM", amount, number = true) { amount = it }
            Choice(
                "Срок",
                hours,
                mapOf(1 to "Час", 24 to "Сутки", 168 to "Неделя", 720 to "30 дней"),
            ) {
                hours = it
            }
            Column {
                for ((id, title) in accessRights) Row(
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Checkbox(
                        id in rights,
                        { rights = if (it) rights + id else rights - id },
                        enabled = id != "read",
                    )
                    Text(title, fontSize = 14.sp)
                }
            }
            ErrorText(model.error)
            Action("Создать ключ", enabled = !model.busy && name.isNotBlank()) {
                model.issue(name, amount.nanos(), hours, rights)
            }
        }
    }
    if (model.secret.isNotEmpty()) {
        val close = {
            create = false
            model.secret = ""
        }
        Sheet("Ключ доступа", close) {
            Small("Скопируйте ключ до закрытия окна")
            SelectionContainer { Text(model.secret) }
            Action("Готово", click = close)
        }
    }
    revoke?.let { agent ->
        Sheet("Отозвать доступ?", { revoke = null }) {
            Text(agent.getString("name"))
            Action("Отозвать", danger = true) {
                model.revoke(agent.getString("id"))
                revoke = null
            }
        }
    }
}
