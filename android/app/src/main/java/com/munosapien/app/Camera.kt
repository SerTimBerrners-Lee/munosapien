package com.munosapien.app

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Rect
import android.graphics.SurfaceTexture
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraManager
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Size
import android.view.Surface
import android.view.TextureView
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.camera.camera2.interop.Camera2CameraInfo
import androidx.camera.camera2.interop.ExperimentalCamera2Interop
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageProxy
import androidx.camera.core.resolutionselector.ResolutionSelector
import androidx.camera.core.resolutionselector.ResolutionStrategy
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.Button
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.content.ContextCompat
import androidx.core.graphics.scale
import androidx.core.graphics.withClip
import androidx.core.net.toUri
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.VideoSize
import androidx.media3.exoplayer.ExoPlayer
import com.google.android.gms.tasks.Tasks
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.face.FaceDetection
import com.google.mlkit.vision.face.FaceDetectorOptions
import io.livekit.android.room.track.video.BitmapFrameCapturer
import java.io.ByteArrayOutputStream
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.max
import kotlin.math.roundToInt
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext

fun cameraOptions(context: Context): Map<String, String> = buildMap {
    put("rear", "Основная камера")
    val manager = context.getSystemService(CameraManager::class.java)
    runCatching {
        for (id in manager.cameraIdList) {
            val name =
                when (manager.getCameraCharacteristics(id).get(CameraCharacteristics.LENS_FACING)) {
                    CameraCharacteristics.LENS_FACING_FRONT -> "Фронтальная"
                    CameraCharacteristics.LENS_FACING_EXTERNAL -> "Внешняя камера"
                    else -> "Задняя камера"
                }
            put(id, "$name · $id")
        }
    }
    put("rtsp", "Сетевой поток RTSP")
}

private data class Mask(val bounds: Rect, val since: Long)

// The only bitmap that can leave this pipeline is a copy with all detected faces masked.
class MaskedCamera {
    private val worker = Executors.newSingleThreadExecutor()
    private val ui = Handler(Looper.getMainLooper())
    private val processing = AtomicBoolean(false)
    private val disposed = AtomicBoolean(false)
    private val failed = AtomicBoolean(false)
    private val detector =
        FaceDetection.getClient(
            FaceDetectorOptions.Builder()
                .setPerformanceMode(FaceDetectorOptions.PERFORMANCE_MODE_FAST)
                .setMinFaceSize(0.06f)
                .build()
        )
    private val masks = mutableListOf<Mask>()
    private val paint = Paint(Paint.FILTER_BITMAP_FLAG)
    private var width = 0
    private var height = 0
    private var dropped = 0
    private var frames = 0
    private var took = 0L
    var started = 0L
        private set

    var preview by mutableStateOf<Bitmap?>(null)
        private set

    var error by mutableStateOf("")
        private set

    @Volatile
    var last = 0L
        private set

    @Volatile var sink: BitmapFrameCapturer? = null
    private var lastPreview = 0L

    fun now(): Long = SystemClock.elapsedRealtime()

    fun fail(message: String) {
        if (disposed.get() || !failed.compareAndSet(false, true)) return
        sink = null
        last = 0
        ui.post {
            error = message
            preview = null
        }
    }

    private fun mask(raw: Bitmap, rotation: Int) {
        if (disposed.get() || failed.get()) return
        val stamp = now()
        val scale = minOf(1f, 1920f / max(raw.width, raw.height))
        val transform =
            Matrix().apply {
                postScale(scale, scale)
                postRotate(rotation.toFloat())
            }
        val upright = Bitmap.createBitmap(raw, 0, 0, raw.width, raw.height, transform, true)
        val faces =
            Tasks.await(detector.process(InputImage.fromBitmap(upright, 0)), 3, TimeUnit.SECONDS)
        if (disposed.get() || failed.get()) return
        val safe = upright.copy(Bitmap.Config.ARGB_8888, true)
        if (width != safe.width || height != safe.height) masks.clear()
        width = safe.width
        height = safe.height
        masks.removeAll { stamp - it.since > 300L }
        for (face in faces) {
            val rect = Rect(face.boundingBox)
            val pad = (max(rect.width(), rect.height()) * .46).roundToInt().coerceAtLeast(10)
            rect.inset(-pad, -pad)
            if (rect.intersect(0, 0, width, height)) masks.add(Mask(rect, stamp))
        }
        if (masks.isNotEmpty()) {
            val pixelSize = max(40, masks.maxOf { max(it.bounds.width(), it.bounds.height()) } / 9)
            val blurred =
                upright.scale(
                    max(1, width / pixelSize),
                    max(1, height / pixelSize),
                    true,
                )
            val canvas = Canvas(safe)
            val full = Rect(0, 0, width, height)
            for (region in masks) {
                canvas.withClip(region.bounds) { drawBitmap(blurred, null, full, paint) }
            }
        }
        if (disposed.get() || failed.get()) return
        val elapsed = now() - stamp
        frames++
        if (elapsed > 80) dropped++
        took += elapsed
        last = now()
        sink?.pushBitmap(safe, 0)
        if (last - lastPreview >= 60L) {
            lastPreview = last
            ui.post {
                if (!disposed.get() && !failed.get()) {
                    if (started == 0L) started = stamp
                    preview = safe
                }
            }
        }
    }

