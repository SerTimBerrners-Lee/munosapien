package com.munosapien.app

import android.os.SystemClock
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.viewinterop.AndroidView
import io.livekit.android.ConnectOptions
import io.livekit.android.LiveKit
import io.livekit.android.events.RoomEvent
import io.livekit.android.events.collect
import io.livekit.android.renderer.TextureViewRenderer
import io.livekit.android.room.track.LocalVideoTrack
import io.livekit.android.room.track.LocalVideoTrackOptions
import io.livekit.android.room.track.VideoCaptureParameter
import io.livekit.android.room.track.VideoTrack
import io.livekit.android.room.track.video.BitmapFrameCapturer
import java.util.concurrent.atomic.AtomicLong
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import livekit.org.webrtc.VideoSink

@Composable
fun Stream(
    model: AppModel,
    order: Order,
    source: MaskedCamera?,
    modifier: Modifier,
    connected: (Boolean) -> Unit,
    failed: (String) -> Unit,
) {
    val context = LocalContext.current
    val viewer = order.customer
    val renderer = remember(order.id) { if (viewer) TextureViewRenderer(context) else null }
    val report by rememberUpdatedState(connected)
    val error by rememberUpdatedState(failed)
    Box(modifier.background(Color.Black)) {
        if (renderer != null) AndroidView(factory = { renderer }, modifier = Modifier.fillMaxSize())
        if (source != null) Capture(source, model.cameraId, model.streamUrl, Modifier.fillMaxSize())
    }

    LaunchedEffect(order.id, source) {
        val room = LiveKit.create(context.applicationContext)
        val seen = AtomicLong()
        var remote: VideoTrack? = null
        var local: LocalVideoTrack? = null
        var disconnected = false
        var ready = false
        var published = false
        var previous = false
        val sink = VideoSink { frame ->
            renderer?.onFrame(frame)
            seen.set(SystemClock.elapsedRealtime())
        }
        if (renderer != null) room.initVideoRenderer(renderer)
        val subscription =
            launch(start = CoroutineStart.UNDISPATCHED) {
                room.events.collect { event ->
                    when (event) {
                        is RoomEvent.TrackSubscribed -> {
                            val track = event.track as? VideoTrack
                            if (
                                viewer &&
                                    track != null &&
                                    event.participant.identity?.value == order.provider
                            ) {
                                remote?.removeRenderer(sink)
                                remote = track
                                track.addRenderer(sink)
                            }
                        }
                        is RoomEvent.TrackUnsubscribed ->
                            if (event.track == remote) {
                                remote?.removeRenderer(sink)
                                remote = null
                                seen.set(0)
                            }
                        is RoomEvent.Disconnected -> disconnected = true
                        is RoomEvent.Reconnecting -> ready = false
                        is RoomEvent.Reconnected -> ready = true
                        else -> Unit
                    }
                }
            }
        try {
            val info = model.api.post("/orders/${order.id}/video")
            var url = info.getString("url")
            if (BuildConfig.DEBUG && url.startsWith("ws://127.0.0.1:"))
                url = url.replace("127.0.0.1", "10.0.2.2")
            room.connect(url, info.getString("token"), ConnectOptions(autoSubscribe = viewer))
            ready = true
            if (!viewer && source != null) {
                val capture = BitmapFrameCapturer()
                val track =
                    room.localParticipant.createVideoTrack(
                        name = "masked",
                        capturer = capture,
                        options =
                            LocalVideoTrackOptions(
                                captureParams = VideoCaptureParameter(1280, 720, 24, false)
                            ),
                    )
                local = track
                track.startCapture()
                source.sink = capture
                while (source.last == 0L && source.error.isEmpty() && isActive) delay(100)
                if (source.error.isNotEmpty()) throw IllegalStateException()
                published = room.localParticipant.publishVideoTrack(track)
                if (!published) throw IllegalStateException()
            }
            while (isActive && !disconnected) {
                if (source != null && source.error.isNotEmpty()) throw IllegalStateException()
                val stamp = source?.last ?: seen.get()
                val active =
                    ready &&
                        (viewer || published) &&
                        stamp > 0 &&
                        SystemClock.elapsedRealtime() - stamp < 3000
                if (active != previous) {
                    report(active)
                    previous = active
                }
                delay(240)
            }
            if (disconnected) error("Подключитесь к эфиру ещё раз")
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            error(
                if (e is HttpFailure) e.message.orEmpty()
                else "Не удалось передать защищённое видео"
            )
        } finally {
            report(false)
            subscription.cancel()
            source?.sink = null
            remote?.removeRenderer(sink)
            local?.stop()
            room.disconnect()
            renderer?.release()
            room.release()
        }
    }
}
