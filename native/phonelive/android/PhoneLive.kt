package dev.mygo

import android.annotation.SuppressLint
import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.PorterDuff
import android.graphics.PorterDuffXfermode
import android.graphics.RectF
import android.graphics.drawable.Icon
import android.net.ConnectivityManager
import android.net.Network
import android.net.Uri
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import android.os.SystemClock
import android.provider.Settings
import android.util.Log
import org.json.JSONObject

// The phone app out of sight (native/phonelive). Its Go code is the app itself, started with no
// Activity (HostImpl.startHeadless), so what it does while hidden is what it does on the screen.

private const val TAG = "PhoneLive"

/** What the service, the receiver and the plugin share. */
internal object PhoneLive {
    const val BEAT = "dev.mygo.PHONE_LIVE_BEAT"
    // How often the phone wakes the app to look at its lines; Android spaces them further as it sleeps.
    private const val BEAT_MS = 10L * 60 * 1000
    private const val AWAKE_MS = 15_000L

    /** Go listens: the app's code runs in this process. */
    @Volatile var listening = false
    @Volatile var running = false

    private fun prefs(c: Context) = c.getSharedPreferences("cookrew-phonelive", Context.MODE_PRIVATE)
    fun wanted(c: Context) = prefs(c).getBoolean("on", false)
    fun want(c: Context, on: Boolean) = prefs(c).edit().putBoolean("on", on).apply()

    /** Starts the service, or says why Android would not. */
    fun start(c: Context): Exception? = try {
        c.startForegroundService(Intent(c, PhoneLiveService::class.java))
        null
    } catch (e: Exception) {
        // Out of sight Android allows it only at the phone's start, after an update, or without the
        // battery's limits. The app opened next starts it.
        Log.w(TAG, "the service was not started", e)
        e
    }

    /** Holds the phone awake for a moment: a note is shown, a line is dialled. */
    fun awake(c: Context) {
        val pm = c.getSystemService(Context.POWER_SERVICE) as PowerManager
        pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "cookrew:line").apply { setReferenceCounted(false) }.acquire(AWAKE_MS)
    }

    fun beat(c: Context, anew: Boolean) {
        if (!listening) return
        awake(c)
        PluginHost.emit("phonelive", "beat", anew)
    }

    private fun alarm(c: Context) = PendingIntent.getBroadcast(
        c, 0, Intent(c, PhoneLiveReceiver::class.java).setAction(BEAT), PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    )

    fun schedule(c: Context) {
        val am = c.getSystemService(Context.ALARM_SERVICE) as AlarmManager
        am.setAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, SystemClock.elapsedRealtime() + BEAT_MS, alarm(c))
    }

    fun unschedule(c: Context) = (c.getSystemService(Context.ALARM_SERVICE) as AlarmManager).cancel(alarm(c))
}

/** The app's notifications. */
internal object PhoneLiveNotes {
    private const val AGENTS = "cookrew.agents"
    // Artifacts pop since 2026-12-24. Android keeps a channel at the importance it was made with, so
    // the quiet one they had until then is now for what is only put back.
    private const val ARTIFACTS = "cookrew.artifacts.told"
    private const val PUT_BACK = "cookrew.artifacts"
    private const val LINE = "cookrew.line"
    const val LINE_ID = 7
    private const val NOTE_ID = 8

    private fun nm(c: Context) = c.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager

    private fun channels(c: Context) {
        nm(c).createNotificationChannels(listOf(
            NotificationChannel(AGENTS, "Agents", NotificationManager.IMPORTANCE_HIGH).apply {
                description = "An agent needs you, or replied"
                enableVibration(true)
            },
            NotificationChannel(ARTIFACTS, "Artifacts", NotificationManager.IMPORTANCE_HIGH).apply {
                description = "An agent made or changed one"
                enableVibration(true)
            },
            NotificationChannel(PUT_BACK, "Still unread", NotificationManager.IMPORTANCE_LOW).apply {
                description = "Put back after Cookrew updated or started again"
            },
            NotificationChannel(LINE, "Connection", NotificationManager.IMPORTANCE_MIN).apply {
                description = "Keeps this phone connected to your machines"
                setShowBadge(false)
            },
        ))
    }

