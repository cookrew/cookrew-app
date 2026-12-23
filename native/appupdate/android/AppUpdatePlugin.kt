package dev.mygo

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageInstaller
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import org.json.JSONObject
import java.io.File

// The app's own update on Android (native/appupdate), through PackageInstaller. state says what the
// phone allows; allow opens its "Install unknown apps" page; install writes the APK to a session and
// commits it: now (the app is replaced, so an answer is a failure), quietly (now, but never with a
// question: an app that lives out of sight, PhoneLive, which starts itself again), or alone, once Android finds the
// app has not been in use for a while, most often as the phone lies idle (Android 14, for an app that
// is its own installer).
class AppUpdatePlugin : MyGoPlugin {
    private val main = Handler(Looper.getMainLooper())
    private val ctx: Context get() = PluginHost.context
    private val kept get() = ctx.getSharedPreferences("cookrew-appupdate", Context.MODE_PRIVATE)

    override fun call(method: String, args: JSONObject, reply: PluginReply) {
        when (method) {
            "state" -> reply.success(state())
            "allow" -> allow(reply)
            "install" -> install(File(args.optString("path")), args.optString("version"), args.optBoolean("alone"), args.optBoolean("quiet"), reply)
            "cancel" -> {
                dropSessions()
                reply.success(null)
            }
            else -> reply.failure(PluginFailure("NoMethod", method))
        }
    }

    private fun state() = JSONObject().put("allowed", allowed()).put("alone", allowed() && ownInstaller())

    private fun allowed() = ctx.packageManager.canRequestPackageInstalls()

    private fun ownInstaller(): Boolean {
        if (Build.VERSION.SDK_INT < 34) return false
        val by = runCatching { ctx.packageManager.getInstallSourceInfo(ctx.packageName).installingPackageName }.getOrNull()
        return by == ctx.packageName
    }

    private fun allow(reply: PluginReply) {
        if (allowed()) {
            reply.success(state())
            return
        }
        val page = Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + ctx.packageName))
        try {
            PluginHost.startForResult(page) { _, _ -> reply.success(state()) }
        } catch (e: Exception) {
            reply.failure(PluginFailure("Failed", e.toString()))
        }
    }

    private fun install(apk: File, version: String, alone: Boolean, quiet: Boolean, reply: PluginReply) {
        if (alone && Build.VERSION.SDK_INT < 34) {
            reply.failure(PluginFailure("Unsupported", "Android 14 installs an update alone"))
            return
        }
        if (alone && waiting(version)) {
            reply.success(null)
            return
        }
        Thread {
            val installer = ctx.packageManager.packageInstaller
            var id = -1
            try {
                // One session at a time: an older one, or the one waiting to install alone, goes.
                dropSessions()
                val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL)
                params.setAppPackageName(ctx.packageName)
                params.setSize(apk.length())
                if (Build.VERSION.SDK_INT >= 31) {
                    params.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
                }
                id = installer.createSession(params)
                installer.openSession(id).use { session ->
                    session.openWrite("cookrew.apk", 0, apk.length()).use { out ->
                        apk.inputStream().use { it.copyTo(out, 1 shl 16) }
                        session.fsync(out)
                    }
                    if (!alone) session.commit(listen(id, quiet, reply))
                }
                if (alone && Build.VERSION.SDK_INT >= 34) {
                    // Android's own commitSessionAfterInstallConstraintsAreMet commits from a receiver of
                    // this process: gone with it, and held while it is frozen until the person opens the
                    // app. AppUpdateReceiver is the manifest's, and wakes when the wait is over.
                    val notInUse = PackageInstaller.InstallConstraints.Builder()
                        .setAppNotForegroundRequired().setAppNotInteractingRequired().setAppNotTopVisibleRequired().build()
                    installer.waitForInstallConstraints(
                        listOf(ctx.packageName), notInUse, AppUpdateReceiver.sender(ctx, AppUpdateReceiver.READY, id), WAIT_MS
                    )
                    kept.edit().putInt("session", id).putString("version", version).putInt("boot", boot()).apply()
                    main.post { reply.success(null) }
                }
            } catch (e: Exception) {
                if (id >= 0) runCatching { installer.abandonSession(id) }
                main.post { reply.failure(PluginFailure("Failed", e.toString())) }
            }
        }.start()
    }

    private fun dropSessions() {
        kept.edit().clear().apply()
        val installer = ctx.packageManager.packageInstaller
        for (s in installer.mySessions) runCatching { installer.abandonSession(s.sessionId) }
    }

    // Whether Android already waits to install this version alone. The wait ends with a restart of the phone.
    private fun waiting(version: String): Boolean {
        val id = kept.getInt("session", -1)
        return id >= 0 && kept.getString("version", "") == version && kept.getInt("boot", -1) == boot() &&
            ctx.packageManager.packageInstaller.mySessions.any { it.sessionId == id }
    }

    private fun boot() = Settings.Global.getInt(ctx.contentResolver, Settings.Global.BOOT_COUNT, 0)

    // What a press comes to. A question of the system's is shown; to an app out of sight (quiet) it is a no.
    private fun listen(id: Int, quiet: Boolean, reply: PluginReply): android.content.IntentSender {
        val action = ctx.packageName + ".APP_UPDATE." + id
        val receiver = object : BroadcastReceiver() {
            override fun onReceive(c: Context, i: Intent) {
                val status = i.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)
                if (status == PackageInstaller.STATUS_PENDING_USER_ACTION && !quiet) {
                    @Suppress("DEPRECATION")
                    val ask = i.getParcelableExtra<Intent>(Intent.EXTRA_INTENT)
                    if (ask != null) {
                        val from = PluginHost.activity
                        if (from != null) from.startActivity(ask) else ctx.startActivity(ask.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                    }
                    return
                }
                runCatching { ctx.unregisterReceiver(this) }
                if (status != PackageInstaller.STATUS_SUCCESS) {
                    if (quiet) runCatching { ctx.packageManager.packageInstaller.abandonSession(id) }
                    reply.failure(PluginFailure("Status$status", i.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE) ?: ""))
                }
            }
        }
        val filter = IntentFilter(action)
        if (Build.VERSION.SDK_INT >= 33) {
            ctx.registerReceiver(receiver, filter, Context.RECEIVER_NOT_EXPORTED)
        } else {
            @Suppress("UnspecifiedRegisterReceiverFlag")
            ctx.registerReceiver(receiver, filter)
        }
        var flags = PendingIntent.FLAG_UPDATE_CURRENT
        if (Build.VERSION.SDK_INT >= 31) flags = flags or PendingIntent.FLAG_MUTABLE
        return PendingIntent.getBroadcast(ctx, id, Intent(action).setPackage(ctx.packageName), flags).intentSender
    }

    private companion object {
        // How long Android may wait for a moment the app is not in use: its own most, a week.
        const val WAIT_MS = 7L * 24 * 60 * 60 * 1000
    }
}
