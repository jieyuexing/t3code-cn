package expo.modules.t3livecameracn

import android.annotation.SuppressLint
import android.content.Context
import android.util.Size
import android.view.OrientationEventListener
import android.view.Surface
import androidx.appcompat.app.AppCompatActivity
import androidx.camera.core.AspectRatio
import androidx.camera.core.Camera
import androidx.camera.core.CameraSelector
import androidx.camera.core.CameraState
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.Preview
import androidx.camera.core.UseCase
import androidx.camera.core.resolutionselector.AspectRatioStrategy
import androidx.camera.core.resolutionselector.ResolutionSelector
import androidx.camera.core.resolutionselector.ResolutionStrategy
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.lifecycle.awaitInstance
import androidx.camera.video.FallbackStrategy
import androidx.camera.video.FileOutputOptions
import androidx.camera.video.Quality
import androidx.camera.video.QualitySelector
import androidx.camera.video.Recorder
import androidx.camera.video.Recording
import androidx.camera.video.VideoCapture
import androidx.camera.video.VideoRecordEvent
import androidx.core.content.ContextCompat
import androidx.core.util.Consumer
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.Observer
import expo.modules.kotlin.exception.CodedException
import java.io.File
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicReference
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.withTimeout

private const val FRAME_TIMEOUT_MS = 5_000L

/**
 * 一个镜头会话。平时只绑预览和采帧，这两路任何级别的相机都保证能同开；录制时才挂上录像一路。
 * 三路开不了的设备，录制期间停掉采帧，录完再接回来。除 captureFrame 外都在主线程调用。
 */
