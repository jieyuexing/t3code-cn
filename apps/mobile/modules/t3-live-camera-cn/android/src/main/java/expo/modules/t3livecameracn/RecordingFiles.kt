package expo.modules.t3livecameracn

import android.content.Context
import android.net.Uri
import android.util.AtomicFile
import android.util.Log
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.util.UUID
import java.util.concurrent.atomic.AtomicBoolean
import org.json.JSONException
import org.json.JSONObject

private const val VIDEO_SUFFIX = ".mp4"
private const val NOTE_SUFFIX = ".json"
private val leftoversRemoved = AtomicBoolean()

/**
 * 录像原件的目录。每段一个 mp4，录完再写一个同名的说明文件；进程中途没了也能凭它找回。
 * 没有说明文件的 mp4 是录到一半被杀留下的，缺文件尾，打不开。
 */
internal class RecordingFiles(context: Context) {
  private val directory = File(context.filesDir, "live-camera")

  init {
    // 只清上一个进程的，这个进程里没有说明文件的可能正在录。
    if (leftoversRemoved.compareAndSet(false, true)) {
      videos().filterNot { noteOf(it).exists() }.forEach(File::delete)
    }
  }

  fun create(): File {
    if (!directory.isDirectory && !directory.mkdirs()) {
      throw IOException("Could not create ${directory.path}.")
    }
    return File(directory, "${UUID.randomUUID()}$VIDEO_SUFFIX")
  }

  /** 记下这一段属于哪个会话，返回交给 JS 的内容。说明写不进去时照样交付，只是重启后找不回。 */
  fun save(video: File, threadKey: String, durationMs: Double, hasAudio: Boolean): Map<String, Any> {
    val clip = mapOf(
      "id" to video.name.removeSuffix(VIDEO_SUFFIX),
      "threadKey" to threadKey,
      "startedAt" to System.currentTimeMillis() - durationMs,
      "durationMs" to durationMs,
      "sizeBytes" to video.length().toDouble(),
      "hasAudio" to hasAudio
    )
    val note = AtomicFile(noteOf(video))
    var stream: FileOutputStream? = null
    try {
      stream = note.startWrite()
      stream.write(JSONObject(clip).toString().toByteArray())
      note.finishWrite(stream)
    } catch (error: IOException) {
      note.failWrite(stream)
      Log.w("T3LiveCamera", "Could not save the recording note.", error)
    }
    return clip + ("uri" to Uri.fromFile(video).toString())
  }

  fun list(): List<Map<String, Any>> = videos().mapNotNull { video ->
    try {
      val note = JSONObject(String(AtomicFile(noteOf(video)).readFully()))
      mapOf(
        "id" to note.getString("id"),
        "threadKey" to note.getString("threadKey"),
        "startedAt" to note.getDouble("startedAt"),
        "durationMs" to note.getDouble("durationMs"),
        "sizeBytes" to note.getDouble("sizeBytes"),
        "hasAudio" to note.getBoolean("hasAudio"),
        "uri" to Uri.fromFile(video).toString()
      )
    } catch (_: IOException) {
      null
    } catch (_: JSONException) {
      null
    }
  }

  fun remove(id: String) {
    val video = File(directory, "$id$VIDEO_SUFFIX")
    // 先删说明：中途被杀时剩下的 mp4 会在下次启动清掉。
    noteOf(video).delete()
    video.delete()
  }

  private fun videos(): List<File> =
    directory.listFiles { file -> file.name.endsWith(VIDEO_SUFFIX) }.orEmpty().toList()

  private fun noteOf(video: File) =
    File(directory, video.name.removeSuffix(VIDEO_SUFFIX) + NOTE_SUFFIX)
}
