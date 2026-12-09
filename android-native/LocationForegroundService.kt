package com.segurancafamiliar.app

import android.Manifest
import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.media.AudioAttributes
import android.media.MediaPlayer
import android.media.RingtoneManager
import android.os.Build
import android.os.IBinder
import android.os.Looper
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import com.google.android.gms.location.FusedLocationProviderClient
import com.google.android.gms.location.LocationCallback
import com.google.android.gms.location.LocationRequest
import com.google.android.gms.location.LocationResult
import com.google.android.gms.location.LocationServices
import com.google.android.gms.location.Priority
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit

class LocationForegroundService : Service() {

    companion object {
        const val PREFS_NAME = BackgroundAlertEngine.PREFS_NAME
        const val KEY_CONFIG_JSON = BackgroundAlertEngine.KEY_CONFIG_JSON
        const val KEY_ENABLED = BackgroundAlertEngine.KEY_ENABLED
        const val KEY_NOTIFIED_EVENTS = BackgroundAlertEngine.KEY_NOTIFIED_EVENTS
        const val KEY_LAST_BRIDGE_ALARM_MS = BackgroundAlertEngine.KEY_LAST_BRIDGE_ALARM_MS
        const val CHANNEL_ID = "sf_location_tracking_channel"
        const val CHECKIN_CHANNEL_ID = BackgroundAlertEngine.CHECKIN_CHANNEL_ID
        const val NOTIF_ID = 4101
        const val ACTION_STOP = "com.segurancafamiliar.app.STOP_TRACKING"
        const val ACTION_REFRESH_TOKEN = "com.segurancafamiliar.app.REFRESH_TOKEN"
        const val ACTION_STOP_FALLBACK_ALARM = "com.segurancafamiliar.app.STOP_FALLBACK_ALARM"
        const val EXTRA_TOKEN = "id_token"
        const val FALLBACK_ALARM_NOTIF_ID = 9111

        fun ensureCheckInChannel(context: Context) {
            BackgroundAlertEngine.ensureCheckInChannel(context)
        }

        fun markAndCheckEventNotified(context: Context, eventId: String): Boolean {
            return BackgroundAlertEngine.markAndCheckEventNotified(context, eventId)
        }
    }

    private lateinit var fusedClient: FusedLocationProviderClient
    private val ioExecutor = Executors.newSingleThreadExecutor()
    private val pollScheduler: ScheduledExecutorService = Executors.newSingleThreadScheduledExecutor()
    private var pollFuture: ScheduledFuture<*>? = null
    private var locationCallback: LocationCallback? = null
    private var fallbackAlarmPlayer: MediaPlayer? = null
    private var fallbackVibrator: Vibrator? = null

    override fun onCreate() {
        super.onCreate()
        fusedClient = LocationServices.getFusedLocationProviderClient(this)
        ensureChannel()
        BackgroundAlertEngine.ensureCheckInChannel(this)
        BackgroundAlertEngine.ensureAlarmChannel(this)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_STOP -> {
                stopFallbackDistressAlarm()
                getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                    .edit()
                    .putBoolean(KEY_ENABLED, false)
                    .apply()
                BackgroundAlertEngine.cancelScheduledAlarm(this)
                BackgroundAlertEngine.cancelWorkManager(this)
                stopSelf()
                return START_NOT_STICKY
            }
            ACTION_STOP_FALLBACK_ALARM -> {
                val checkInId = intent.getStringExtra("checkInId") ?: ""
                if (checkInId.isNotBlank()) {
                    BackgroundAlertEngine.markAlarmSilenced(this, checkInId)
                }
                stopFallbackDistressAlarm()
                runCatching { stopService(Intent(this, SocorroAlarmService::class.java)) }
                return START_STICKY
            }
            ACTION_REFRESH_TOKEN -> {
                val newToken = intent.getStringExtra(EXTRA_TOKEN) ?: ""
                if (newToken.isNotBlank()) {
                    BackgroundAlertEngine.updateAuthTokens(this, newToken)
                }
            }
        }

