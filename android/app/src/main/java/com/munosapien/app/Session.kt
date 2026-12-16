package com.munosapien.app

import android.graphics.BitmapFactory
import android.speech.tts.TextToSpeech
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.*
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil3.compose.AsyncImage
import java.util.Locale
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONObject

private enum class Popup {
    END,
    CANCEL,
    REPORT,
    EXTEND,
    TARGET,
    REQUEST,
    PREVIEW,
}

@Composable
private fun Bubble(text: String, mine: Boolean, issue: Boolean) {
    Row(
        Modifier.fillMaxWidth(),
        horizontalArrangement = if (mine) Arrangement.End else Arrangement.Start,
    ) {
        Text(
            text,
            Modifier.fillMaxWidth(.9f)
                .background(if (issue) Color(0xFFFFEDCD) else if (mine) Ink else Soft, Shape)
                .padding(12.dp),
            color = if (mine && !issue) Color.White else Ink,
            fontSize = 15.sp,
        )
    }
}

@Composable
private fun Commands(model: AppModel, o: Order, now: Long) {
    val me = model.me ?: return
    val catalog = model.catalog ?: return
    val ctx = LocalContext.current
    var voice by remember { mutableStateOf(true) }
    var issue by remember { mutableStateOf(false) }
    var draft by remember { mutableStateOf("") }
    var engine by remember { mutableStateOf<TextToSpeech?>(null) }
    var initialized by remember { mutableStateOf(false) }
    var spoken by remember { mutableLongStateOf(-1L) }
    var speechSession by remember { mutableIntStateOf(0) }
    var spokenIntent by remember { mutableStateOf<JSONObject?>(null) }
    val last =
        o.events.lastOrNull {
            it.category in listOf("command", "reply", "issue") && it.who != me.id
        }
    DisposableEffect(me.id) {
        val tts = TextToSpeech(ctx.applicationContext) { initialized = it == TextToSpeech.SUCCESS }
        engine = tts
        onDispose {
            tts.stop()
            tts.shutdown()
        }
    }
    LaunchedEffect(last?.seq, voice, initialized, last?.current(now)) {
        if (!voice || !initialized || last?.current(now) == false) {
            engine?.stop()
            return@LaunchedEffect
        }
        if (last != null && last.seq > spoken && last.current(now) && now - last.created < 6) {
            engine?.language = Locale.forLanguageTag(me.lang)
            engine?.speak(last.body, TextToSpeech.QUEUE_FLUSH, null, last.seq.toString())
            spoken = last.seq
        }
    }

    val blocked = listOf("BLOCKED", "UNSAFE", "UNAVAILABLE", "NO_FILM")
    val arrows = listOf("TURN_LEFT", "MOVE_FORWARD", "TURN_RIGHT", "MOVE_BACK", "STOP")
    fun action() = if (o.customer) "command" else if (issue) "issue" else "reply"
    fun send(code: String) {
        model.act(action(), json("code" to code)) { issue = false }
    }
    fun submit(value: String, context: JSONObject = json()) {
        if (value.isBlank() || model.busy) return
        draft = value
        model.act(action(), context.put("text", value)) {
            draft = ""
            issue = false
        }
    }
    if (o.customer && o.live) {
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
            val icons =
                listOf(
                    Icons.AutoMirrored.Filled.KeyboardArrowLeft,
                    Icons.Default.KeyboardArrowUp,
                    Icons.AutoMirrored.Filled.KeyboardArrowRight,
                    Icons.Default.KeyboardArrowDown,
                )
            for ((index, code) in arrows.withIndex()) {
                if (index == 4) {
                    IconButton(
                        onClick = {
                            speechSession++
                            model.stopMotion(o.id)
                        },
                        modifier =
                            Modifier.size(48.dp).background(Ink, CircleShape).semantics {
                                contentDescription = catalog.label(code, me.lang)
                            },
                    ) {
                        Box(Modifier.size(16.dp).background(Color.White, RoundedCornerShape(3.dp)))
                    }
                } else RoundIcon(icons[index], catalog.label(code, me.lang)) { send(code) }
            }
        }
    }
    val messages =
        o.events.filter {
            it.category in listOf("command", "reply", "issue") &&
                (it.who == me.id || it.current(now))
        }
    if (messages.isNotEmpty()) {
        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
            for (m in messages.takeLast(3)) Bubble(m.body, m.who == me.id, m.category == "issue")
        }
    }
    val choices =
        if (o.customer)
            catalog.questions + if (o.live) catalog.steps.filter { it !in arrows } else emptyList()
        else catalog.answers.filter { (it in blocked) == issue }
    Row(
        Modifier.horizontalScroll(rememberScrollState()),
        horizontalArrangement = Arrangement.spacedBy(7.dp),
    ) {
        for (code in choices) SuggestionChip(
            onClick = { send(code) },
            label = { Text(catalog.label(code, me.lang)) },
            enabled = !model.busy,
        )
    }
    if (!o.customer)
        Action(if (issue) "Вернуться к ответам" else "Не могу выполнить", secondary = true) {
            issue = !issue
        }
    Row(
        Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        key(speechSession, o.status, o.controlVersion) {
            Voice(me.lang, { model.error = it }, { submit(it, spokenIntent ?: json()) }) {
                spokenIntent = if (o.customer) o.commandContext() else null
            }
        }
        Input(
            "",
            draft,
            Modifier.weight(1f),
            placeholder = if (issue) "Причина отказа" else "Сообщение",
        ) {
            draft = it
        }
        RoundIcon(Icons.AutoMirrored.Filled.Send, "Отправить", Ink, Color.White) { submit(draft) }
    }
    TextButton(onClick = { voice = !voice }) {
        Text(if (voice) "Выключить озвучивание" else "Включить озвучивание")
    }
}

