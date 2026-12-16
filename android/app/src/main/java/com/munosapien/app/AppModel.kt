package com.munosapien.app

import android.app.Application
import android.net.Uri
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import okhttp3.WebSocket
import org.json.JSONArray
import org.json.JSONObject

enum class Page {
    HOME,
    FIND,
    CHECKOUT,
    ORDERS,
    WALLET,
    PROFILE,
    ROOM,
    AGENTS,
    WORK,
    CAMERA,
}

class AppModel(application: Application) : AndroidViewModel(application) {
    val secrets = SecretBox(application)
    val api = Api(secrets)
    var page by mutableStateOf(Page.HOME)
        private set

    var cities by mutableStateOf<List<City>>(emptyList())
    var results by mutableStateOf<List<Place>>(emptyList())
    var sandbox by mutableStateOf(false)
    var languagesAvailable by mutableStateOf(false)
    var maps by mutableStateOf(false)
    var me by mutableStateOf<Account?>(null)
    var catalog by mutableStateOf<Catalog?>(null)
    var login by mutableStateOf(false)
    var error by mutableStateOf("")
    var busy by mutableStateOf(false)
    var loading by mutableStateOf(true)
    var place by mutableStateOf<Place?>(null)
    var people by mutableStateOf<List<Person>>(emptyList())
    var selected by mutableStateOf<Person?>(null)
    var length by mutableIntStateOf(30)
    var radius by mutableIntStateOf(3000)
    var current by mutableStateOf<Order?>(null)
    var orders by mutableStateOf<List<Order>>(emptyList())
    var offers by mutableStateOf<List<Order>>(emptyList())
    var wallet by mutableStateOf<List<JSONObject>>(emptyList())
    var agents by mutableStateOf<List<JSONObject>>(emptyList())
    var secret by mutableStateOf("")
    var remote by mutableStateOf("")
    var providerMode by mutableStateOf(false)
    var online by mutableStateOf(false)
        private set

    var cameraId by mutableStateOf(secrets["cameraId"] ?: "rear")
    var streamUrl by mutableStateOf(secrets["stream"].orEmpty())
    private var websocket: WebSocket? = null
    private var refresh: Job? = null
    private var poll: Job? = null
    private var search: Job? = null
    private var peopleJob: Job? = null
    private var continuation: (() -> Unit)? = null
    private var generation = 0

    val currentRequest: Order?
        get() =
            orders.firstOrNull { !it.customer && it.status == "pending" }
                ?: orders.firstOrNull { !it.ended }

    init {
        initialize()
    }

    fun initialize() = task {
        loading = true
        try {
            val health = api.get("/health")
            sandbox = health.getString("mode") == "sandbox"
            languagesAvailable = health.optBoolean("free_text")
            maps = health.optBoolean("maps")
            cities = api.list("/cities").map(::City)
            catalog = Catalog(api.get("/catalog"))
            if (api.authorized) {
                try {
                    profile()
                    syncOrders()
                } catch (e: HttpFailure) {
                    if (e.status != 401) throw e
                    clearAccount()
                }
                providerMode = me?.work?.online == true
                listen()
            }
        } finally {
            loading = false
        }
    }

    private fun failed(e: Throwable) {
        if (e is CancellationException) throw e
        if (e is HttpFailure && e.status == 401 && me != null) {
            clearAccount()
            login = true
        }
        error =
            when (e) {
                is HttpFailure -> e.message ?: "Проверьте данные"
                is IllegalArgumentException -> e.message ?: "Проверьте данные"
                else -> "Нет связи с сервисом. Повторите попытку"
            }
    }

    fun task(action: suspend () -> Unit) {
        if (busy) return
        busy = true
        error = ""
        viewModelScope.launch {
            try {
                action()
            } catch (t: Exception) {
                failed(t)
            } finally {
                busy = false
            }
        }
    }

    private fun listen() {
        if (me == null || !online || websocket != null) return
        val version = generation
        websocket =
            api.listen(
                { delivery ->
                    viewModelScope.launch {
                        if (version != generation || !online) return@launch
                        val kind = delivery.optString("type")
                        if (kind == "message" && page == Page.ROOM) {
                            val changed = runCatching { current?.receive(delivery) }.getOrNull()
                            if (changed != null) {
                                current = changed
                                return@launch
                            }
                        }
                        if (kind == "availability") {
                            if (page == Page.FIND) find()
                            runCatching { cities = api.list("/cities").map(::City) }
                        } else {
                            refresh?.cancel()
                            refresh = viewModelScope.launch {
                                try {
                                    if (page == Page.ROOM) activeOrder()
                                    syncOrders()
                                    if (kind == "wallet") profile()
                                } catch (t: Exception) {
                                    failed(t)
                                }
                            }
                        }
                    }
                },
                {
                    viewModelScope.launch {
                        if (version == generation) websocket = null
                    }
                },
            )
    }

