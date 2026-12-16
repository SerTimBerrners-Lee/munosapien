package com.munosapien.app

import android.Manifest
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.lifecycle.compose.LifecycleStartEffect
import java.time.Instant
import kotlinx.coroutines.delay

val Ink = Color(0xFF0D0D0D)
val Soft = Color(0xFFF1F1F1)
val Muted = Color(0xFF626262)
val Danger = Color(0xFFB72236)
val Green = Color(0xFF067B49)
val Rounded = RoundedCornerShape(15.dp)
val Shape = RoundedCornerShape(12.dp)

@Composable
fun timeNow(interval: Long = 1000): Long {
    var now by remember { mutableLongStateOf(Instant.now().epochSecond) }
    LaunchedEffect(interval) {
        while (true) {
            delay(interval)
            now = Instant.now().epochSecond
        }
    }
    return now
}

@Composable
fun Title(value: String, modifier: Modifier = Modifier, large: Boolean = false) {
    Text(
        value,
        modifier,
        color = Ink,
        fontSize = if (large) 31.sp else 23.sp,
        lineHeight = if (large) 36.sp else 28.sp,
        fontWeight = FontWeight.ExtraBold,
        letterSpacing = if (large) (-1.4).sp else (-.8).sp,
    )
}

@Composable
fun Small(value: String, modifier: Modifier = Modifier) {
    Text(value, modifier, fontSize = 14.sp, color = Muted, lineHeight = 19.sp)
}

@Composable
fun RoundIcon(
    icon: ImageVector,
    label: String,
    color: Color = Soft,
    tint: Color = Ink,
    onClick: () -> Unit,
) {
    IconButton(
        onClick = onClick,
        modifier = Modifier.size(44.dp).clip(CircleShape).background(color),
    ) {
        Icon(icon, label, tint = tint, modifier = Modifier.size(23.dp))
    }
}

@Composable
fun Header(value: String, back: (() -> Unit)? = null, right: @Composable RowScope.() -> Unit = {}) {
    Row(
        Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (back != null) RoundIcon(Icons.AutoMirrored.Filled.ArrowBack, "Назад", onClick = back)
        Title(value, Modifier.weight(1f), large = back == null)
        right()
    }
}

@Composable
fun Action(
    label: String,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    secondary: Boolean = false,
    danger: Boolean = false,
    click: () -> Unit,
) {
    Button(
        onClick = click,
        modifier = modifier.fillMaxWidth().heightIn(min = 52.dp),
        enabled = enabled,
        shape = Shape,
        contentPadding = PaddingValues(12.dp),
        colors =
            ButtonDefaults.buttonColors(
                containerColor = if (danger) Danger else if (secondary) Soft else Ink,
                contentColor = if (secondary && !danger) Ink else Color.White,
            ),
    ) {
        Text(label, fontWeight = FontWeight.Bold, fontSize = 16.sp, letterSpacing = (-.4).sp)
    }
}