@Composable
fun SessionScreen(model: AppModel, o: Order) {
    if (o.ended) {
        Receipt(model, o)
        return
    }
    val now = o.now(timeNow())
    val started = o.live || o.status == "paused"
    val active = o.active
    val currentVideo = o.video && active
    val actual = o.video && !o.demo
    val arrived = now >= o.startAt
    var joined by remember { mutableStateOf(false) }
    var retry by remember { mutableIntStateOf(0) }
    var picture by remember { mutableStateOf(false) }
    var showMap by remember { mutableStateOf(false) }
    var fail by remember { mutableStateOf("") }
    var popup by remember { mutableStateOf<Popup?>(null) }
    var point by remember { mutableStateOf<Geo?>(null) }
    val close = {
        popup = null
        model.error = ""
    }
    val playing =
        actual &&
            active &&
            model.online &&
            arrived &&
            if (o.customer) o.status != "paused" || o.ready else joined
    val camera = if (playing && !o.customer) remember(retry) { MaskedCamera() } else null
    val scope = rememberCoroutineScope()
    val request = o.events.lastOrNull { it.code == "photo_request" && it.current(now) }
    val received =
        o.events.lastOrNull {
            o.live && it.code == "photo_ready" && it.expires != null && it.current(now)
        }
    LaunchedEffect(o.status) {
        if (o.status == "paused") joined = false
        if (!o.live && popup == Popup.REQUEST) popup = null
    }
    LaunchedEffect(o.live, picture, model.online) {
        if (o.live && model.online && (!actual || picture))
            while (true) {
                try {
                    if (!model.api.post("/orders/${o.id}/beat").optBoolean("active")) break
                } catch (t: CancellationException) {
                    throw t
                } catch (t: Exception) {
                    model.error = "Соединение прервано"
                }
                delay(6000)
            }
    }
    LaunchedEffect(picture, o.status) {
        if (picture && !o.customer && !o.ready && !o.live && !model.busy) model.act("ready")
    }
    val uses = o.used(now)
    val cost = quote(o.rate, uses)
    Column(Modifier.fillMaxSize()) {
        Box(Modifier.fillMaxWidth().weight(if (currentVideo) 1.1f else .85f).background(Ink)) {
            if (playing)
                key(retry) {
                    Stream(
                        model,
                        o,
                        camera,
                        Modifier.fillMaxSize(),
                        { picture = it },
                        { fail = it },
                    )
                }
            else if (o.demo && currentVideo) {
                val index = o.raw.optInt("demo_scene").coerceIn(0, 2)
                val suffix = if (o.slug == "tokyo") listOf("", "-b", "-c")[index] else ""
                AsyncImage(
                    BuildConfig.BASE_URL + "/cities/${o.slug}$suffix.webp",
                    "Демо",
                    Modifier.fillMaxSize(),
                    contentScale = ContentScale.Crop,
                )
            } else if (currentVideo) {
                Text(
                    if (o.status == "paused") "Эфир на паузе" else "Подключение",
                    Modifier.align(Alignment.Center),
                    color = Color.White,
                )
            }

            if (!currentVideo || showMap)
                WorldMap(
                    o.point,
                    Modifier.fillMaxSize(),
                    progress = o.progress?.let(::Geo),
                    pin = {
                        if (o.customer && active && o.status != "paused") {
                            point = it
                            popup = Popup.TARGET
                        }
                    },
                )

            Row(
                Modifier.fillMaxWidth().padding(13.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                RoundIcon(Icons.Default.Close, "К заказам", Color.White) { model.back() }
                val timer =
                    clockText(if (o.live) (o.duration - uses).toLong() else o.deadline - now)
                val label = if (o.demo && currentVideo) "Демо · фото" else o.targetName
                Text(
                    "$label  $timer",
                    Modifier.background(Ink, CircleShape).padding(10.dp),
                    color = Color.White,
                    fontWeight = FontWeight.Bold,
                    fontSize = 13.sp,
                    maxLines = 2,
                )
                Spacer(Modifier.weight(1f))
                if (currentVideo)
                    RoundIcon(
                        if (showMap) Icons.Default.PlayArrow else Icons.Default.Place,
                        "Карта",
                        Color.White,
                    ) {
                        showMap = !showMap
                    }
            }
            if (started)
                Row(
                    Modifier.align(Alignment.BottomCenter).padding(14.dp),
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    if (o.live)
                        Button(
                            onClick = { model.act("pause") },
                            enabled = !model.busy,
                            colors =
                                ButtonDefaults.buttonColors(
                                    containerColor = Color.White,
                                    contentColor = Ink,
                                ),
                        ) {
                            Text("Пауза")
                        }
                    Button(
                        onClick = { popup = Popup.END },
                        colors = ButtonDefaults.buttonColors(containerColor = Danger),
                    ) {
                        Text("Завершить")
                    }
                    if (o.live && o.customer && o.extensionMinutes.isNotEmpty())
                        RoundIcon(Icons.Default.Add, "Продлить", Color.White) {
                            popup = Popup.EXTEND
                        }
                    if (!o.customer)
                        RoundIcon(
                            Icons.Default.Warning,
                            "Экстренная остановка",
                            Danger,
                            Color.White,
                        ) {
                            joined = false
                            model.emergency(o.id)
                        }
                }
        }
        Column(
            Modifier.fillMaxWidth().weight(1f).verticalScroll(rememberScrollState()).padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(11.dp),
        ) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Title(o.other, modifier = Modifier.weight(1f))
                val shown = when {
                    !o.customer && !started -> "До " + (o.amount - o.amount / 10).price()
                    !started -> o.amount.price()
                    o.customer -> cost.price()
                    else -> (cost - cost / 10).price()
                }
                Text(shown, fontWeight = FontWeight.Bold)
            }
            Small(o.title + " · " + minutesText(o.duration / 60))
            if (!o.customer && !started) {
                Text(if (o.video) "Эфир с камерой" else "Поручение", fontWeight = FontWeight.Bold)
                if (o.invitation) Small("Подключение за ${o.raw.getInt("eta")} мин")
                else if (!o.ready) Small("Подключиться до " + localTime(o.deadline))
                Small("Доход после комиссии 10%")
            }
            if (!o.live || !o.customer) Text(o.task)
            if (o.delegated)
                Action("Взять управление", secondary = true, enabled = !model.busy) { model.act("take_over") }
            if (!arrived) Text("Начало " + localTime(o.startAt))
            o.progress?.let { fix ->
                val state = if (now - fix.optLong("at") > 45) "stale" else fix.optString("status")
                Small("${progressStates[state]} · ${fix.optInt("meters")} м")
            }
            if (!active) {
                if (!o.customer && o.status == "pending")
                    Action("Принять заказ", enabled = !model.busy) { model.act("accept") }
                Action(if (o.customer) "Отменить заказ" else "Отказаться", secondary = true) {
                    popup = Popup.CANCEL
                }
            } else {
                ErrorText(fail)
                if (fail.isNotEmpty() && actual)
                    Action("Переподключиться", secondary = true) {
                        joined = true
                        fail = ""
                        retry++
                    }
                if (arrived) {
                    if (!o.customer && actual && !joined)
                        Action("Подключить камеру") { joined = true }
                    if (!o.customer && !o.live && !o.ready && (!actual || picture))
                        Action(if (started && !o.customerPause) "Продолжить" else "Я готов", enabled = !model.busy) {
                            model.act("ready")
                        }
                    if (!o.customer && !o.live && o.ready) Small("Ждём подтверждения заказчика")
                    if (o.customer && !o.live && (o.customerPause || (currentVideo && (o.ready || o.demo)))) {
                        Action(
                            if (started) "Продолжить" else "Начать сеанс",
                            enabled = !model.busy && (!actual || picture),
                        ) {
                            model.act("start")
                        }
                    }
                }
                if (request != null && !o.customer && o.live)
                    Action("Запрошен снимок", secondary = true) { popup = Popup.REQUEST }
                if (received != null && o.customer)
                    Action("Открыть снимок", secondary = true) { popup = Popup.PREVIEW }
                Commands(model, o, now)
                if (!o.customer && o.status != "paused")
                    LocationControl(
                        model.online,
                        true,
                        { p ->
                            scope.launch {
                                try {
                                    model.api.post(
                                        "/orders/${o.id}/progress",
                                        json(
                                            "location_version" to o.raw.optLong("location_version"),
                                            "lat" to p.latitude,
                                            "lon" to p.longitude,
                                            "accuracy" to p.accuracy,
                                            "speed" to p.speed.takeIf { p.hasSpeed() },
                                        ),
                                    )
                                } catch (t: CancellationException) {
                                    throw t
                                } catch (t: Exception) {
                                    model.error = "Не удалось обновить позицию"
                                }
                            }
                        },
                        { model.error = it },
                        { model.act("unshare") },
                    )
                if (o.customer && o.live && !o.demo)
                    TextButton(
                        onClick = { model.submit("snapshot", json()) },
                        enabled = request == null,
                    ) {
                        Text(if (request != null) "Снимок запрошен" else "Запросить снимок")
                    }
                if (!started) TextButton(onClick = { popup = Popup.CANCEL }) { Text("Отмена") }
                if (!o.demo)
                    TextButton(onClick = { popup = Popup.REPORT }) {
                        Text("Сообщить о проблеме", color = Danger)
                    }
            }
        }
    }
    when (popup) {
        Popup.END ->
            Sheet("Завершить сеанс?", close) {
                Setting(clockText(uses.toLong()), cost.price(9))
                ErrorText(model.error)
                Action("Завершить", enabled = !model.busy, danger = true) {
                    model.act("finish", after = close)
                }
            }
        Popup.CANCEL -> {
            var reason by remember { mutableStateOf("Не могу подключиться") }
            Sheet(if (o.customer) "Отменить заказ?" else "Отказаться?", close) {
                if (o.customer) Setting("Возврат", o.amount.price())
                else
                    Choice(
                        "Причина",
                        reason,
                        listOf(
                                "Не могу подключиться",
                                "Недоступное место",
                                "Небезопасно",
                                "Другая причина",
                            )
                            .associateWith { it },
                    ) {
                        reason = it
                    }
                ErrorText(model.error)
                Action(
                    if (o.customer) "Отменить заказ" else "Отказаться",
                    enabled = !model.busy,
                    danger = true,
                ) {
                    model.act(
                        if (!o.customer && o.status == "pending") "decline" else "cancel",
                        json("text" to if (o.customer) "" else reason),
                        after = close,
                    )
                }
            }
        }
        Popup.REPORT -> Report(model, o, close)
        Popup.EXTEND -> {
            val choices = o.extensionMinutes
            val expected = remember { o.duration }
            var minutes by remember { mutableIntStateOf(choices.firstOrNull() ?: 15) }
            val key = remember(minutes) { requestId() }
            LaunchedEffect(o.duration, o.live) {
                if (expected != o.duration || !o.live) close()
            }
            Sheet("Продлить сеанс", close) {
                if (choices.isNotEmpty()) Segments(choices, minutes, ::minutesText) {
                    if (!model.busy) minutes = it
                }
                if (minutes in choices && expected == o.duration) {
                    val amount = o.extra(minutes)
                    ErrorText(model.error)
                    Action("Продлить за " + amount.price(), enabled = !model.busy) {
                        model.act(
                            "extend",
                            json(
                                "amount" to amount, "minutes" to minutes,
                                "expected_duration" to expected, "request_key" to key,
                            ),
                            after = close,
                        )
                    }
                } else {
                    Small("Выбранное время уже недоступно")
                }
            }
        }
        Popup.TARGET ->
            Sheet("Изменить точку?", close) {
                point?.let { p ->
                    Text(p.label())
                    ErrorText(model.error)
                    Action("Направить к точке", enabled = !model.busy) {
                        model.act(
                            "destination",
                            json("lat" to p.lat, "lon" to p.lon),
                            after = close,
                        )
                    }
                }
            }
        Popup.REQUEST ->
            Sheet("Поделиться снимком?", close) {
                val source =
                    if (o.video) camera else if (model.online) remember { MaskedCamera() } else null
                if (!o.video && source != null)
                    Capture(
                        source,
                        model.cameraId,
                        model.streamUrl,
                        Modifier.fillMaxWidth().aspectRatio(1.33f),
                    )
                Small("Доступ на 3 минуты")
                ErrorText(model.error)
                Action(
                    "Отправить кадр",
                    enabled = source?.preview != null && request != null && !model.busy,
                ) {
                    if (source != null)
                        model.task {
                            model.api.share(o.id, source.jpeg())
                            close()
                        }
                }
            }
        Popup.PREVIEW ->
            Sheet("Снимок", close) {
                var bitmap by remember { mutableStateOf<android.graphics.Bitmap?>(null) }
                var message by remember { mutableStateOf("") }
                LaunchedEffect(received?.seq) {
                    if (received == null) {
                        close()
                        return@LaunchedEffect
                    }
                    try {
                        val bytes = model.api.frame(o.id)
                        bitmap = BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
                    } catch (e: Exception) {
                        message = "Снимок больше недоступен"
                    }
                }
                ErrorText(message)
                bitmap?.let {
                    Image(
                        it.asImageBitmap(),
                        "Снимок",
                        Modifier.fillMaxWidth().heightIn(max = 450.dp),
                        contentScale = ContentScale.Fit,
                    )
                }
            }
        null -> Unit
    }
}
