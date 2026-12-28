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
 * 免确认安装自己的新版。装上后系统直接结束进程，走到返回值的都是没装成：
 * `needs-user` 系统要用户确认，`foreground` 应用又回到前台，`failed` 系统拒绝。
 */
internal suspend fun installSilently(context: Context, apk: File): String =
  if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
    context.packageManager.canRequestPackageInstalls()
  ) {
    install(context, apk)
  } else {
    "needs-user"
  }

@RequiresApi(Build.VERSION_CODES.S)
private suspend fun install(context: Context, apk: File): String {
  val installer = context.packageManager.packageInstaller
  // 上次中断留下的会话占着空间。
  installer.mySessions.forEach { runCatching { installer.abandonSession(it.sessionId) } }
  val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL)
  params.setAppPackageName(context.packageName)
  params.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
  val id = installer.createSession(params)
  val outcome = installer.openSession(id).use { session ->
    apk.inputStream().use { input ->
      session.openWrite("base.apk", 0, apk.length()).use { output ->
        input.copyTo(output)
        session.fsync(output)
      }
    }
    if (isForeground()) "foreground" else commit(context, session, id)
  }
  if (outcome != "installed") runCatching { installer.abandonSession(id) }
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
