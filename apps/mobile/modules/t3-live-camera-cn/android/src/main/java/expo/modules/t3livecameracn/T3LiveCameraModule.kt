package expo.modules.t3livecameracn

import android.os.Handler
import android.os.Looper
import androidx.appcompat.app.AppCompatActivity
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

class T3LiveCameraModule : Module() {
  private val lazySession = lazy {
    LiveCameraSession(
      context = requireNotNull(appContext.reactContext),
      onInterrupted = { reason -> sendEvent("onInterrupted", mapOf("reason" to reason)) },
      onRecordingFinished = { result -> sendEvent("onRecordingFinished", result) }
    )
  }
  internal val session by lazySession

  override fun definition() = ModuleDefinition {
    Name("T3LiveCamera")

    Events("onInterrupted", "onRecordingFinished")

    AsyncFunction("start").Coroutine { facing: String ->
      withContext(Dispatchers.Main) {
        session.start(appContext.throwingActivity as AppCompatActivity, facing)
      }
    }

    AsyncFunction("stop").Coroutine<Unit> {
      withContext(Dispatchers.Main) { session.stop() }
    }

    AsyncFunction("captureFrame").Coroutine<Map<String, Any>> {
      session.captureFrame()
    }

    AsyncFunction("startRecording").Coroutine {
        threadKey: String, maxBytes: Double, maxMillis: Double, height: Int, agentRecordingId: String? ->
      withContext(Dispatchers.Main) {
        mapOf(
          "framesPaused" to
            session.startRecording(
              threadKey,
              maxBytes.toLong(),
              maxMillis.toLong(),
              height,
              agentRecordingId
            )
        )
      }
    }

    AsyncFunction("controls").Coroutine<Map<String, Any?>> {
      withContext(Dispatchers.Main) { session.controls() }
    }

    AsyncFunction("setZoom").Coroutine { zoom: Float ->
      withContext(Dispatchers.Main) { session.setZoom(zoom) }
    }

    AsyncFunction("setTorch").Coroutine { on: Boolean ->
      withContext(Dispatchers.Main) { session.setTorch(on) }
    }

    AsyncFunction("listRecordings").Coroutine<List<Map<String, Any>>> {
      val session = withContext(Dispatchers.Main) { session }
      withContext(Dispatchers.IO) { session.listRecordings() }
    }

    AsyncFunction("removeRecording") { id: String -> session.removeRecording(id) }

    AsyncFunction("stopRecording").Coroutine<Unit> {
      withContext(Dispatchers.Main) { session.stopRecording() }
    }

    OnDestroy {
      if (lazySession.isInitialized()) Handler(Looper.getMainLooper()).post(session::dispose)
    }

    View(LiveCameraPreview::class) {}
  }
}
