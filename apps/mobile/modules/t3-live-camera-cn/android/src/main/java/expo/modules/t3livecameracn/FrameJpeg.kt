package expo.modules.t3livecameracn

import android.graphics.Bitmap
import android.graphics.Matrix
import androidx.camera.core.ImageProxy
import java.io.ByteArrayOutputStream

internal const val MAX_FRAME_EDGE = 1280
internal const val MAX_FRAME_BYTES = 1024 * 1024
private val JPEG_QUALITIES = intArrayOf(80, 60, 40, 20)

/** 转正、把最长边缩到上限内，再压到大小上限内。 */
internal fun ImageProxy.toUprightJpeg(): Map<String, Any> {
  val capturedAt = System.currentTimeMillis()
  val source = toBitmap()
  val longest = maxOf(source.width, source.height)
  val scale = minOf(1f, MAX_FRAME_EDGE.toFloat() / longest)
  val transform = Matrix().apply {
    postScale(scale, scale)
    postRotate(imageInfo.rotationDegrees.toFloat())
  }
  val upright = Bitmap.createBitmap(source, 0, 0, source.width, source.height, transform, true)
  try {
    val jpeg = JPEG_QUALITIES.asSequence().map(upright::compressed).firstOrNull { it.size <= MAX_FRAME_BYTES }
    return mapOf(
      "jpeg" to requireNotNull(jpeg) { "The frame does not fit the size limit." },
      "capturedAt" to capturedAt.toDouble(),
      "width" to upright.width,
      "height" to upright.height
    )
  } finally {
    if (upright !== source) upright.recycle()
    source.recycle()
  }
}

private fun Bitmap.compressed(quality: Int): ByteArray =
  ByteArrayOutputStream().also { compress(Bitmap.CompressFormat.JPEG, quality, it) }.toByteArray()
