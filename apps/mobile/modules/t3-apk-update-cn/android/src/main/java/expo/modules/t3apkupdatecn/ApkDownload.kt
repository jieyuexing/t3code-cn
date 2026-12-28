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
  fun claim(url: String, name: String, allowMetered: Boolean, replaceMetered: Boolean): Long {
    // 同名的临时文件可能正在复制，留着。
    packageFile(name).parentFile?.listFiles()
      ?.filterNot { it.name.startsWith(name) }
      ?.forEach { it.delete() }
    val jobs = jobs()
    val kept = jobs.firstOrNull { job ->
      job.name == name &&
        job.status != DownloadManager.STATUS_FAILED &&
        // 换了来源而旧来源一个字节都没下到。
        !(job.url != url && job.bytes <= 0) &&
        // 要用流量而旧任务只等 Wi-Fi：没下到东西，或用户确认丢掉已下部分时才换。
        !(
          allowMetered && job.wifiOnly && connectivity.isActiveNetworkMetered &&
            (replaceMetered || job.bytes <= 0)
          )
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

  /**
   * 盯着认领到的任务直到结束：`done`、`cancelled`，或代表网络下不来的 `failed`。
   * 空间不足、写盘失败等本机错误抛出，免得被当成换来源的理由。
   */
  suspend fun watch(
    id: Long,
    name: String,
    onProgress: (bytes: Long, total: Long, waiting: String?) -> Unit
  ): String {
    var result: String? = null
    while (result == null) {
      val job = jobs().firstOrNull { it.id == id }
      result = when {
        // 同一任务的另一处轮询可能已经挪走了包。
        job == null -> if (packageFile(name).isFile) "done" else "cancelled"
        job.status == DownloadManager.STATUS_SUCCESSFUL -> collect(job)
        job.status == DownloadManager.STATUS_FAILED -> fail(job)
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

  private fun fail(job: Job): String {
    remove(listOf(job))
    check(job.reason !in LOCAL_ERRORS) { "download failed locally: ${job.reason}" }
    return "failed"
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
    val directory = checkNotNull(target.parentFile)
    check(directory.isDirectory || directory.mkdirs()) { "cannot create $directory" }
    // 先写临时文件再改名：正式文件名下只会是完整的包。
    val partial = File.createTempFile(job.name, ".partial", directory)
    val moved = runCatching {
      val source = checkNotNull(manager.getUriForDownloadedFile(job.id))
      checkNotNull(context.contentResolver.openInputStream(source)).use { input ->
        partial.outputStream().use { input.copyTo(it) }
      }
      check(partial.renameTo(target)) { "cannot move $partial" }
    }
    partial.delete()
    // 复制失败时任务留着，下次直接再挪，不用重下。
    if (!target.isFile) moved.getOrThrow()
    remove(listOf(job))
    return "done"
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
    val LOCAL_ERRORS = setOf(
      DownloadManager.ERROR_INSUFFICIENT_SPACE,
      DownloadManager.ERROR_DEVICE_NOT_FOUND,
      DownloadManager.ERROR_FILE_ERROR,
      DownloadManager.ERROR_FILE_ALREADY_EXISTS
    )
  }
}
