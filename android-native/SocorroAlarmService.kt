package com.segurancafamiliar.app

import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.media.AudioAttributes
import android.media.MediaPlayer
import android.media.RingtoneManager
import android.os.Build
import android.os.IBinder
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import androidx.core.app.NotificationCompat

class SocorroAlarmService : Service() {

    companion object {
        const val CHANNEL_ID = BackgroundAlertEngine.ALARM_CHANNEL_ID
        const val NOTIF_ID = 9110
        const val ACTION_STOP_ALARM = "com.segurancafamiliar.app.STOP_ALARM"

        @Volatile
        var isRunning: Boolean = false
    }

    private var player: MediaPlayer? = null
    private var vibrator: Vibrator? = null

    override fun onCreate() {
        super.onCreate()
        ensureAlarmChannel()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP_ALARM) {
            val silencedId = intent.getStringExtra("checkInId") ?: ""
            if (silencedId.isNotBlank()) {
                BackgroundAlertEngine.markAlarmSilenced(this, silencedId)
            }
            stopAlarmPlayback()
            BackgroundAlertEngine.cancelDistressNotification(this)
            if (BackgroundAlertEngine.isTrackingEnabled(this)) {
                runCatching {
                    startService(
                        Intent(this, LocationForegroundService::class.java).apply {
                            action = LocationForegroundService.ACTION_STOP_FALLBACK_ALARM
                            putExtra("checkInId", silencedId)
                        }
                    )
                }
            }
            isRunning = false
            stopSelf()
            return START_NOT_STICKY
        }

        val checkInId = intent?.getStringExtra("checkInId") ?: ""
        val memberName = intent?.getStringExtra("memberName") ?: "Familiar"
        val deviceName = intent?.getStringExtra("deviceName") ?: "Celular"
        val message = intent?.getStringExtra("message") ?: "Pedido de Socorro ativo!"

        val notif = buildAlarmNotification(checkInId, memberName, deviceName, message)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(NOTIF_ID, notif, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK)
        } else {
            startForeground(NOTIF_ID, notif)
        }

        isRunning = true
        startAlarmPlayback()
        return START_STICKY
    }

    private fun startAlarmPlayback() {
        if (player?.isPlaying == true) return

        val alarmAttrs = AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_ALARM)
            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
            .build()

        // Try bundled R.raw.socorro_alarme first, otherwise fallback to system alarm ringtone
        val resId = resources.getIdentifier("socorro_alarme", "raw", packageName)
        runCatching {
            val mp = MediaPlayer()
            mp.setAudioAttributes(alarmAttrs)
            if (resId != 0) {
                val afd = resources.openRawResourceFd(resId)
                mp.setDataSource(afd.fileDescriptor, afd.startOffset, afd.length)
                afd.close()
            } else {
                val uri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM)
                    ?: RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE)
                if (uri != null) {
                    mp.setDataSource(this, uri)
                } else {
                    return@runCatching
                }
            }
            mp.isLooping = true
            mp.prepare()
            mp.start()
            player = mp
        }

        val pattern = longArrayOf(0, 500, 150, 500, 150, 500)
        vibrator = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            (getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as? VibratorManager)?.defaultVibrator
        } else {
            @Suppress("DEPRECATION")
            getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            vibrator?.vibrate(VibrationEffect.createWaveform(pattern, 0))
        } else {
            @Suppress("DEPRECATION")
            vibrator?.vibrate(pattern, 0)
        }
    }

    private fun stopAlarmPlayback() {
        runCatching {
            player?.stop()
            player?.release()
        }
        player = null
        runCatching { vibrator?.cancel() }
    }

    private fun ensureAlarmChannel() {
        BackgroundAlertEngine.ensureAlarmChannel(this)
    }

    private fun buildAlarmNotification(
        checkInId: String,
        memberName: String,
        deviceName: String,
        message: String
    ): Notification {
        val openIntent = PendingIntent.getActivity(
            this,
            1,
            Intent(this, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
                putExtra("checkInId", checkInId)
            },
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val stopIntent = PendingIntent.getService(
            this,
            2,
            Intent(this, SocorroAlarmService::class.java).apply {
                action = ACTION_STOP_ALARM
                putExtra("checkInId", checkInId)
            },
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle("SOCORRO! $memberName ($deviceName)")
            .setContentText(message)
            .setSmallIcon(android.R.drawable.ic_dialog_alert)
            .setCategory(NotificationCompat.CATEGORY_ALARM)
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setOngoing(true)
            .setFullScreenIntent(openIntent, true)
            .setContentIntent(openIntent)
            .addAction(android.R.drawable.ic_menu_close_clear_cancel, "Silenciar aqui", stopIntent)
            .build()
    }

    override fun onDestroy() {
        isRunning = false
        stopAlarmPlayback()
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null
}
