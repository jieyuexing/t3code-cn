package expo.modules.t3apkupdatecn

import android.app.ActivityManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageInstaller
import android.os.Build
import androidx.annotation.RequiresApi
import androidx.core.content.ContextCompat
import java.io.File
import kotlin.coroutines.resume
import kotlinx.coroutines.suspendCancellableCoroutine

private const val ACTION_STATUS = "expo.modules.t3apkupdatecn.INSTALL_STATUS"

/**
 * 把包写进免确认安装会话，返回会话号；系统要用户确认时返回 null。
 * 写入要几秒，和提交分开，调用方在提交前还能反悔。
 */
internal fun prepareInstall(context: Context, apk: File): Int? =
  if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
    context.packageManager.canRequestPackageInstalls()
  ) {
    writeSession(context, apk)
  } else {
    null
  }

@RequiresApi(Build.VERSION_CODES.S)
private fun writeSession(context: Context, apk: File): Int {
  val installer = context.packageManager.packageInstaller
  // 上次中断留下的会话占着空间。
  installer.mySessions.forEach { abandonInstall(context, it.sessionId) }
  val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL)
  params.setAppPackageName(context.packageName)
  params.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
  val id = installer.createSession(params)
  val written = runCatching {
    installer.openSession(id).use { session ->
      apk.inputStream().use { input ->
        session.openWrite("base.apk", 0, apk.length()).use { output ->
          input.copyTo(output)
          session.fsync(output)
        }
      }
    }
  }
  if (written.isFailure) abandonInstall(context, id)
  written.getOrThrow()
  return id
}

internal fun abandonInstall(context: Context, id: Int) {
  runCatching { context.packageManager.packageInstaller.abandonSession(id) }
}

/**
 * 提交安装会话。装上后系统直接结束进程，走到返回值的都是没装成：
 * `needs-user` 系统要用户确认，`foreground` 应用又回到前台，`failed` 系统拒绝。
 */
internal suspend fun commitInstall(context: Context, id: Int): String {
  if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return "failed"
  val outcome = context.packageManager.packageInstaller.openSession(id).use { session ->
    if (isForeground()) "foreground" else commit(context, session, id)
  }
  if (outcome != "installed") abandonInstall(context, id)
  return outcome
}

private fun isForeground(): Boolean {
  val process = ActivityManager.RunningAppProcessInfo()
  ActivityManager.getMyMemoryState(process)
  return process.importance == ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND
}

@RequiresApi(Build.VERSION_CODES.S)
private suspend fun commit(context: Context, session: PackageInstaller.Session, id: Int): String =
  suspendCancellableCoroutine { continuation ->
    val receiver = object : BroadcastReceiver() {
      override fun onReceive(ignored: Context, intent: Intent) {
        if (intent.getIntExtra(PackageInstaller.EXTRA_SESSION_ID, -1) != id) return
        context.unregisterReceiver(this)
        continuation.resume(
          when (
            intent.getIntExtra(
              PackageInstaller.EXTRA_STATUS,
              PackageInstaller.STATUS_FAILURE
            )
          ) {
            PackageInstaller.STATUS_SUCCESS -> "installed"
            PackageInstaller.STATUS_PENDING_USER_ACTION -> "needs-user"
            else -> "failed"
          }
        )
      }
    }
    ContextCompat.registerReceiver(
      context,
      receiver,
      IntentFilter(ACTION_STATUS),
      ContextCompat.RECEIVER_NOT_EXPORTED
    )
    // 系统要往里塞结果，PendingIntent 必须可变，因此限定发给自己。
    val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE
    val status = Intent(ACTION_STATUS).setPackage(context.packageName)
    session.commit(PendingIntent.getBroadcast(context, id, status, flags).intentSender)
  }