internal class LiveCameraSession(
  private val context: Context,
  private val onInterrupted: (reason: String) -> Unit,
  private val onRecordingFinished: (result: Map<String, Any?>) -> Unit
) {
  private class Active(
    val provider: ProcessCameraProvider,
    val activity: AppCompatActivity,
    val selector: CameraSelector,
    val camera: Camera
  )

  private val mainExecutor = ContextCompat.getMainExecutor(context)
  private val frameExecutor = Executors.newSingleThreadExecutor()
  private val pendingFrame = AtomicReference<CompletableDeferred<Map<String, Any>>?>()

  // 默认偏向 4:3，会把帧降到 640x480；三路统一 16:9，取景、送帧和录像看到的范围才一致。
  private val preview = Preview.Builder()
    .setResolutionSelector(
      ResolutionSelector.Builder()
        .setAspectRatioStrategy(AspectRatioStrategy.RATIO_16_9_FALLBACK_AUTO_STRATEGY)
        .build()
    )
    .build()
  private val analysis = ImageAnalysis.Builder()
    .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
    .setResolutionSelector(
      ResolutionSelector.Builder()
        .setAspectRatioStrategy(AspectRatioStrategy.RATIO_16_9_FALLBACK_AUTO_STRATEGY)
        .setResolutionStrategy(
          ResolutionStrategy(
            Size(MAX_FRAME_EDGE, 720),
            ResolutionStrategy.FALLBACK_RULE_CLOSEST_LOWER_THEN_HIGHER
          )
        )
        .build()
    )
    .build()

  private var active: Active? = null
  private var video: VideoCapture<Recorder>? = null
  private var recording: Recording? = null

  private val orientation = object : OrientationEventListener(context) {
    override fun onOrientationChanged(degrees: Int) {
      if (degrees == ORIENTATION_UNKNOWN) return
      analysis.targetRotation = when (degrees) {
        in 45 until 135 -> Surface.ROTATION_270
        in 135 until 225 -> Surface.ROTATION_180
        in 225 until 315 -> Surface.ROTATION_90
        else -> Surface.ROTATION_0
      }
    }
  }

  private val lifecycleObserver = object : DefaultLifecycleObserver {
    override fun onStop(owner: LifecycleOwner) = interrupt("background")
  }

  private val cameraStateObserver = Observer<CameraState> { state ->
    when (state.error?.code) {
      // CameraX 自己会重试；一直恢复不了时由取帧超时兜底。
      null, CameraState.ERROR_OTHER_RECOVERABLE_ERROR -> Unit
      CameraState.ERROR_CAMERA_IN_USE, CameraState.ERROR_MAX_CAMERAS_IN_USE -> interrupt("camera-busy")
      else -> interrupt("camera-failed")
    }
  }

  init {
    analysis.setAnalyzer(frameExecutor) { image ->
      image.use {
        val waiting = pendingFrame.getAndSet(null) ?: return@use
        runCatching { it.toUprightJpeg() }
          .onSuccess(waiting::complete)
          .onFailure(waiting::completeExceptionally)
      }
    }
  }

  suspend fun start(activity: AppCompatActivity, facing: String) {
    val provider = ProcessCameraProvider.awaitInstance(context)
    val selector =
      if (facing == "front") CameraSelector.DEFAULT_FRONT_CAMERA else CameraSelector.DEFAULT_BACK_CAMERA
    if (!provider.hasCamera(selector)) throw LiveCameraException("no-camera", "No $facing camera.")
    if (!activity.lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)) {
      throw LiveCameraException("background", "The app is in the background.")
    }
    stop()
    val camera = provider.bindToLifecycle(activity, selector, preview, analysis)
    active = Active(provider, activity, selector, camera)
    camera.cameraInfo.cameraState.observe(activity, cameraStateObserver)
    activity.lifecycle.addObserver(lifecycleObserver)
    orientation.enable()
  }

  /** 立刻放开相机和麦克风；录制中的那段照样收尾，结果走 onRecordingFinished。 */
  fun stop() {
    val current = active ?: return
    active = null
    stopRecording()
    orientation.disable()
    current.activity.lifecycle.removeObserver(lifecycleObserver)
    current.camera.cameraInfo.cameraState.removeObserver(cameraStateObserver)
    current.provider.unbind(*listOfNotNull(preview, analysis, video).toTypedArray<UseCase>())
    video = null
    pendingFrame.getAndSet(null)
      ?.completeExceptionally(LiveCameraException("stopped", "The live camera stopped."))
  }

  fun dispose() {
    stop()
    frameExecutor.shutdown()
  }

  private fun interrupt(reason: String) {
    if (active == null) return
    stop()
    onInterrupted(reason)
  }

  /** 要一张才压一张，其余帧直接丢掉。 */
  suspend fun captureFrame(): Map<String, Any> {
    val frame = CompletableDeferred<Map<String, Any>>()
    pendingFrame.getAndSet(frame)
      ?.completeExceptionally(LiveCameraException("replaced", "A newer frame was requested."))
    return try {
      withTimeout(FRAME_TIMEOUT_MS) { frame.await() }
    } catch (error: TimeoutCancellationException) {
      throw LiveCameraException("no-frame", "The camera produced no frame.", error)
    } finally {
      pendingFrame.compareAndSet(frame, null)
    }
  }

  /** 返回录制期间采帧是否被停掉。 */
  @SuppressLint("MissingPermission")
  suspend fun startRecording(maxBytes: Long, maxMillis: Long): Boolean {
    val current = active ?: throw LiveCameraException("stopped", "The live camera is off.")
    if (recording != null) throw LiveCameraException("recording", "A recording is already running.")
    val capture = VideoCapture.withOutput(
      Recorder.Builder()
        .setQualitySelector(
          QualitySelector.from(Quality.HD, FallbackStrategy.lowerQualityOrHigherThan(Quality.HD))
        )
        .setAspectRatio(AspectRatio.RATIO_16_9)
        .setTargetVideoEncodingBitRate(videoBitRate(maxBytes, maxMillis))
        .build()
    )
    capture.targetRotation = analysis.targetRotation
    val framesPaused = attachVideo(current, capture)
    video = capture

    val started = CompletableDeferred<Unit>()
    val file = File.createTempFile("live-camera-", ".mp4", context.cacheDir)
    try {
      val output = FileOutputOptions.Builder(file)
        .setFileSizeLimit(maxBytes)
        .setDurationLimitMillis(maxMillis)
        .build()
      recording = capture.output.prepareRecording(context, output)
        .withAudioEnabled()
        .start(mainExecutor, RecordingListener(file, capture, started))
    } catch (error: SecurityException) {
      file.delete()
      detachVideo(capture)
      throw LiveCameraException("microphone-permission", "Microphone access is missing.", error)
    }
    started.await()
    return framesPaused
  }

  fun stopRecording() {
    recording?.stop()
  }

  fun attachPreview(surface: Preview.SurfaceProvider) {
    preview.surfaceProvider = surface
  }

  fun detachPreview(surface: Preview.SurfaceProvider) {
    if (preview.surfaceProvider === surface) preview.surfaceProvider = null
  }

  private fun attachVideo(current: Active, capture: VideoCapture<Recorder>): Boolean =
    try {
      current.provider.bindToLifecycle(current.activity, current.selector, capture)
      false
    } catch (_: IllegalArgumentException) {
      current.provider.unbind(analysis)
      current.provider.bindToLifecycle(current.activity, current.selector, capture)
      true
    }

  private fun detachVideo(capture: VideoCapture<Recorder>) {
    if (video !== capture) return
    video = null
    val current = active ?: return
    current.provider.unbind(capture)
    if (!current.provider.isBound(analysis)) {
      current.provider.bindToLifecycle(current.activity, current.selector, analysis)
    }
  }

  private inner class RecordingListener(
    private val file: File,
    private val capture: VideoCapture<Recorder>,
    private val started: CompletableDeferred<Unit>
  ) : Consumer<VideoRecordEvent> {
    private var hasAudio = true

    override fun accept(value: VideoRecordEvent) {
      if (!value.recordingStats.audioStats.hasAudio()) hasAudio = false
      when (value) {
        is VideoRecordEvent.Start -> started.complete(Unit)
        is VideoRecordEvent.Finalize -> finish(value)
      }
    }

    private fun finish(event: VideoRecordEvent.Finalize) {
      recording = null
      detachVideo(capture)
      val playable = event.error in PLAYABLE_ENDINGS && file.length() > 0
      if (!playable) file.delete()
      if (!started.isCompleted) {
        started.completeExceptionally(
          LiveCameraException("recording-failed", "Recording did not start (${event.error}).", event.cause)
        )
        file.delete()
        return
      }
      onRecordingFinished(
        if (playable) {
          mapOf(
            "uri" to event.outputResults.outputUri.toString(),
            "durationMs" to event.recordingStats.recordedDurationNanos / 1_000_000.0,
            "sizeBytes" to file.length().toDouble(),
            "hasAudio" to hasAudio
          )
        } else {
          mapOf("error" to "recording-failed")
        }
      )
    }
  }
}

internal class LiveCameraException(code: String, message: String, cause: Throwable? = null) :
  CodedException(code, message, cause)

/** 镜头中途被收走时，已写入的部分仍是完整文件。 */
private val PLAYABLE_ENDINGS = setOf(
  VideoRecordEvent.Finalize.ERROR_NONE,
  VideoRecordEvent.Finalize.ERROR_SOURCE_INACTIVE,
  VideoRecordEvent.Finalize.ERROR_FILE_SIZE_LIMIT_REACHED,
  VideoRecordEvent.Finalize.ERROR_DURATION_LIMIT_REACHED,
  VideoRecordEvent.Finalize.ERROR_INSUFFICIENT_STORAGE
)

/** 让整段时长装得进大小上限，画质够用后不再往上加。 */
internal fun videoBitRate(maxBytes: Long, maxMillis: Long): Int {
  val audioBitRate = 128_000L
  val fitting = maxBytes * 8 * 1000 / maxMillis * 9 / 10 - audioBitRate
  return fitting.coerceIn(1_000_000L, 4_000_000L).toInt()
}