    val executor
        get() = worker

    fun analyze(image: ImageProxy) {
        try {
            if (!disposed.get() && !failed.get())
                mask(image.toBitmap(), image.imageInfo.rotationDegrees)
        } catch (e: Exception) {
            fail("Обработка кадра остановлена")
        } finally {
            image.close()
        }
    }

    fun read(view: TextureView, w: Int, h: Int) {
        if (disposed.get() || failed.get() || !processing.compareAndSet(false, true)) return
        try {
            val bitmap = view.getBitmap(w, h)
            if (bitmap == null) {
                processing.set(false)
                return
            }
            worker.execute {
                try {
                    mask(bitmap, 0)
                } catch (e: Exception) {
                    fail("Не удалось защитить кадр")
                } finally {
                    processing.set(false)
                }
            }
        } catch (e: Exception) {
            processing.set(false)
            fail("Сетевой поток прерван")
        }
    }

    fun metrics() =
        json(
            "width" to width,
            "height" to height,
            "frames" to frames,
            "seconds" to ((now() - started) / 1000.0),
            "latency_ms" to (took.toDouble() / max(1, frames)),
            "dropped" to dropped,
            "privacy" to (!failed.get() && !disposed.get() && frames > 0 && now() - last < 1200),
        )

    suspend fun jpeg(): ByteArray {
        val safe = preview
        require(safe != null && now() - last < 1000 && !failed.get()) { "Нет свежего кадра" }
        return withContext(Dispatchers.Default) {
            val out = ByteArrayOutputStream()
            safe.compress(Bitmap.CompressFormat.JPEG, 74, out)
            out.toByteArray()
        }
    }

    fun close() {
        if (disposed.compareAndSet(false, true)) {
            sink = null
            preview = null
            last = 0
            worker.execute { detector.close() }
            worker.shutdown()
        }
    }
}

@androidx.annotation.OptIn(ExperimentalCamera2Interop::class)
@Composable
private fun SystemCamera(camera: MaskedCamera, device: String) {
    val context = LocalContext.current
    val owner = LocalLifecycleOwner.current
    var allowed by remember {
        mutableStateOf(
            ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) ==
                PackageManager.PERMISSION_GRANTED
        )
    }
    val request =
        rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) {
            allowed = it
        }
    if (!allowed) {
        Button(onClick = { request.launch(Manifest.permission.CAMERA) }) {
            Text("Разрешить камеру")
        }
        LaunchedEffect(camera) { request.launch(Manifest.permission.CAMERA) }
        return
    }
    DisposableEffect(camera, owner, device) {
        val future = ProcessCameraProvider.getInstance(context)
        var provider: ProcessCameraProvider? = null
        var released = false
        val analysis =
            ImageAnalysis.Builder()
                .setResolutionSelector(
                    ResolutionSelector.Builder()
                        .setResolutionStrategy(
                            ResolutionStrategy(
                                if (device == "rear") Size(1280, 720) else Size(1920, 1080),
                                ResolutionStrategy.FALLBACK_RULE_CLOSEST_LOWER_THEN_HIGHER,
                            )
                        )
                        .build()
                )
                .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
                .build()
        future.addListener(
            {
                if (!released) {
                    try {
                        val p = future.get()
                        provider = p
                        val selector =
                            if (device == "rear") CameraSelector.DEFAULT_BACK_CAMERA
                            else
                                CameraSelector.Builder()
                                    .addCameraFilter { infos ->
                                        infos.filter {
                                            Camera2CameraInfo.from(it).cameraId == device
                                        }
                                    }
                                    .build()
                        analysis.setAnalyzer(camera.executor, camera::analyze)
                        p.bindToLifecycle(owner, selector, analysis)
                    } catch (e: Exception) {
                        camera.fail("Выберите доступную камеру")
                    }
                }
            },
            ContextCompat.getMainExecutor(context),
        )
        onDispose {
            released = true
            analysis.clearAnalyzer()
            provider?.unbind(analysis)
        }
    }
}