    fun foreground(value: Boolean) {
        online = value
        poll?.cancel()
        if (!value) {
            websocket?.cancel()
            websocket = null
            return
        }
        poll = viewModelScope.launch {
            var n = 0
            while (online) {
                if (me != null) {
                    try {
                        listen()
                        if (page == Page.ROOM) activeOrder()
                        if (n % 4 == 0) {
                            if (me?.work?.online == true) api.post("/provider/heartbeat")
                            profile()
                            syncOrders()
                        }
                    } catch (t: Exception) {
                        failed(t)
                    }
                }
                if (n % 5 == 0 && page == Page.FIND) find()
                n += 1
                delay(5000)
            }
        }
    }

    private suspend fun profile() {
        val version = generation
        val updated = Account(api.get("/me"))
        if (version == generation) me = updated
    }

    private suspend fun syncOrders() {
        val version = generation
        val response = api.get("/orders")
        if (version != generation) return
        orders = response.getJSONArray("orders").objects().map(::Order)
        offers = response.getJSONArray("offers").objects().map(::Order)
    }

    private suspend fun activeOrder() {
        val old = current ?: return
        val order = Order(api.get("/orders/${old.id}"))
        if (current?.id != old.id || page != Page.ROOM) return
        updateCurrent(order)
        if (old.status != order.status) profile()
    }

    private fun updateCurrent(order: Order) {
        val prev = current
        if (prev?.id == order.id && order.controlVersion < prev.controlVersion) return
        if (
            prev != null &&
                prev.id == order.id &&
                prev.status == order.status &&
                (prev.events.lastOrNull()?.seq ?: 0L) > (order.events.lastOrNull()?.seq ?: 0L)
        )
            return

        if (prev == null || prev.id != order.id || order.server >= prev.server) current = order
    }

    fun authenticate(email: String, password: String, alias: String, create: Boolean) = task {
        val auth = if (create) "register" else "login"
        val response =
            api.post(
                "/auth/$auth",
                json(
                    "email" to email.trim(),
                    "password" to password,
                    "alias" to alias,
                    "lang" to "ru",
                ),
            )
        api.login(response.getString("token"))
        generation++
        profile()
        providerMode = me?.work?.online == true
        syncOrders()
        listen()
        login = false
        continuation?.invoke()
        continuation = null
    }

    fun dismissLogin() {
        login = false
        continuation = null
        error = ""
    }

    fun requireLogin(next: () -> Unit) {
        if (me != null) {
            next()
            return
        }
        continuation = next
        login = true
    }

    fun signOut() = task {
        try {
            api.post("/auth/logout")
        } finally {
            clearAccount()
        }
    }

    private fun clearAccount() {
        generation++
        websocket?.cancel()
        websocket = null
        api.login(null)
        me = null
        providerMode = false
        orders = emptyList()
        offers = emptyList()
        agents = emptyList()
        wallet = emptyList()
        current = null
        selected = null
        secret = ""
        results = emptyList()
        page = Page.HOME
        setCamera("rear", "")
    }

    fun setCamera(id: String, url: String) {
        cameraId = id
        streamUrl = url
        secrets["cameraId"] = id
        secrets["stream"] = url
    }

    fun navigate(next: Page) {
        if (next != Page.HOME && next != Page.FIND && me == null) {
            requireLogin { navigate(next) }
            return
        }
        error = ""
        if (next != Page.ROOM) current = null
        if (next != Page.AGENTS) secret = ""
        page = next
        viewModelScope.launch {
            try {
                when (next) {
                    Page.HOME -> cities = api.list("/cities").map(::City)
                    Page.FIND -> find()
                    Page.ORDERS -> syncOrders()
                    Page.PROFILE -> profile()
                    Page.WALLET -> {
                        profile()
                        wallet = api.get("/wallet").getJSONArray("ledger").objects()
                    }
                    Page.AGENTS -> listAgents()
                    else -> Unit
                }
            } catch (t: Exception) {
                failed(t)
            }
        }
    }

    fun back() {
        if (login) {
            dismissLogin()
            return
        }
        navigate(
            when (page) {
                Page.WORK,
                Page.CAMERA,
                Page.AGENTS -> Page.PROFILE
                Page.ROOM -> Page.ORDERS
                Page.CHECKOUT -> Page.FIND
                else -> Page.HOME
            }
        )
    }

    suspend fun region(p: Geo, slug: String? = null): City {
        val city = slug?.let { "&city=" + Uri.encode(it) }.orEmpty()
        return City(api.get("/area?lat=${p.lat}&lon=${p.lon}" + city))
    }

    fun places(query: String) {
        search?.cancel()
        results = emptyList()
        if (query.trim().length < 2) return
        search = viewModelScope.launch {
            delay(350)
            try {
                results =
                    api.list("/places?q=${Uri.encode(query.trim())}")
                        .filterNot { it.has("slug") }
                        .map {
                            val point = Geo(it)
                            val city = it.optJSONObject("area")?.let(::City) ?: region(point)
                            Place(city, point, it.getString("name"))
                        }
            } catch (t: Exception) {
                failed(t)
            }
        }
    }

    fun choose(value: Place) {
        place = value
        selected = null
        people = emptyList()
        navigate(Page.FIND)
    }

