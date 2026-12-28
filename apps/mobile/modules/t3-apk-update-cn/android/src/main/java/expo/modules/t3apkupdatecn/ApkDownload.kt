package expo.modules.t3apkupdatecn

import android.app.DownloadManager
import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.Uri
import java.io.File
import kotlinx.coroutines.delay

/**
 * APK 交给系统 DownloadManager：进程被杀也继续下，断网后按 ETag 续传。
 * 任务以包名 `name` 认领，下完挪进应用缓存，之后的校验和安装只认这份副本。
 */
internal class ApkDownload(private val context: Context) {
  private val manager = context.getSystemService(DownloadManager::class.java)
  private val connectivity = context.getSystemService(ConnectivityManager::class.java)

  fun packageFile(name: String) = File(File(context.cacheDir, TAG), name)

  private data class Job(
    val id: Long,
    val name: String,
    val url: String,
    val wifiOnly: Boolean,
    val status: Int,
    val reason: Int,
    val bytes: Long,
    val total: Long
  )

  private fun jobs(): List<Job> =
    manager.query(DownloadManager.Query()).use { cursor ->
      fun column(name: String) = cursor.getColumnIndexOrThrow(name)
      buildList {
        while (cursor.moveToNext()) {
          // WebView 里触发的下载也在同一个应用名下，只认带标记的。
          val tag = cursor.getString(column(DownloadManager.COLUMN_DESCRIPTION)).orEmpty()
          if (!tag.startsWith(TAG)) continue
          add(
            Job(
              id = cursor.getLong(column(DownloadManager.COLUMN_ID)),
              name = cursor.getString(column(DownloadManager.COLUMN_TITLE)).orEmpty(),
              url = cursor.getString(column(DownloadManager.COLUMN_URI)).orEmpty(),
              wifiOnly = tag == WIFI_ONLY,
              status = cursor.getInt(column(DownloadManager.COLUMN_STATUS)),
              reason = cursor.getInt(column(DownloadManager.COLUMN_REASON)),
              bytes = cursor.getLong(column(DownloadManager.COLUMN_BYTES_DOWNLOADED_SO_FAR)),
              total = cursor.getLong(column(DownloadManager.COLUMN_TOTAL_SIZE_BYTES))
            )
          )
        }
      }
    }

  private fun remove(jobs: List<Job>) = jobs.forEach { manager.remove(it.id) }

  /** 接上同名的旧任务或新建一个；旧版本的任务和包一并丢掉。 */
  private fun claim(url: String, name: String, allowMetered: Boolean): Long {
    packageFile(name).parentFile?.listFiles()?.filter { it.name != name }?.forEach { it.delete() }
    val jobs = jobs()
    val kept = jobs.firstOrNull { job ->
      job.name == name &&
        job.status != DownloadManager.STATUS_FAILED &&
        // 换了来源而旧来源一个字节都没下到，或用户要求用流量而旧任务只等 Wi-Fi。
        !(job.url != url && job.bytes <= 0) &&
        !(allowMetered && job.wifiOnly && connectivity.isActiveNetworkMetered)
    }
    remove(jobs.filter { it !== kept })
    if (kept != null) return kept.id
    return manager.enqueue(
      DownloadManager.Request(Uri.parse(url))
        .setTitle(name)
        .setDescription(if (allowMetered) TAG else WIFI_ONLY)
        .setAllowedOverMetered(allowMetered)
        .setNotificationVisibility(DownloadManager.Request.VISIBILITY_HIDDEN)
        .setDestinationInExternalFilesDir(context, null, "$TAG/$name")
    )
  }

  /** 返回 `done`、`failed` 或 `cancelled`。 */
  suspend fun run(
    url: String,
    name: String,
    allowMetered: Boolean,
    onProgress: (bytes: Long, total: Long, waiting: String?) -> Unit
  ): String {
    val id = claim(url, name, allowMetered)
    var result: String? = null
    while (result == null) {
      val job = jobs().firstOrNull { it.id == id }
      result = when {
        job == null -> "cancelled"
        job.status == DownloadManager.STATUS_SUCCESSFUL -> collect(job)
        job.status == DownloadManager.STATUS_FAILED -> "failed".also { remove(listOf(job)) }
        // 连都连不上时让调用方换来源；任务留着，没有别的来源就由系统自己重试。
        job.status == DownloadManager.STATUS_PAUSED &&
          job.reason == DownloadManager.PAUSED_WAITING_TO_RETRY &&
          job.bytes <= 0 -> "failed"
        else -> {
          onProgress(job.bytes, job.total, waitingFor(job))
          delay(POLL_MS)
          null
        }
      }
    }
    return result
  }

  private fun waitingFor(job: Job): String? = when {
    job.status == DownloadManager.STATUS_RUNNING -> null
    // 一个网络都没有时系统也报“计费”，要先排除。
    !hasUsableNetwork() -> "network"
    job.wifiOnly && connectivity.isActiveNetworkMetered -> "wifi"
    job.status == DownloadManager.STATUS_PAUSED -> "network"
    else -> null
  }

  // 系统下载器只在验证过能上网的网络上开工，没验证过的网络等同断网。
  private fun hasUsableNetwork() = connectivity
    .getNetworkCapabilities(connectivity.activeNetwork)
    ?.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED) == true

  private fun collect(job: Job): String {
    val target = packageFile(job.name)
    target.parentFile?.mkdirs()
    // 先写临时文件再改名：正式文件名下只会是完整的包。
    val partial = File(target.path + ".partial")
    val copied = runCatching {
      val source = checkNotNull(manager.getUriForDownloadedFile(job.id))
      checkNotNull(context.contentResolver.openInputStream(source)).use { input ->
        partial.outputStream().use { input.copyTo(it) }
      }
    }
    remove(listOf(job))
    return if (copied.isSuccess && partial.renameTo(target)) "done" else "failed"
  }

  fun cancel() = remove(jobs())

  fun discard() {
    cancel()
    File(context.cacheDir, TAG).deleteRecursively()
  }

  private companion object {
    const val TAG = "t3-apk-update"
    const val WIFI_ONLY = "$TAG:wifi"
    const val POLL_MS = 500L
  }
}
