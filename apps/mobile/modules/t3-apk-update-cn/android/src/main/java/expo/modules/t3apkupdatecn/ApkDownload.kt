package expo.modules.t3apkupdatecn

import android.app.DownloadManager
import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.Uri
import java.io.File
import kotlinx.coroutines.delay

private const val TAG = "t3-apk-update"
private const val POLL_MS = 500L
private val ENDED = setOf(DownloadManager.STATUS_SUCCESSFUL, DownloadManager.STATUS_FAILED)
private val LOCAL_ERRORS = setOf(
  DownloadManager.ERROR_INSUFFICIENT_SPACE,
  DownloadManager.ERROR_DEVICE_NOT_FOUND,
  DownloadManager.ERROR_FILE_ERROR,
  DownloadManager.ERROR_FILE_ALREADY_EXISTS
)

/**
 * APK 交给系统 DownloadManager：进程被杀也继续下，断网后按 ETag 续传。
 * 任务描述里是 JS 写的身份标记，标题给人看。下完挪进应用缓存，之后的校验和安装只认这份副本。
 */
internal class ApkDownload(private val context: Context) {
  private val manager = context.getSystemService(DownloadManager::class.java)
  private val connectivity = context.getSystemService(ConnectivityManager::class.java)
  private val directory = File(context.cacheDir, TAG)

  fun packageFile(name: String) = File(directory, name)

  private data class Job(
    val id: Long,
    val tag: String,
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
              tag = tag,
              status = cursor.getInt(column(DownloadManager.COLUMN_STATUS)),
              reason = cursor.getInt(column(DownloadManager.COLUMN_REASON)),
              bytes = cursor.getLong(column(DownloadManager.COLUMN_BYTES_DOWNLOADED_SO_FAR)),
              total = cursor.getLong(column(DownloadManager.COLUMN_TOTAL_SIZE_BYTES))
            )
          )
        }
      }
    }

  fun tags(): List<String> = jobs().map { it.tag }

  /** 只留这个身份的任务和这个名字的包（连同正在复制的临时文件）；传空就全部移除。 */
  fun prune(tag: String?, name: String?) {
    jobs().filter { it.tag != tag }.forEach { manager.remove(it.id) }
    directory.listFiles()
      ?.filterNot { name != null && it.name.startsWith(name) }
      ?.forEach { it.delete() }
  }

  /** 接上同身份的任务，没有就新建。 */
  fun claim(tag: String, title: String, url: String, name: String, allowMetered: Boolean): Long {
    val (failed, usable) = jobs().filter { it.tag == tag }
      .partition { it.status == DownloadManager.STATUS_FAILED }
    failed.forEach { manager.remove(it.id) }
    usable.firstOrNull()?.let { return it.id }
    return manager.enqueue(
      DownloadManager.Request(Uri.parse(url))
        .setTitle(title)
        .setDescription(tag)
        .setAllowedOverMetered(allowMetered)
        .setNotificationVisibility(DownloadManager.Request.VISIBILITY_HIDDEN)
        .setDestinationInExternalFilesDir(context, null, "$TAG/$name")
    )
  }

  /**
   * 盯着任务直到结束：`done`、`cancelled`（任务被移除），或代表网络下不来的 `failed`。
   * 空间不足、写盘失败等本机错误抛出。连不上时一直等，由系统重试。
   */
  suspend fun watch(
    id: Long,
    name: String,
    allowMetered: Boolean,
    onProgress: (bytes: Long, total: Long, waiting: String?) -> Unit
  ): String {
    var job = find(id)
    while (job != null && job.status !in ENDED) {
      onProgress(job.bytes, job.total, waitingFor(job, allowMetered))
      delay(POLL_MS)
      job = find(id)
    }
    return when (job?.status) {
      null -> "cancelled"
      DownloadManager.STATUS_SUCCESSFUL -> {
        collect(id, name)
        "done"
      }
      else -> {
        manager.remove(id)
        check(job.reason !in LOCAL_ERRORS) { "download failed locally: ${job.reason}" }
        "failed"
      }
    }
  }

  private fun find(id: Long) = jobs().firstOrNull { it.id == id }

  private fun waitingFor(job: Job, allowMetered: Boolean): String? = when {
    job.status == DownloadManager.STATUS_RUNNING -> null
    // 一个网络都没有时系统也报“计费”，要先排除。
    !hasUsableNetwork() -> "network"
    !allowMetered && connectivity.isActiveNetworkMetered -> "wifi"
    job.status != DownloadManager.STATUS_PAUSED -> null
    job.reason == DownloadManager.PAUSED_WAITING_TO_RETRY -> "retry"
    else -> "network"
  }

  // 系统下载器只在验证过能上网的网络上开工，没验证过的网络等同断网。
  private fun hasUsableNetwork() = connectivity
    .getNetworkCapabilities(connectivity.activeNetwork)
    ?.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED) == true

  private fun collect(id: Long, name: String) {
    check(directory.isDirectory || directory.mkdirs()) { "cannot create $directory" }
    // 先写临时文件再改名：正式文件名下只会是完整的包。
    val partial = File.createTempFile(name, ".partial", directory)
    try {
      val source = checkNotNull(manager.getUriForDownloadedFile(id))
      checkNotNull(context.contentResolver.openInputStream(source)).use { input ->
        partial.outputStream().use { input.copyTo(it) }
      }
      check(partial.renameTo(packageFile(name))) { "cannot move $partial" }
    } finally {
      partial.delete()
    }
    manager.remove(id)
  }
}
