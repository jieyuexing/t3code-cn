package expo.modules.t3apkupdatecn

import android.net.Uri
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.net.URI
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext

class T3ApkUpdateModule : Module() {
  private val context get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  override fun definition() = ModuleDefinition {
    Name("T3ApkUpdate")

    Events("onProgress")

    Function("packageUri") { name: String ->
      Uri.fromFile(ApkDownload(context).packageFile(name)).toString()
    }

    AsyncFunction("download").Coroutine {
        url: String,
        name: String,
        allowMetered: Boolean,
        replaceMetered: Boolean
      ->
      val downloader = ApkDownload(context)
      // 认领要和随后的取消保持调用顺序，只有轮询和复制换到 IO 线程。
      val id = downloader.claim(url, name, allowMetered, replaceMetered)
      withContext(Dispatchers.IO) {
        downloader.watch(id, name) { bytes, total, waiting ->
          sendEvent("onProgress", mapOf("bytes" to bytes, "total" to total, "waiting" to waiting))
        }
      }
    }

    AsyncFunction("cancel") { ApkDownload(context).cancel() }

    AsyncFunction("discard") { ApkDownload(context).discard() }

    // 后台时 JS 定时器停摆，宽限期只能在这里等。
    AsyncFunction("delay").Coroutine { milliseconds: Long -> delay(milliseconds) }

    AsyncFunction("prepareInstall").Coroutine { uri: String ->
      withContext(Dispatchers.IO) { prepareInstall(context, File(URI(uri))) }
    }

    AsyncFunction("commitInstall").Coroutine { session: Int ->
      withContext(Dispatchers.IO) { commitInstall(context, session) }
    }

    AsyncFunction("abandonInstall") { session: Int -> abandonInstall(context, session) }
  }
}
