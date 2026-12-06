package expo.modules.t3voiceassistantcn

import android.content.Context
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * fork: speaker and per-thread switch for the voice assistant (fork-notes/voice-assistant.md).
 * The switch lives in SharedPreferences so a later background service can read it natively.
 */
class T3VoiceAssistantCnModule : Module() {
  private var speaker: AndroidTtsSpeaker? = null

  private val context: Context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  private fun preferences() = context.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE)

  private fun enabledThreads(): Set<String> =
    preferences().getStringSet(ENABLED_THREADS, emptySet())?.toSet() ?: emptySet()

  private fun speaker(): AndroidTtsSpeaker =
    speaker ?: AndroidTtsSpeaker(
      context,
      onSpeakingChange = { speaking -> sendEvent("onSpeakingChange", mapOf("speaking" to speaking)) },
      onError = { code -> sendEvent("onSpeakerError", mapOf("code" to code)) },
    ).also { speaker = it }

  override fun definition() = ModuleDefinition {
    Name("T3VoiceAssistantCn")
    Events("onSpeakingChange", "onSpeakerError")

    Function("speak") { text: String -> speaker().speak(text) }

    Function("stop") { speaker?.stop() }

    Function("enabledThreads") { enabledThreads().toList() }

    Function("setThreadEnabled") { key: String, enabled: Boolean ->
      val next = if (enabled) enabledThreads() + key else enabledThreads() - key
      preferences().edit().putStringSet(ENABLED_THREADS, next).apply()
    }

    OnDestroy {
      speaker?.shutdown()
      speaker = null
    }
  }

  private companion object {
    const val PREFERENCES = "expo.modules.t3voiceassistantcn.SETTINGS"
    const val ENABLED_THREADS = "enabledThreads"
  }
}
