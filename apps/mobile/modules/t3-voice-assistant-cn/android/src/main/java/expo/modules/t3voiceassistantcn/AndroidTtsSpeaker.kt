package expo.modules.t3voiceassistantcn

import android.content.Context
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import java.util.ArrayDeque
import java.util.Locale
import java.util.UUID

/**
 * The system TextToSpeech in zh-CN, queued one utterance per sentence. Ported from the standalone
 * voice assistant app (code/voice-assistant). Callbacks arrive on the engine's binder thread.
 */
internal class AndroidTtsSpeaker(
  context: Context,
  private val onSpeakingChange: (Boolean) -> Unit,
  private val onError: (String) -> Unit,
) {
  private val lock = Any()
  private val pendingQueue = ArrayDeque<String>()
  private val activeUtterances = HashSet<String>()
  private var initialized = false
  private var isShutdown = false
  private var speaking = false
  private var tts: TextToSpeech? = null

  init {
    tts = TextToSpeech(context.applicationContext) { status -> onInit(status) }
  }

  private fun onInit(status: Int) {
    synchronized(lock) {
      if (isShutdown) return
      val engine = tts ?: return
      if (status != TextToSpeech.SUCCESS) {
        pendingQueue.clear()
        updateSpeaking()
        onError("init-failed")
        return
      }
      val language = engine.setLanguage(Locale.SIMPLIFIED_CHINESE)
      if (language == TextToSpeech.LANG_MISSING_DATA || language == TextToSpeech.LANG_NOT_SUPPORTED) {
        onError("no-chinese")
      }
      engine.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
        // Ids are tracked from the moment they are queued, so a late onStart after stop() cannot
        // leave the speaker marked as speaking.
        override fun onStart(utteranceId: String?) = Unit

        override fun onDone(utteranceId: String?) = markFinished(utteranceId)

        @Deprecated("Deprecated in Java")
        override fun onError(utteranceId: String?) = markFinished(utteranceId)

        override fun onError(utteranceId: String?, errorCode: Int) = markFinished(utteranceId)

        override fun onStop(utteranceId: String?, interrupted: Boolean) = markFinished(utteranceId)
      })
      initialized = true
      while (pendingQueue.isNotEmpty()) {
        enqueue(engine, pendingQueue.removeFirst())
      }
      updateSpeaking()
    }
  }

  fun speak(text: String) {
    val trimmed = text.trim()
    if (trimmed.isEmpty()) return
    synchronized(lock) {
      if (isShutdown) return
      val engine = tts
      if (!initialized || engine == null) {
        pendingQueue.addLast(trimmed)
      } else {
        enqueue(engine, trimmed)
      }
      updateSpeaking()
    }
  }

  fun stop() {
    synchronized(lock) {
      pendingQueue.clear()
      activeUtterances.clear()
      tts?.stop()
      updateSpeaking()
    }
  }

  fun shutdown() {
    synchronized(lock) {
      isShutdown = true
      pendingQueue.clear()
      activeUtterances.clear()
      tts?.stop()
      tts?.shutdown()
      tts = null
      updateSpeaking()
    }
  }

  private fun enqueue(engine: TextToSpeech, text: String) {
    val utteranceId = UUID.randomUUID().toString()
    activeUtterances.add(utteranceId)
    if (engine.speak(text, TextToSpeech.QUEUE_ADD, null, utteranceId) == TextToSpeech.ERROR) {
      activeUtterances.remove(utteranceId)
      onError("speak-failed")
    }
  }

  private fun markFinished(utteranceId: String?) {
    synchronized(lock) {
      if (utteranceId != null) activeUtterances.remove(utteranceId) else activeUtterances.clear()
      updateSpeaking()
    }
  }

  private fun updateSpeaking() {
    val now = activeUtterances.isNotEmpty() || pendingQueue.isNotEmpty()
    if (now == speaking) return
    speaking = now
    onSpeakingChange(now)
  }
}