    fun pin(p: Geo) = task { choose(Place(region(p), p, p.label())) }

    fun find() {
        val target = place?.point ?: return
        peopleJob?.cancel()
        peopleJob = viewModelScope.launch {
            try {
                val rows =
                    api.list(
                        "/providers?lat=${target.lat}&lon=${target.lon}&minutes=$length&radius=$radius"
                    )
                people = rows.map(::Person).filter { it.id != me?.id }
                selected = people.firstOrNull { it.id == selected?.id } ?: people.firstOrNull()
            } catch (t: Exception) {
                failed(t)
            }
        }
    }

    fun checkout(person: Person?) = requireLogin {
        selected = person
        navigate(Page.CHECKOUT)
    }

    fun reserve(key: String, video: Boolean, task: String, budget: Long, scheduled: String?) =
        task {
            val destination = requireNotNull(place)
            val payload =
                json(
                    "request_key" to key,
                    "provider" to selected?.id,
                    "eta" to selected?.eta,
                    "city" to destination.city.slug,
                    "lat" to destination.point.lat,
                    "lon" to destination.point.lon,
                    "label" to destination.title,
                    "kind" to if (video) "video" else "errand",
                    "minutes" to length,
                    "budget" to budget,
                    "task" to task,
                    "scheduled_at" to scheduled,
                )
            current = Order(api.post("/orders", payload))
            navigate(Page.ROOM)
            syncOrders()
            profile()
        }

    fun enter(id: String) = task {
        current = Order(api.get("/orders/$id"))
        navigate(Page.ROOM)
    }

    fun act(
        name: String,
        extra: JSONObject = json(),
        id: String? = current?.id,
        after: () -> Unit = {},
    ) {
        val order = id ?: return
        val data = extra.put("action", name)
        if (!data.has("request_key")) data.put("request_key", requestId())
        if (name == "command" && !data.has("issued_at")) {
            val context = current?.takeIf { it.id == order }?.commandContext() ?: return
            data.put("control_version", context.getLong("control_version"))
            data.put("issued_at", context.getString("issued_at"))
        }

        task {
            val result = try {
                Order(api.post("/orders/$order/actions", data))
            } catch (error: Exception) {
                if (error is CancellationException || name != "extend") throw error
                activeOrder()
                val refreshed = current
                if (refreshed?.id != order || refreshed.duration <= data.getInt("expected_duration")) throw error
                refreshed
            }
            if (current?.id == order || page == Page.ORDERS) {
                updateCurrent(result)
                if (page != Page.ROOM) navigate(Page.ROOM)
            }
            after()
            if (name !in listOf("command", "reply", "issue")) {
                syncOrders()
                profile()
            }
        }
    }

    fun stopMotion(id: String) {
        viewModelScope.launch {
            try {
                val result =
                    Order(
                        api.post(
                            "/orders/$id/actions",
                            json(
                                "action" to "command",
                                "code" to "STOP",
                                "request_key" to requestId(),
                            ),
                        )
                    )
                if (current?.id == id) updateCurrent(result)
            } catch (t: Exception) {
                failed(t)
            }
        }
    }

    fun emergency(id: String) {
        viewModelScope.launch {
            try {
                val result =
                    Order(
                        api.post(
                            "/orders/$id/actions",
                            json("action" to "emergency", "request_key" to requestId()),
                        )
                    )
                if (current?.id == id) updateCurrent(result)
                syncOrders()
                profile()
            } catch (t: Exception) {
                failed(t)
            }
        }
    }

    fun submit(path: String, fields: JSONObject, after: () -> Unit = {}) = task {
        val id = current?.id ?: return@task
        api.post("/orders/$id/$path", fields)
        after()
        activeOrder()
        profile()
    }

    fun preferences(name: String, lang: String, after: () -> Unit) = task {
        api.post("/me", json("alias" to name, "lang" to lang), "PATCH")
        profile()
        after()
    }

    fun save(work: Work, next: Page = Page.PROFILE) = task {
        api.post("/provider", work.body())
        profile()
        navigate(next)
    }

    fun offline() = task {
        api.post("/provider/offline")
        profile()
        syncOrders()
    }

    suspend fun diagnostic(measured: JSONObject): Int {
        val response = api.post("/provider/check", measured)
        profile()
        return response.getInt("quality")
    }

    private suspend fun listAgents() {
        val next = api.get("/access")
        remote = next.getString("url")
        agents = next.getJSONArray("agents").objects()
    }

    fun issue(name: String, limit: Long, hours: Int, rights: Set<String>) = task {
        val result =
            api.post(
                "/access",
                json(
                    "name" to name,
                    "scopes" to JSONArray(rights),
                    "budget" to limit,
                    "hours" to hours,
                ),
            )
        secret = result.getString("token")
        listAgents()
    }

    fun revoke(id: String) = task {
        api.post("/access/$id/revoke")
        listAgents()
    }

    override fun onCleared() {
        websocket?.cancel()
        api.close()
    }
}
