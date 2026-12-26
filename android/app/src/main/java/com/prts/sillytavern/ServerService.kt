package com.prts.sillytavern

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch

class ServerService : Service() {
    companion object {
        private const val CHANNEL_ID = "prts_server_channel"
        private const val NOTIF_ID = 1001
        const val ACTION_START = "com.prts.sillytavern.START"
        const val ACTION_STOP = "com.prts.sillytavern.STOP"

        fun start(context: Context) {
            val intent = Intent(context, ServerService::class.java).setAction(ACTION_START)
            ContextCompat.startForegroundService(context, intent)
        }

        fun stop(context: Context) {
            val intent = Intent(context, ServerService::class.java).setAction(ACTION_STOP)
            context.startService(intent)
        }
    }

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private var wakeLock: PowerManager.WakeLock? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        ensureChannel()
        val notif = buildNotification("PRTS-SillyTavern 正在启动…")
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            startForeground(NOTIF_ID, notif, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
        } else {
            startForeground(NOTIF_ID, notif)
        }
        acquireWakeLock()

        scope.launch {
            var lastNotifMs = 0L
            var lastText = ""
            ServerController.state.collect { state ->
                val text = when (state) {
                    is ServerController.State.Preparing -> "${state.message} (${state.progress}%)"
                    ServerController.State.Starting -> "正在拉起本地 Node.js 酒馆服务…"
                    is ServerController.State.Running -> "运行中 (${state.url}) · 后台保活已开启"
                    is ServerController.State.Failed -> "服务启动失败，点此查看详情"
                    ServerController.State.Stopped -> "服务已停止"
                }
                val now = System.currentTimeMillis()
                val isProgressTick = state is ServerController.State.Preparing && state.progress in 1..99
                if (text != lastText && (!isProgressTick || now - lastNotifMs >= 450L)) {
                    lastNotifMs = now
                    lastText = text
                    val nm = getSystemService(NotificationManager::class.java)
                    nm.notify(NOTIF_ID, buildNotification(text))
                }
                if (state is ServerController.State.Stopped) {
                    stopSelf()
                }
            }
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_STOP -> {
                ServerController.stopAsync()
                stopSelf()
            }
            else -> {
                ServerController.start(this)
            }
        }
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        releaseWakeLock()
        scope.cancel()
        super.onDestroy()
    }

    private fun acquireWakeLock() {
        try {
            val pm = getSystemService(PowerManager::class.java)
            wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "PRTS-SillyTavern::ServerLock").apply {
                setReferenceCounted(false)
                acquire(6 * 60 * 60 * 1000L) // 6h safety timeout
            }
        } catch (_: Throwable) {
        }
    }

    private fun releaseWakeLock() {
        try {
            if (wakeLock?.isHeld == true) wakeLock?.release()
        } catch (_: Throwable) {
        }
        wakeLock = null
    }

    private fun ensureChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                "PRTS-SillyTavern 后台服务",
                NotificationManager.IMPORTANCE_LOW,
            ).apply {
                description = "保持本地酒馆与反代服务在熄屏和切后台时稳定运行"
                setShowBadge(false)
            }
            getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
        }
    }

    private fun buildNotification(text: String): Notification {
        val openIntent = PendingIntent.getActivity(
            this,
            0,
            Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val stopIntent = PendingIntent.getService(
            this,
            1,
            Intent(this, ServerService::class.java).setAction(ACTION_STOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle("PRTS-SillyTavern")
            .setContentText(text)
            .setOngoing(true)
            .setContentIntent(openIntent)
            .addAction(0, "停止服务", stopIntent)
            .build()
    }
}