@androidx.annotation.OptIn(androidx.media3.common.util.UnstableApi::class)
@Composable
private fun NetworkCamera(camera: MaskedCamera, url: String) {
    val context = LocalContext.current
    val texture = remember(camera) { TextureView(context).apply { alpha = 0f } }
    AndroidView(factory = { texture }, modifier = Modifier.fillMaxSize())
    DisposableEffect(camera, url) {
        var width = 1280
        var height = 720
        var surface: Surface? = null
        val player = ExoPlayer.Builder(context).build()
        player.trackSelectionParameters =
            player.trackSelectionParameters
                .buildUpon()
                .setTrackTypeDisabled(C.TRACK_TYPE_AUDIO, true)
                .build()
        player.addListener(
            object : Player.Listener {
                override fun onVideoSizeChanged(videoSize: VideoSize) {
                    if (videoSize.width <= 0 || videoSize.height <= 0) return
                    val k = minOf(1f, 1920f / max(videoSize.width, videoSize.height))
                    width = (videoSize.width * k).toInt().coerceAtLeast(1)
                    height = (videoSize.height * k).toInt().coerceAtLeast(1)
                    texture.surfaceTexture?.setDefaultBufferSize(width, height)
                }

                override fun onPlayerError(error: PlaybackException) {
                    camera.fail("Не удалось подключиться к источнику RTSP")
                }
            }
        )
        fun useSurface(source: SurfaceTexture) {
            source.setDefaultBufferSize(width, height)
            surface = Surface(source)
            player.setVideoSurface(surface)
        }
        texture.surfaceTextureListener =
            object : TextureView.SurfaceTextureListener {
                override fun onSurfaceTextureAvailable(s: SurfaceTexture, w: Int, h: Int) {
                    useSurface(s)
                }

                override fun onSurfaceTextureUpdated(s: SurfaceTexture) {
                    camera.read(texture, width, height)
                }

                override fun onSurfaceTextureSizeChanged(s: SurfaceTexture, w: Int, h: Int) = Unit

                override fun onSurfaceTextureDestroyed(s: SurfaceTexture): Boolean {
                    player.clearVideoSurface()
                    surface?.release()
                    surface = null
                    return true
                }
            }
        texture.surfaceTexture?.let(::useSurface)
        try {
            require(url.toUri().scheme == "rtsp")
            player.setMediaItem(MediaItem.fromUri(url))
            player.prepare()
            player.playWhenReady = true
        } catch (e: Exception) {
            camera.fail("Проверьте адрес RTSP")
        }
        onDispose {
            texture.surfaceTextureListener = null
            player.clearVideoSurface()
            surface?.release()
            player.release()
        }
    }
}

@Composable
fun Capture(camera: MaskedCamera, device: String, url: String, modifier: Modifier = Modifier) {
    Box(modifier.background(Color.Black), contentAlignment = Alignment.Center) {
        if (camera.error.isEmpty()) {
            if (device == "rtsp") NetworkCamera(camera, url) else SystemCamera(camera, device)
            camera.preview?.let {
                Image(
                    it.asImageBitmap(),
                    null,
                    Modifier.fillMaxSize(),
                    contentScale = ContentScale.Fit,
                )
            }
        } else Text(camera.error, color = Color.White)
    }
    LaunchedEffect(camera) {
        while (camera.error.isEmpty()) {
            delay(750)
            if (camera.last > 0L && camera.now() - camera.last > 3500)
                camera.fail("Поток кадров остановился")
        }
    }
    DisposableEffect(camera) { onDispose { camera.close() } }
}
