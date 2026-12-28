package expo.modules.t3livecameracn

import android.media.MediaMetadataRetriever.METADATA_KEY_DURATION
import android.media.MediaMetadataRetriever.METADATA_KEY_HAS_AUDIO
import android.media.MediaMetadataRetriever.METADATA_KEY_HAS_VIDEO
import java.io.File
import java.io.IOException
import java.nio.ByteBuffer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowMediaMetadataRetriever
import org.robolectric.shadows.util.DataSource

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36], manifest = Config.NONE)
class RecordingFilesTest {
  private val files = RecordingFiles(RuntimeEnvironment.getApplication())
  private val directory = File(RuntimeEnvironment.getApplication().filesDir, "live-camera")

  @Before
  fun emptyDirectory() {
    directory.deleteRecursively()
    directory.mkdirs()
  }

  @Test
  fun aFinishedRecordingIsFoundWithoutWritingAnythingAfterIt() {
    val recording = files.create("mac:t1", "r1")
    recording.video.writeBytes(FTYP + MOOV)
    readable(recording.video)
    assertEquals(emptyList<Any>(), files.list())

    files.finish(recording)
    val clip = files.list().single()
    assertEquals(recording.id, clip["id"])
    assertEquals("mac:t1", clip["threadKey"])
    assertEquals("r1", clip["agentRecordingId"])
    assertEquals(recording.startedAt.toDouble(), clip["startedAt"])
    assertEquals(4_000.0, clip["durationMs"])
    assertEquals(recording.video.length().toDouble(), clip["sizeBytes"])
    assertEquals(true, clip["hasAudio"])
  }

  @Test
  fun onlyRecordingsCutOffMidwayAreRemoved() {
    left("cut", FTYP + UNFINISHED_MDAT)
    left("cut-index", FTYP + MOOV.copyOf(MOOV.size - 1))
    left("empty", ByteArray(0))
    File(directory, "no-video.json").writeText(NOTE)
    // 文件是完整的，只是系统这会儿读不了。
    val video = left("whole", FTYP + MOOV)
    assertEquals(emptyList<Any>(), files.list())
    assertEquals(setOf("whole.mp4", "whole.json"), directory.list().orEmpty().toSet())

    readable(video)
    val clip = files.list().single()
    assertEquals("whole", clip["id"])
    // 用户自己录的不能被当成 Agent 的传走。
    assertEquals(false, clip.containsKey("agentRecordingId"))
  }

  @Test
  fun aRecordingThatCannotBeNotedDownDoesNotStart() {
    directory.setWritable(false)
    try {
      assertThrows(IOException::class.java) { files.create("mac:t1", null) }
    } finally {
      directory.setWritable(true)
    }
    assertEquals(emptyList<String>(), directory.list().orEmpty().toList())
  }

  /** 上一个进程留下的。 */
  private fun left(id: String, content: ByteArray): File {
    File(directory, "$id.json").writeText(NOTE)
    return File(directory, "$id.mp4").apply { writeBytes(content) }
  }

  private fun readable(video: File) {
    val source = DataSource.toDataSource(video.path)
    ShadowMediaMetadataRetriever.addMetadata(source, METADATA_KEY_DURATION, "4000")
    ShadowMediaMetadataRetriever.addMetadata(source, METADATA_KEY_HAS_VIDEO, "yes")
    ShadowMediaMetadataRetriever.addMetadata(source, METADATA_KEY_HAS_AUDIO, "yes")
  }

  private companion object {
    const val NOTE = """{"threadKey":"mac:t1","startedAt":1000}"""
    val FTYP = box("ftyp", 16)
    val MOOV = box("moov", 32)

    /** 收尾前 mdat 的长度还没填。 */
    val UNFINISHED_MDAT = box("mdat", 64).also { ByteBuffer.wrap(it).putInt(0, 0) }

    fun box(type: String, size: Int): ByteArray =
      ByteBuffer.allocate(size).putInt(size).put(type.toByteArray()).array()
  }
}
