package com.munosapien.app

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.*
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.LifecycleStartEffect
import androidx.lifecycle.viewmodel.compose.viewModel

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        setContent {
            MaterialTheme(
                colorScheme =
                    lightColorScheme(
                        primary = Ink,
                        onPrimary = Color.White,
                        background = Color.White,
                        onBackground = Ink,
                        surface = Color.White,
                        onSurface = Ink,
                        surfaceContainer = Color.White,
                        secondary = Ink,
                        secondaryContainer = Soft,
                        onSecondaryContainer = Ink,
                        tertiary = Green,
                        error = Danger,
                    )
            ) {
                App(viewModel())
            }
        }
    }
}

@Composable
private fun App(model: AppModel) {
    LifecycleStartEffect(model) {
        model.foreground(true)
        onStopOrDispose { model.foreground(false) }
    }
    BackHandler(enabled = model.page != Page.HOME || model.login) { model.back() }
    val root = model.page in listOf(Page.HOME, Page.PROFILE, Page.ORDERS, Page.WALLET)
    Column(Modifier.fillMaxSize().background(Color.White).safeDrawingPadding().imePadding()) {
        if (model.busy)
            LinearProgressIndicator(Modifier.fillMaxWidth(), color = Ink, trackColor = Soft)
        if (model.error.isNotEmpty() && !model.login) {
            Row(
                Modifier.fillMaxWidth()
                    .background(Color(0xFFFFEFEF))
                    .padding(horizontal = 14.dp, vertical = 5.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(model.error, Modifier.weight(1f), fontSize = 14.sp, color = Danger)
                IconButton(onClick = { model.error = "" }) { Icon(Icons.Default.Close, "Закрыть") }
            }
        }
        Box(Modifier.weight(1f).fillMaxWidth()) {
            when {
                model.loading -> CircularProgressIndicator(Modifier.align(Alignment.Center))
                model.cities.isEmpty() ->
                    TextButton(
                        onClick = { model.initialize() },
                        modifier = Modifier.align(Alignment.Center),
                    ) {
                        Text("Повторить")
                    }
                else ->
                    when (model.page) {
                        Page.HOME -> HomeScreen(model)
                        Page.FIND -> FindScreen(model)
                        Page.CHECKOUT -> Checkout(model)
                        Page.ORDERS -> OrderList(model)
                        Page.PROFILE -> ProfileScreen(model)
                        Page.WORK -> WorkSettings(model)
                        Page.CAMERA -> CameraSettings(model)
                        Page.WALLET -> WalletScreen(model)
                        Page.AGENTS -> AgentsScreen(model)
                        Page.ROOM -> model.current?.let { key(it.id) { SessionScreen(model, it) } }
                    }
            }
        }
        if (root) {
            if (model.page != Page.ORDERS)
                model.currentRequest?.let { order ->
                    Row(
                        Modifier.fillMaxWidth()
                            .background(Ink)
                            .clickable { model.enter(order.id) }
                            .padding(15.dp),
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Box(Modifier.size(9.dp).background(Color(0xFF31D884), CircleShape))
                        Text(
                            if (!order.customer && order.status == "pending") "Новый заказ"
                            else "Текущий заказ",
                            Modifier.weight(1f),
                            color = Color.White,
                        )
                        Icon(Icons.AutoMirrored.Filled.ArrowForward, null, tint = Color.White)
                    }
                }
            HorizontalDivider(color = Soft)
            Row(Modifier.fillMaxWidth()) {
                val entries =
                    listOf(
                        Triple(Page.HOME, "Главная", Icons.Default.Home),
                        Triple(Page.ORDERS, "Заказы", Icons.AutoMirrored.Filled.List),
                        Triple(Page.WALLET, "Кошелёк", Icons.Default.AccountBox),
                        Triple(Page.PROFILE, "Профиль", Icons.Default.Person),
                    )
                entries.forEach { (target, title, icon) ->
                    val active = model.page == target
                    val tint = if (active) Ink else Muted
                    Column(
                        Modifier.weight(1f)
                            .clickable { model.navigate(target) }
                            .padding(vertical = 9.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                    ) {
                        Icon(icon, null, tint = tint, modifier = Modifier.size(25.dp))
                        Text(
                            title,
                            fontSize = 12.sp,
                            color = tint,
                            fontWeight = if (active) FontWeight.Bold else FontWeight.Medium,
                        )
                    }
                }
            }
        }
    }
    if (model.login) Login(model)
}

@Composable
private fun Login(model: AppModel) {
    var email by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    var name by remember { mutableStateOf("") }
    var create by remember { mutableStateOf(false) }
    Sheet(if (create) "Регистрация" else "Войти", model::dismissLogin) {
        if (create) Input("Псевдоним", name, max = 40) { name = it }
        Input("Электронная почта", email) { email = it }
        Input("Пароль", password, secret = true) { password = it }
        ErrorText(model.error)
        Action(if (create) "Создать аккаунт" else "Войти", enabled = !model.busy) {
            model.authenticate(email, password, name, create)
        }
        TextButton(
            onClick = {
                create = !create
                model.error = ""
            }
        ) {
            Text(if (create) "Уже есть аккаунт" else "Создать аккаунт")
        }
        if (model.sandbox) {
            Small("Тестовый вход")
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                listOf("demo" to "Заказчик", "host" to "Исполнитель").forEach { (user, title) ->
                    TextButton(
                        onClick = {
                            model.authenticate("$user@muno.test", "Tokyo-284-local!", "", false)
                        }
                    ) {
                        Text(title)
                    }
                }
            }
        }
    }
}
