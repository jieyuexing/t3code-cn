package expo.modules.t3apkupdatecn

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageInstaller
import android.os.Build
import androidx.annotation.RequiresApi
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.ProcessLifecycleOwner
import java.io.File
import kotlinx.coroutines.CompletableDeferred

private const val ACTION_STATUS = "expo.modules.t3apkupdatecn.INSTALL_STATUS"

/**
 * 任一界面还没停止就算看得见：分屏时焦点在另一侧、画中画都算。
 * 不看进程重要性：有前台服务时它把看得见和看不见的都报成同一档。
 */
internal fun isVisible(): Boolean =
  ProcessLifecycleOwner.get().lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)

/** 免确认安装的前提；缺了它一定要用户确认，不值得写会话。 */
internal fun canAutoInstall(context: Context): Boolean =
  Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
    context.packageManager.canRequestPackageInstalls()

/** 把包写进安装会话，返回会话号。写入要几秒，和提交分开，调用方在提交前还能反悔。 */
@RequiresApi(Build.VERSION_CODES.S)
internal fun prepareInstall(context: Context, apk: File): Int {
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
 * `needs-user` 系统要用户确认，`foreground` 界面又看得见了、没有提交，`failed` 系统拒绝。
 * 没装成、抛错或协程取消都会释放会话。
 */
@RequiresApi(Build.VERSION_CODES.S)
internal suspend fun commitInstall(context: Context, id: Int): String {
  var outcome = "failed"
  try {
    outcome = context.packageManager.packageInstaller.openSession(id).use { session ->
      if (isVisible()) "foreground" else commit(context, session, id)
    }
  } finally {
    if (outcome != "installed") abandonInstall(context, id)
  }
  return outcome
}

@RequiresApi(Build.VERSION_CODES.S)
private suspend fun commit(context: Context, session: PackageInstaller.Session, id: Int): String {
  val status = CompletableDeferred<Int>()
  val receiver = object : BroadcastReceiver() {
    override fun onReceive(ignored: Context, intent: Intent) {
      if (intent.getIntExtra(PackageInstaller.EXTRA_SESSION_ID, -1) != id) return
      status.complete(
        intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)
      )
    }
  }
  val filter = IntentFilter(ACTION_STATUS)
  ContextCompat.registerReceiver(context, receiver, filter, ContextCompat.RECEIVER_NOT_EXPORTED)
  try {
    // 系统要往里塞结果，PendingIntent 必须可变，因此限定发给自己。
    val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE
    val callback = Intent(ACTION_STATUS).setPackage(context.packageName)
    session.commit(PendingIntent.getBroadcast(context, id, callback, flags).intentSender)
    return when (status.await()) {
      PackageInstaller.STATUS_SUCCESS -> "installed"
      PackageInstaller.STATUS_PENDING_USER_ACTION -> "needs-user"
      else -> "failed"
    }
  } finally {
    context.unregisterReceiver(receiver)
  }
}
