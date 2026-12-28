package expo.modules.t3livecameracn

import android.content.Context
import android.media.MediaMetadataRetriever
import android.net.Uri
import android.util.Log
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.io.RandomAccessFile
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import org.json.JSONException
import org.json.JSONObject

private const val VIDEO_SUFFIX = ".mp4"
private const val NOTE_SUFFIX = ".json"
private const val AGENT_RECORDING_ID = "agentRecordingId"

/** 这个进程里正在录、还没交出去的，按编号记。 */
private val unfinished: MutableSet<String> = ConcurrentHashMap.newKeySet()

internal class RecordingFile(
  val id: String,
  val threadKey: String,
  /** Agent 录的，要传到电脑上的这一段；用户自己录的为 null。 */
  val agentRecordingId: String?,
  val startedAt: Long,
  val video: File
)

/** 交给 JS 的片段里只有 Agent 录的才带这一项。 */
internal fun agentRecording(id: String?): Map<String, String> =
  if (id.isNullOrEmpty()) emptyMap() else mapOf(AGENT_RECORDING_ID to id)

/**
 * 录像原件的目录。开录前先写好说明（属于哪个会话、谁录的、何时开始），录完不用再写别的：
 * 那时存储可能已满，进程也可能马上被杀。其余信息都从 mp4 里读。
 */
internal class RecordingFiles(context: Context) {
  private val directory = File(context.filesDir, "live-camera")

  /** 写不下说明时抛 IOException，这一段就不能录。 */
  fun create(threadKey: String, agentRecordingId: String?): RecordingFile {
    if (!directory.isDirectory && !directory.mkdirs()) {
      throw IOException("Could not create ${directory.path}.")
    }
    val id = UUID.randomUUID().toString()
    val recording = RecordingFile(
      id,
      threadKey,
      agentRecordingId,
      System.currentTimeMillis(),
      videoOf(id)
    )
    unfinished += id
    try {
      FileOutputStream(noteOf(id)).use { stream ->
        val note = JSONObject()
          .put("threadKey", threadKey)
          .put("startedAt", recording.startedAt)
          .putOpt(AGENT_RECORDING_ID, agentRecordingId)
        stream.write(note.toString().toByteArray())
        stream.fd.sync()
      }
    } catch (error: IOException) {
      discard(recording)
      throw error
    }
    return recording
  }

  /** 录完并交出去了，从此可以被 [list] 找到。 */
  fun finish(recording: RecordingFile) {
    unfinished -= recording.id
  }

  fun discard(recording: RecordingFile) {
    remove(recording.id)
    unfinished -= recording.id
  }

  fun remove(id: String) {
    // 说明后删：中途被杀时，剩下的说明会在下次列出时清掉。
    videoOf(id).delete()
    noteOf(id).delete()
  }

  /** 已录完的，顺带清掉上次录到一半被杀留下的。要读每个视频，别在主线程调用。 */
  fun list(): List<Map<String, Any>> {
    val names = directory.list().orEmpty().toSet()
    names.filter { it.endsWith(NOTE_SUFFIX) }.map { it.removeSuffix(NOTE_SUFFIX) }
      // 列目录之后可能刚好录完，要看此刻有没有视频。
      .filter { it !in unfinished && !videoOf(it).exists() }
      .forEach(::remove)
    return names.filter { it.endsWith(VIDEO_SUFFIX) }.map { it.removeSuffix(VIDEO_SUFFIX) }
      .filter { it !in unfinished }
      .mapNotNull(::describe)
  }

  private fun describe(id: String): Map<String, Any>? = try {
    val video = videoOf(id)
    val media = readMedia(video)
    if (media != null) {
      val note = JSONObject(noteOf(id).readText())
      mapOf(
        "id" to id,
        "threadKey" to note.getString("threadKey"),
        "startedAt" to note.getDouble("startedAt"),
        "sizeBytes" to video.length().toDouble(),
        "uri" to Uri.fromFile(video).toString()
      ) + media + agentRecording(note.optString(AGENT_RECORDING_ID))
    } else {
      // 系统的媒体服务出错时也读不出，所以只有文件本身确实没写完才删，其余留到下次。
      if (!hasCompleteIndex(video)) remove(id)
      null
    }
  } catch (error: IOException) {
    skipped(id, error)
  } catch (error: JSONException) {
    skipped(id, error)
  }

  private fun skipped(id: String, error: Exception): Map<String, Any>? {
    Log.w("T3LiveCamera", "Could not read recording $id.", error)
    return null
  }

  private fun videoOf(id: String) = File(directory, id + VIDEO_SUFFIX)

  private fun noteOf(id: String) = File(directory, id + NOTE_SUFFIX)
}

/** 系统打不开、或读不出画面和时长时返回 null。 */
private fun readMedia(video: File): Map<String, Any>? {
  val retriever = MediaMetadataRetriever()
  return try {
    retriever.setDataSource(video.path)
    val durationMs = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)
      ?.toDoubleOrNull()
    val hasVideo = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_HAS_VIDEO) != null
    if (durationMs == null || durationMs <= 0 || !hasVideo) {
      null
    } else {
      val audio = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_HAS_AUDIO)
      mapOf("durationMs" to durationMs, "hasAudio" to (audio != null))
    }
  } catch (error: RuntimeException) {
    Log.w("T3LiveCamera", "Could not open ${video.name}.", error)
    null
  } finally {
    retriever.release()
  }
}

/** mp4 的索引（moov）在收尾时才写；没有它，或它没写全，这个文件谁也放不了。 */
private fun hasCompleteIndex(video: File): Boolean = RandomAccessFile(video, "r").use { file ->
  val length = file.length()
  var offset = 0L
  while (offset + 8 <= length) {
    file.seek(offset)
    val shortSize = file.readInt().toLong() and 0xffffffffL
    val type = ByteArray(4).also(file::readFully).decodeToString()
    val size = when (shortSize) {
      0L -> length - offset
      1L -> if (offset + 16 <= length) file.readLong() else return false
      else -> shortSize
    }
    if (size < 8 || size > length - offset) return false
    if (type == "moov") return true
    offset += size
  }
  false
}
