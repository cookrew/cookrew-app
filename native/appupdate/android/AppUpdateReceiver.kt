package dev.mygo

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentSender
import android.content.pm.PackageInstaller
import android.os.Build
import android.util.Log

// The end of AppUpdatePlugin's wait to install alone: Android wakes it, whether or not the app still
// runs, once the app is not in use, and it commits the session the app wrote. A wait that ran out, or
// an install Android would ask the person about, is left for the next look or a press.
class AppUpdateReceiver : BroadcastReceiver() {
    override fun onReceive(ctx: Context, i: Intent) {
        val id = i.getIntExtra(SESSION, -1)
        if (i.action != READY) {
            Log.i(TAG, "update session $id: status ${i.getIntExtra(PackageInstaller.EXTRA_STATUS, -1)}")
            return
        }
        if (Build.VERSION.SDK_INT < 34) return
        val result = i.getParcelableExtra(
            PackageInstaller.EXTRA_INSTALL_CONSTRAINTS_RESULT, PackageInstaller.InstallConstraintsResult::class.java
        )
        if (result == null || !result.areAllConstraintsSatisfied()) return
        try {
            ctx.packageManager.packageInstaller.openSession(id).use { it.commit(sender(ctx, DONE, id)) }
        } catch (e: Exception) {
            Log.w(TAG, "update session $id was not committed", e)
        }
    }

    companion object {
        const val READY = "dev.mygo.APP_UPDATE_READY"
        private const val DONE = "dev.mygo.APP_UPDATE_DONE"
        private const val SESSION = "session"
        private const val TAG = "AppUpdate"

        fun sender(ctx: Context, action: String, id: Int): IntentSender {
            val to = Intent(ctx, AppUpdateReceiver::class.java).setAction(action).putExtra(SESSION, id)
            return PendingIntent.getBroadcast(ctx, id, to, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE).intentSender
        }
    }
}
