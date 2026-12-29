package expo.modules.t3apkupdatecn

import android.net.Uri
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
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

    Function("jobs") { ApkDownload(context).tags() }

    AsyncFunction("prune") { tag: String?, name: String? -> ApkDownload(context).prune(tag, name) }

    AsyncFunction("download").Coroutine {
        tag: String,
        title: String,
        url: String,
        name: String
      ->
      val downloader = ApkDownload(context)
      // 认领要和前后的 prune 保持调用顺序，只有轮询和复制换到 IO 线程。
      val id = downloader.claim(tag, title, url, name)
      withContext(Dispatchers.IO) {
        downloader.watch(id, name) { bytes, total, waiting ->
          sendEvent(
            "onProgress",
            mapOf("tag" to tag, "bytes" to bytes, "total" to total, "waiting" to waiting)
          )
        }
      }
    }

    // 后台时 JS 定时器停摆，清单请求的限时只能在这里等。
    AsyncFunction("delay").Coroutine { milliseconds: Long -> delay(milliseconds) }
  }
}