        val cfg = BackgroundAlertEngine.readConfig(this)
        val sharingEnabled = cfg?.optBoolean("sharingEnabled", true) ?: true
        val hasLocPerm = hasLocationPermission()

        val notif = buildForegroundNotification(sharingEnabled)
        startForegroundSafely(notif, hasLocPerm && sharingEnabled)

        if (hasLocPerm && sharingEnabled) {
            startFusedUpdates()
        } else {
            locationCallback?.let { runCatching { fusedClient.removeLocationUpdates(it) } }
            locationCallback = null
        }

        startAlertPolling()
        BackgroundAlertEngine.scheduleNextAlarm(this, 25_000L)
        BackgroundAlertEngine.ensureWorkManagerScheduled(this)
        return START_STICKY
    }

    private fun hasLocationPermission(): Boolean {
        val fine = ContextCompat.checkSelfPermission(
            this,
            Manifest.permission.ACCESS_FINE_LOCATION
        ) == PackageManager.PERMISSION_GRANTED
        val coarse = ContextCompat.checkSelfPermission(
            this,
            Manifest.permission.ACCESS_COARSE_LOCATION
        ) == PackageManager.PERMISSION_GRANTED
        return fine || coarse
    }

    private fun startForegroundSafely(notif: Notification, useLocationType: Boolean) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            val fgsType = if (useLocationType) {
                ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION or ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
            } else {
                ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
            }
            val started = runCatching {
                startForeground(NOTIF_ID, notif, fgsType)
            }.isSuccess
            if (!started && useLocationType) {
                runCatching {
                    startForeground(NOTIF_ID, notif, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
                }
            }
        } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val fgsType = if (useLocationType) {
                ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION
            } else {
                ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
            }
            val started = runCatching {
                startForeground(NOTIF_ID, notif, fgsType)
            }.isSuccess
            if (!started) {
                runCatching { startForeground(NOTIF_ID, notif) }
            }
        } else {
            startForeground(NOTIF_ID, notif)
        }
    }

    @SuppressLint("MissingPermission")
    private fun startFusedUpdates() {
        locationCallback?.let { runCatching { fusedClient.removeLocationUpdates(it) } }

        val cfg = BackgroundAlertEngine.readConfig(this) ?: return
        val intervalMs = cfg.optLong("intervalMs", 60_000L).coerceAtLeast(15_000L)

        val req = LocationRequest.Builder(Priority.PRIORITY_HIGH_ACCURACY, intervalMs)
            .setMinUpdateIntervalMillis((intervalMs / 2L).coerceAtLeast(10_000L))
            .setMaxUpdateDelayMillis(intervalMs)
            .build()

        val cb = object : LocationCallback() {
            override fun onLocationResult(result: LocationResult) {
                val loc = result.lastLocation ?: return
                val activeCfg = BackgroundAlertEngine.readConfig(this@LocationForegroundService) ?: return
                if (!activeCfg.optBoolean("sharingEnabled", true)) return
                val speedKmh = if (loc.hasSpeed()) Math.round(loc.speed * 3.6f) else 0
                ioExecutor.execute {
                    BackgroundAlertEngine.uploadTelemetry(
                        this@LocationForegroundService,
                        activeCfg,
                        loc.latitude,
                        loc.longitude,
                        loc.accuracy.toDouble(),
                        speedKmh
                    )
                }
            }
        }
        locationCallback = cb
        runCatching {
            fusedClient.requestLocationUpdates(req, cb, Looper.getMainLooper())
        }
    }

    private fun startAlertPolling() {
        pollFuture?.cancel(false)
        pollFuture = pollScheduler.scheduleWithFixedDelay({
            runCatching {
                val outcome = BackgroundAlertEngine.pollOnce(this@LocationForegroundService)
                if (outcome != null) {
                    if (outcome.hasActiveIncomingDistress) {
                        val silenced = BackgroundAlertEngine.isAlarmSilenced(
                            this@LocationForegroundService,
                            outcome.activeCheckInId
                        )
                        if (!silenced && !SocorroAlarmService.isRunning) {
                            startFallbackDistressAlarm(
                                outcome.activeCheckInId,
                                outcome.activeMemberName.ifBlank { "Familiar" },
                                outcome.activeDeviceName.ifBlank { "Celular" },
                                outcome.activeMessage.ifBlank { "Pedido de Socorro!" }
                            )
                        }
                    } else {
                        val lastBridgeMs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                            .getLong(KEY_LAST_BRIDGE_ALARM_MS, 0L)
                        if ((System.currentTimeMillis() - lastBridgeMs) > 25_000L) {
                            stopFallbackDistressAlarm()
                        }
                    }
                }
            }
        }, 2L, 20L, TimeUnit.SECONDS)
    }

    private fun startFallbackDistressAlarm(
        checkInId: String,
        memberName: String,
        deviceName: String,
        message: String
    ) {
        if (fallbackAlarmPlayer?.isPlaying == true) return
        if (!BackgroundAlertEngine.markAndCheckEventNotified(this, "fallback_notif_${checkInId}")) {
            BackgroundAlertEngine.postDistressNotification(
                this,
                checkInId.ifBlank { "fallback" },
                memberName,
                deviceName,
                message
            )
        }
        val alarmAttrs = AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_ALARM)
            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
            .build()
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
            fallbackAlarmPlayer = mp
        }
        val pattern = longArrayOf(0, 500, 150, 500, 150, 500)
        fallbackVibrator = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            (getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as? VibratorManager)?.defaultVibrator
        } else {
            @Suppress("DEPRECATION")
            getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            fallbackVibrator?.vibrate(VibrationEffect.createWaveform(pattern, 0))
        } else {
            @Suppress("DEPRECATION")
            fallbackVibrator?.vibrate(pattern, 0)
        }
    }

    private fun stopFallbackDistressAlarm() {
        runCatching {
            fallbackAlarmPlayer?.stop()
            fallbackAlarmPlayer?.release()
        }
        fallbackAlarmPlayer = null
        runCatching { fallbackVibrator?.cancel() }
        BackgroundAlertEngine.cancelDistressNotification(this)
        runCatching {
            val nm = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
            nm?.cancel(FALLBACK_ALARM_NOTIF_ID)
        }
    }

    private fun ensureChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val nm = getSystemService(NotificationManager::class.java)
            val channel = NotificationChannel(
                CHANNEL_ID,
                "Rastreamento e Alertas Ativos",
                NotificationManager.IMPORTANCE_LOW
            ).apply {
                description = "Mantém o monitoramento de Socorro, check-ins e localização em segundo plano."
                setShowBadge(false)
            }
            nm.createNotificationChannel(channel)
        }
    }

    private fun buildForegroundNotification(sharingEnabled: Boolean): Notification {
        val openIntent = PendingIntent.getActivity(
            this,
            0,
            Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val text = if (sharingEnabled) {
            "Compartilhando posição e monitorando pedidos de socorro e check-ins."
        } else {
            "Monitorando pedidos de socorro e check-ins da família (GPS pausado)."
        }
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle("Segurança Familiar ativa")
            .setContentText(text)
            .setSmallIcon(android.R.drawable.ic_menu_mylocation)
            .setOngoing(true)
            .setContentIntent(openIntent)
            .build()
    }

    override fun onTaskRemoved(rootIntent: Intent?) {
        if (BackgroundAlertEngine.isTrackingEnabled(applicationContext)) {
            BackgroundAlertEngine.scheduleNextAlarm(applicationContext, 3_000L)
            BackgroundAlertEngine.ensureWorkManagerScheduled(applicationContext)
        }
        super.onTaskRemoved(rootIntent)
    }

    override fun onDestroy() {
        stopFallbackDistressAlarm()
        pollFuture?.cancel(true)
        runCatching { pollScheduler.shutdownNow() }
        locationCallback?.let { runCatching { fusedClient.removeLocationUpdates(it) } }
        if (BackgroundAlertEngine.isTrackingEnabled(applicationContext)) {
            BackgroundAlertEngine.scheduleNextAlarm(applicationContext, 5_000L)
        }
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null
}