    private fun open(c: Context, id: String): PendingIntent {
        val i = Intent(c, MyGoActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        if (id.isNotEmpty()) i.putExtra("mygo.notification", id)
        return PendingIntent.getActivity(c, id.hashCode(), i, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
    }

    /** What the service has to show for running. */
    fun line(c: Context): Notification {
        channels(c)
        val version = runCatching { c.packageManager.getPackageInfo(c.packageName, 0).versionName }.getOrNull() ?: ""
        return Notification.Builder(c, LINE)
            .setSmallIcon(mark(c))
            .setContentTitle("Connected to your machines")
            .setContentText("Cookrew $version")
            .setContentIntent(open(c, ""))
            .setOngoing(true)
            .setShowWhen(false)
            .setCategory(Notification.CATEGORY_SERVICE)
            .build()
    }

    fun post(c: Context, n: JSONObject, again: Boolean) {
        val nm = nm(c)
        if (!nm.areNotificationsEnabled()) throw PluginFailure("Denied", "notifications are not allowed")
        val key = n.getString("key")
        if (again && nm.activeNotifications.any { it.id == NOTE_ID && it.tag == key }) return
        channels(c)
        val title = n.optString("title")
        val place = n.optString("place")
        val text = n.optString("text").ifEmpty { "in $place" }
        val channel = if (again) PUT_BACK else if (n.optBoolean("artifact")) ARTIFACTS else AGENTS
        val at = n.optLong("at", System.currentTimeMillis())
        fun base() = Notification.Builder(c, channel)
            .setSmallIcon(mark(c))
            .setContentTitle(title)
            .setWhen(at)
            .setShowWhen(true)
            .setContentIntent(open(c, n.optString("id")))
            .setAutoCancel(true)
            .setCategory(Notification.CATEGORY_MESSAGE)
        val note = base()
            .setContentText(text)
            .setSubText(place)
            .setStyle(Notification.BigTextStyle().bigText(text))
            // A locked phone that hides what is private says who, and not what.
            .setVisibility(Notification.VISIBILITY_PRIVATE)
            .setPublicVersion(base().setContentText(place).build())
            .build()
        nm.notify(key, NOTE_ID, note)
    }

    fun take(c: Context, key: String) = nm(c).cancel(key, NOTE_ID)

    fun takeAll(c: Context) {
        for (n in nm(c).activeNotifications) if (n.id == NOTE_ID) nm(c).cancel(n.tag, NOTE_ID)
    }

    private var drawn: Icon? = null

    /** The status bar's mark, one colour as Android wants it: a face in a speech bubble. */
    private fun mark(c: Context): Icon = drawn ?: run {
        val s = (24 * c.resources.displayMetrics.density).toInt().coerceAtLeast(24)
        val u = s / 24f
        val b = Bitmap.createBitmap(s, s, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(b)
        val p = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.WHITE }
        canvas.drawRoundRect(RectF(2 * u, 3 * u, 22 * u, 18 * u), 6 * u, 6 * u, p)
        val tail = android.graphics.Path().apply {
            moveTo(7 * u, 17 * u)
            lineTo(7 * u, 22 * u)
            lineTo(13 * u, 17 * u)
            close()
        }
        canvas.drawPath(tail, p)
        p.xfermode = PorterDuffXfermode(PorterDuff.Mode.CLEAR)
        canvas.drawRoundRect(RectF(7 * u, 8 * u, 9.6f * u, 13 * u), 1.3f * u, 1.3f * u, p)
        canvas.drawRoundRect(RectF(14.4f * u, 8 * u, 17 * u, 13 * u), 1.3f * u, 1.3f * u, p)
        Icon.createWithBitmap(b).also { drawn = it }
    }
}

/** Keeps the process, and so the app's lines, for as long as notifications are on. */
class PhoneLiveService : Service() {
    private var network: ConnectivityManager.NetworkCallback? = null

    override fun onBind(i: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        try {
            if (Build.VERSION.SDK_INT >= 34) {
                startForeground(PhoneLiveNotes.LINE_ID, PhoneLiveNotes.line(this), ServiceInfo.FOREGROUND_SERVICE_TYPE_REMOTE_MESSAGING)
            } else {
                startForeground(PhoneLiveNotes.LINE_ID, PhoneLiveNotes.line(this))
            }
        } catch (e: Exception) {
            Log.w(TAG, "Android did not take the service", e)
            stopSelf()
            return
        }
        PhoneLive.running = true
        HostImpl.startHeadless(applicationContext)
        PhoneLive.schedule(this)
        followNetwork()
    }

    override fun onStartCommand(i: Intent?, flags: Int, id: Int): Int {
        if (!PhoneLive.wanted(this)) {
            stopSelf()
            return START_NOT_STICKY
        }
        return START_STICKY
    }

    /** Another network than the last one: what was open on it is gone, and nothing says so. */
    private fun followNetwork() {
        val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
        val seen = object : ConnectivityManager.NetworkCallback() {
            private var on: Network? = null
            override fun onAvailable(n: Network) {
                val first = on == null
                val same = on == n
                on = n
                if (!first && !same) PhoneLive.beat(applicationContext, true)
            }
        }
        runCatching { cm.registerDefaultNetworkCallback(seen) }.onSuccess { network = seen }
    }

    override fun onDestroy() {
        PhoneLive.running = false
        network?.let { n -> runCatching { (getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager).unregisterNetworkCallback(n) } }
        super.onDestroy()
    }
}

/** The phone started, the app was updated, or the alarm rang. */
class PhoneLiveReceiver : BroadcastReceiver() {
    override fun onReceive(c: Context, i: Intent) {
        val app = c.applicationContext
        if (!PhoneLive.wanted(app)) return
        if (!PhoneLive.running) PhoneLive.start(app)
        if (i.action == PhoneLive.BEAT) {
            PhoneLive.schedule(app)
            PhoneLive.beat(app, false)
        }
    }
}

class PhoneLivePlugin : MyGoPlugin {
    private val ctx: Context get() = PluginHost.context

    override fun call(method: String, args: JSONObject, reply: PluginReply) {
        when (method) {
            "state" -> {
                PhoneLive.listening = true
                // An Activity there is on the screen, or tells Go itself as it leaves it.
                reply.success(JSONObject().put("showing", PluginHost.activity != null).put("unrestricted", unrestricted()))
            }
            "start" -> {
                PhoneLive.want(ctx, true)
                val e = if (PhoneLive.running) null else PhoneLive.start(ctx)
                if (e == null) reply.success(null) else reply.failure(PluginFailure("NotStarted", e.toString()))
            }
            "stop" -> {
                PhoneLive.want(ctx, false)
                PhoneLive.unschedule(ctx)
                ctx.stopService(Intent(ctx, PhoneLiveService::class.java))
                reply.success(null)
            }
            "post" -> {
                PhoneLive.awake(ctx)
                PhoneLiveNotes.post(ctx, args.getJSONObject("note"), args.optBoolean("again"))
                reply.success(null)
            }
            "take" -> {
                val keys = args.getJSONArray("keys")
                for (i in 0 until keys.length()) PhoneLiveNotes.take(ctx, keys.getString(i))
                reply.success(null)
            }
            "takeAll" -> {
                PhoneLiveNotes.takeAll(ctx)
                reply.success(null)
            }
            "unrestricted" -> ask(reply)
            else -> reply.failure(PluginFailure("NoMethod", method))
        }
    }

    private fun unrestricted() =
        (ctx.getSystemService(Context.POWER_SERVICE) as PowerManager).isIgnoringBatteryOptimizations(ctx.packageName)

    // The app's one job out of sight is to be told, which is what this question is for.
    @SuppressLint("BatteryLife")
    private fun ask(reply: PluginReply) {
        if (unrestricted()) {
            reply.success(null)
            return
        }
        val page = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + ctx.packageName))
        PluginHost.startForResult(page) { _, _ -> reply.success(null) }
    }
}
