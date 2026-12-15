@file:Suppress("DEPRECATION")

package com.munosapien.app

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Typeface
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.os.Bundle
import android.os.Looper
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.content.ContextCompat
import androidx.core.graphics.createBitmap
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.compose.LocalLifecycleOwner
import kotlinx.coroutines.delay
import org.maplibre.android.MapLibre
import org.maplibre.android.annotations.Icon
import org.maplibre.android.annotations.IconFactory
import org.maplibre.android.annotations.MarkerOptions
import org.maplibre.android.annotations.PolylineOptions
import org.maplibre.android.camera.CameraUpdateFactory
import org.maplibre.android.geometry.LatLng
import org.maplibre.android.maps.MapLibreMap
import org.maplibre.android.maps.MapView

private fun Geo.coord() = LatLng(lat, lon)

private fun icon(context: Context, label: String, chosen: Boolean): Icon {
    val density = context.resources.displayMetrics.density
    val bitmap = createBitmap((64 * density).toInt(), (66 * density).toInt())
    val canvas = Canvas(bitmap)
    canvas.scale(density, density)
    val paint = Paint(Paint.ANTI_ALIAS_FLAG)
    paint.color = Color.argb(35, 0, 0, 0)
    canvas.drawCircle(32f, 24f, 22f, paint)
    paint.color = Color.WHITE
    canvas.drawCircle(32f, 22f, 21f, paint)
    paint.color = if (chosen) Color.BLACK else Color.WHITE
    canvas.drawCircle(32f, 22f, 18f, paint)
    paint.color = if (chosen) Color.WHITE else Color.BLACK
    if (label == "•") {
        canvas.drawCircle(32f, 22f, 8f, paint)
    } else {
        canvas.drawCircle(34f, 13f, 2.7f, paint)
        paint.strokeWidth = 3f
        paint.strokeCap = Paint.Cap.ROUND
        canvas.drawLines(
            floatArrayOf(
                32f,
                18f,
                30f,
                25f,
                32f,
                18f,
                27f,
                20f,
                27f,
                20f,
                25f,
                24f,
                32f,
                18f,
                36f,
                22f,
                36f,
                22f,
                40f,
                22f,
                30f,
                25f,
                35f,
                28f,
                35f,
                28f,
                36f,
                34f,
                30f,
                25f,
                28f,
                30f,
                28f,
                30f,
                24f,
                34f,
            ),
            paint,
        )
        paint.color = if (chosen) Color.BLACK else Color.WHITE
        canvas.drawRoundRect(7f, 39f, 57f, 58f, 9f, 9f, paint)
        paint.color = if (chosen) Color.WHITE else Color.BLACK
        paint.textSize = 11f
        paint.typeface = Typeface.DEFAULT_BOLD
        paint.textAlign = Paint.Align.CENTER
        canvas.drawText(label, 32f, 52f, paint)
    }
    return IconFactory.getInstance(context).fromBitmap(bitmap)
}

