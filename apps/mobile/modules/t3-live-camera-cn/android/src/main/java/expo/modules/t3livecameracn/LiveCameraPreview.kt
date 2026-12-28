package expo.modules.t3livecameracn

import android.content.Context
import android.view.ViewGroup.LayoutParams
import androidx.camera.view.PreviewView
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.views.ExpoView

/** 只负责显示。镜头的开关归 LiveCameraSession，没有这个视图也能采帧和录制。 */
class LiveCameraPreview(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  override val shouldUseAndroidLayout = true

  private val session = appContext.registry.getModule<T3LiveCameraModule>()?.session
  private val previewView = PreviewView(context).apply {
    implementationMode = PreviewView.ImplementationMode.COMPATIBLE
    // 默认会裁边填满，用户就不知道画面外的东西也送给了 Agent。
    scaleType = PreviewView.ScaleType.FIT_CENTER
  }

  init {
    addView(previewView, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    session?.attachPreview(previewView.surfaceProvider)
  }

  override fun onDetachedFromWindow() {
    session?.detachPreview(previewView.surfaceProvider)
    super.onDetachedFromWindow()
  }
}