@Composable
fun Input(
    label: String,
    value: String,
    modifier: Modifier = Modifier,
    secret: Boolean = false,
    number: Boolean = false,
    multi: Boolean = false,
    placeholder: String = "",
    max: Int = 650,
    update: (String) -> Unit,
) {
    Column(modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        if (label.isNotBlank()) Text(label, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
        BasicTextField(
            value = value,
            onValueChange = { if (it.length <= max) update(it) },
            modifier = Modifier.fillMaxWidth().clip(Shape).background(Soft).padding(14.dp),
            singleLine = !multi,
            minLines = if (multi) 2 else 1,
            textStyle = TextStyle(color = Ink, fontSize = 16.sp, lineHeight = 21.sp),
            cursorBrush = SolidColor(Ink),
            visualTransformation =
                if (secret) PasswordVisualTransformation() else VisualTransformation.None,
            keyboardOptions =
                KeyboardOptions(
                    keyboardType =
                        if (number) KeyboardType.Decimal
                        else if (secret) KeyboardType.Password else KeyboardType.Text
                ),
            decorationBox = { field ->
                Box {
                    if (value.isEmpty()) Text(placeholder, color = Muted, fontSize = 16.sp)
                    field()
                }
            },
        )
    }
}

@Composable
fun Setting(
    title: String,
    value: String = "",
    click: (() -> Unit)? = null,
) {
    Column(Modifier.fillMaxWidth()) {
        Row(
            Modifier.fillMaxWidth()
                .then(if (click != null) Modifier.clickable(onClick = click) else Modifier)
                .heightIn(min = 55.dp)
                .padding(vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Text(
                title,
                Modifier.weight(1f),
                fontSize = 16.sp,
                fontWeight = FontWeight.SemiBold,
                letterSpacing = (-.3).sp,
            )
            if (value.isNotEmpty())
                Text(value, fontSize = 15.sp, color = Ink, fontWeight = FontWeight.Medium)
            if (click != null)
                Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, null, Modifier.size(20.dp))
        }
        HorizontalDivider(color = Soft)
    }
}

@Composable
fun <T> Segments(options: List<T>, selected: T, text: (T) -> String, select: (T) -> Unit) {
    Row(Modifier.fillMaxWidth().clip(Rounded).background(Soft)) {
        options.forEach { item ->
            Box(
                Modifier.weight(1f)
                    .clip(Rounded)
                    .background(if (selected == item) Ink else Soft)
                    .clickable { select(item) }
                    .heightIn(min = 44.dp)
                    .padding(4.dp),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    text(item),
                    color = if (selected == item) Color.White else Ink,
                    fontWeight = FontWeight.SemiBold,
                    fontSize = 14.sp,
                    letterSpacing = (-.3).sp,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
    }
}

@Composable
fun <T> Choice(
    label: String,
    value: T,
    choices: Map<T, String>,
    modifier: Modifier = Modifier,
    set: (T) -> Unit,
) {
    var expanded by remember { mutableStateOf(false) }
    Column(modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        if (label.isNotEmpty()) Text(label, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
        Box {
            Row(
                Modifier.fillMaxWidth()
                    .clip(Shape)
                    .background(Soft)
                    .clickable { expanded = true }
                    .heightIn(min = 48.dp)
                    .padding(horizontal = 12.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(choices[value] ?: "Выбрать", Modifier.weight(1f), fontSize = 15.sp)
                Icon(Icons.Default.KeyboardArrowDown, null)
            }
            DropdownMenu(
                expanded = expanded,
                onDismissRequest = { expanded = false },
                modifier = Modifier.heightIn(max = 330.dp),
                containerColor = Color.White,
            ) {
                choices.forEach { (key, name) ->
                    DropdownMenuItem(
                        text = { Text(name) },
                        onClick = {
                            set(key)
                            expanded = false
                        },
                    )
                }
            }
        }
    }
}

@Composable
fun Stack(modifier: Modifier = Modifier, body: @Composable ColumnScope.() -> Unit) {
    Column(
        modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(18.dp),
        verticalArrangement = Arrangement.spacedBy(15.dp),
        content = body,
    )
}

@Composable
fun Sheet(title: String, close: () -> Unit, body: @Composable ColumnScope.() -> Unit) {
    Dialog(onDismissRequest = close) {
        Surface(shape = RoundedCornerShape(22.dp), color = Color.White) {
            Column(
                Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(18.dp),
                verticalArrangement = Arrangement.spacedBy(14.dp),
            ) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Title(title, modifier = Modifier.weight(1f))
                    RoundIcon(Icons.Default.Close, "Закрыть", onClick = close)
                }
                body()
            }
        }
    }
}

@Composable
fun ErrorText(message: String) {
    if (message.isNotBlank()) Text(message, color = Danger, fontSize = 14.sp)
}

@Composable
fun Voice(lang: String, onFailure: (String) -> Unit, onText: (String) -> Unit, onStart: () -> Unit = {}) {
    val context = LocalContext.current
    val report by rememberUpdatedState(onFailure)
    val deliver by rememberUpdatedState(onText)
    var session by remember { mutableStateOf<SpeechRecognizer?>(null) }
    var visible by remember { mutableStateOf(false) }

    fun cancel() {
        val previous = session
        session = null
        previous?.cancel()
        previous?.destroy()
    }

    LifecycleStartEffect(lang) {
        visible = true
        onStopOrDispose {
            visible = false
            cancel()
        }
    }
    LaunchedEffect(session) {
        if (session != null) {
            delay(16000)
            cancel()
            report("Голосовой ввод завершён по таймеру")
        }
    }

    val permission =
        rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
            if (!granted) {
                report("Нет доступа к микрофону")
            } else if (visible && session == null) {
                runCatching {
                    val recognizer =
                        if (
                            Build.VERSION.SDK_INT >= 31 &&
                                SpeechRecognizer.isOnDeviceRecognitionAvailable(context)
                        )
                            SpeechRecognizer.createOnDeviceSpeechRecognizer(context)
                        else SpeechRecognizer.createSpeechRecognizer(context)
                    onStart()
                    session = recognizer
                    recognizer.setRecognitionListener(
                        object : RecognitionListener {
                            override fun onResults(results: Bundle?) {
                                if (recognizer !== session) return
                                val text =
                                    results
                                        ?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                                        ?.firstOrNull()
                                        ?.trim()
                                cancel()
                                if (text.isNullOrBlank()) report("Не удалось распознать речь")
                                else deliver(text)
                            }

                            override fun onError(error: Int) {
                                if (recognizer !== session) return
                                cancel()
                                report(
                                    when (error) {
                                        SpeechRecognizer.ERROR_SPEECH_TIMEOUT,
                                        SpeechRecognizer.ERROR_NO_MATCH -> "Повторите фразу"
                                        SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS ->
                                            "Нет доступа к микрофону"
                                        SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE,
                                        SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED ->
                                            "Установите язык распознавания в настройках устройства"
                                        else -> "Голосовой ввод недоступен"
                                    }
                                )
                            }

                            override fun onReadyForSpeech(params: Bundle?) = Unit

                            override fun onBeginningOfSpeech() = Unit

                            override fun onRmsChanged(rmsdB: Float) = Unit

                            override fun onBufferReceived(buffer: ByteArray?) = Unit

                            override fun onEndOfSpeech() = Unit

                            override fun onPartialResults(partialResults: Bundle?) = Unit

                            override fun onEvent(eventType: Int, params: Bundle?) = Unit
                        }
                    )
                    // Only complete phrases go to the server. Interim transcripts
                    // can omit negations and change the action's meaning.
                    val request =
                        Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
                            .putExtra(
                                RecognizerIntent.EXTRA_LANGUAGE_MODEL,
                                RecognizerIntent.LANGUAGE_MODEL_FREE_FORM,
                            )
                            .putExtra(RecognizerIntent.EXTRA_LANGUAGE, lang)
                            .putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, false)
                            .putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
                            .putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true)
                    recognizer.startListening(request)
                }
                    .onFailure {
                        cancel()
                        report("Голосовой ввод недоступен")
                    }
            }
        }

    val recording = session != null
    IconButton(
        modifier =
            Modifier.size(44.dp).semantics {
                contentDescription = if (recording) "Отменить запись" else "Голосовой ввод"
            },
        onClick = {
            if (recording) cancel() else permission.launch(Manifest.permission.RECORD_AUDIO)
        },
    ) {
        if (recording) {
            Box(Modifier.size(18.dp).background(Danger, RoundedCornerShape(4.dp)))
            return@IconButton
        }
        Canvas(Modifier.size(22.dp)) {
            val w = size.width
            val h = size.height
            drawRoundRect(
                Ink,
                Offset(.34f * w, 0f),
                Size(.32f * w, .62f * h),
                androidx.compose.ui.geometry.CornerRadius(.2f * w, .2f * w),
            )
            drawArc(
                Ink,
                0f,
                180f,
                false,
                Offset(.19f * w, .14f * h),
                Size(.62f * w, .62f * h),
                style = Stroke(.1f * w),
            )
            drawLine(Ink, Offset(w / 2, .77f * h), Offset(w / 2, h), .1f * w)
        }
    }
}