@Composable
fun WorldMap(
    center: Geo,
    modifier: Modifier,
    people: List<Person> = emptyList(),
    chosen: String? = null,
    progress: Geo? = null,
    select: (Person) -> Unit = {},
    pin: (Geo) -> Unit = {},
    error: () -> Unit = {},
) {
    val context = LocalContext.current
    val owner = LocalLifecycleOwner.current
    val view =
        remember(context) {
            MapLibre.getInstance(context)
            MapView(context).apply { onCreate(null) }
        }
    val onSelect by rememberUpdatedState(select)
    val onTap by rememberUpdatedState(pin)
    val onError by rememberUpdatedState(error)
    val list by rememberUpdatedState(people)
    var map by remember(view) { mutableStateOf<MapLibreMap?>(null) }
    AndroidView(factory = { view }, modifier = modifier)
    DisposableEffect(view, owner) {
        var destroyed = false
        val life =
            object : DefaultLifecycleObserver {
                override fun onStart(owner: LifecycleOwner) = view.onStart()

                override fun onResume(owner: LifecycleOwner) = view.onResume()

                override fun onPause(owner: LifecycleOwner) = view.onPause()

                override fun onStop(owner: LifecycleOwner) = view.onStop()
            }
        owner.lifecycle.addObserver(life)
        view.addOnDidFailLoadingMapListener { if (!destroyed) onError() }
        view.getMapAsync { m ->
            if (!destroyed) {
                m.uiSettings.isRotateGesturesEnabled = false
                m.uiSettings.isTiltGesturesEnabled = false
                m.addOnMapClickListener { p ->
                    onTap(Geo(p.latitude, p.longitude))
                    true
                }
                m.setOnMarkerClickListener { marker ->
                    list.firstOrNull { it.id == marker.title }?.let(onSelect)
                    true
                }
                m.setStyle("https://tiles.openfreemap.org/styles/positron") {
                    if (!destroyed) map = m
                }
            }
        }
        onDispose {
            destroyed = true
            owner.lifecycle.removeObserver(life)
            view.onPause()
            view.onStop()
            view.onDestroy()
        }
    }
    LaunchedEffect(map, center) {
        map?.moveCamera(CameraUpdateFactory.newLatLngZoom(center.coord(), 14.6))
    }
    val markers = people.map { Triple(it.id, it.point, it.eta) }
    LaunchedEffect(map, center, markers, chosen, progress) {
        val m = map ?: return@LaunchedEffect
        m.clear()
        if (progress != null) {
            m.addPolyline(
                PolylineOptions().add(center.coord(), progress.coord()).color(Color.BLACK).width(2f)
            )
            m.addMarker(
                MarkerOptions().position(progress.coord()).icon(icon(context, "Сейчас", true))
            )
        }
        m.addMarker(MarkerOptions().position(center.coord()).icon(icon(context, "•", true)))
        markers.forEach { (id, pos, eta) ->
            m.addMarker(
                MarkerOptions()
                    .position(pos.coord())
                    .title(id)
                    .icon(icon(context, "$eta мин", id == chosen))
            )
        }
    }
}

@SuppressLint("MissingPermission")
@Composable
fun LocationControl(
    enabled: Boolean,
    repeat: Boolean,
    receive: (Location) -> Unit,
    error: (String) -> Unit,
    stopped: () -> Unit = {},
) {
    val ctx = LocalContext.current
    var watching by remember { mutableStateOf(false) }
    val report by rememberUpdatedState(receive)
    val warn by rememberUpdatedState(error)
    val permissions =
        rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {
            result ->
            if (result.values.any { it }) watching = true else warn("Нет разрешения на геопозицию")
        }

    TextButton(
        onClick = {
            if (watching) {
                watching = false
                stopped()
            } else if (
                ContextCompat.checkSelfPermission(ctx, Manifest.permission.ACCESS_FINE_LOCATION) ==
                    PackageManager.PERMISSION_GRANTED
            )
                watching = true
            else
                permissions.launch(
                    arrayOf(
                        Manifest.permission.ACCESS_COARSE_LOCATION,
                        Manifest.permission.ACCESS_FINE_LOCATION,
                    )
                )
        }
    ) {
        Text(
            if (watching) "Остановить геолокацию"
            else if (repeat) "Поделиться позицией" else "Моё местоположение"
        )
    }
    if (!enabled || !watching) return
    val manager = remember { ctx.getSystemService(LocationManager::class.java) }
    var first by remember { mutableStateOf(true) }
    LaunchedEffect(watching, first) {
        if (first) {
            delay(18000)
            if (first) {
                watching = false
                warn("Не удалось определить местоположение")
            }
        }
    }
    DisposableEffect(manager) {
        var last = 0L
        val listener =
            object : LocationListener {
                override fun onLocationChanged(p: Location) {
                    val now = android.os.SystemClock.elapsedRealtime()
                    if (!watching || p.accuracy > 200 || now - last < 4000) return
                    first = false
                    last = now
                    report(p)
                    if (!repeat) watching = false
                }

                override fun onProviderEnabled(provider: String) = Unit

                override fun onProviderDisabled(provider: String) = Unit

                override fun onStatusChanged(provider: String, status: Int, extras: Bundle?) = Unit
            }
        val providers =
            listOf(LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER).filter {
                manager.isProviderEnabled(it)
            }
        val count = providers.count {
            runCatching {
                manager.requestLocationUpdates(it, 5000, 0f, listener, Looper.getMainLooper())
            }
                .isSuccess
        }
        if (count == 0) {
            watching = false
            warn("Включите геолокацию")
        }
        onDispose { manager.removeUpdates(listener) }
    }
}
