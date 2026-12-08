package com.segurancafamiliar.app

import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.media.AudioAttributes
import android.media.MediaPlayer
import android.media.RingtoneManager
import android.os.BatteryManager
import android.os.Build
import android.os.IBinder
import android.os.Looper
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import androidx.core.app.NotificationCompat
import com.google.android.gms.location.FusedLocationProviderClient
import com.google.android.gms.location.LocationCallback
import com.google.android.gms.location.LocationRequest
import com.google.android.gms.location.LocationResult
import com.google.android.gms.location.LocationServices
import com.google.android.gms.location.Priority
import org.json.JSONArray
import org.json.JSONObject
import java.io.OutputStreamWriter
import java.net.HttpURLConnection
import java.net.URL
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import java.util.concurrent.Executors

class LocationForegroundService : Service() {

    companion object {
        const val PREFS_NAME = "sf_native_tracking"
        const val KEY_CONFIG_JSON = "config_json"
        const val KEY_ENABLED = "tracking_enabled"
        const val KEY_NOTIFIED_EVENTS = "notified_event_ids"
        const val KEY_LAST_BRIDGE_ALARM_MS = "last_bridge_alarm_ms"
        const val CHANNEL_ID = "sf_location_tracking_channel"
        const val CHECKIN_CHANNEL_ID = "sf_family_checkins_channel"
        const val NOTIF_ID = 4101
        const val ACTION_STOP = "com.segurancafamiliar.app.STOP_TRACKING"
        const val ACTION_REFRESH_TOKEN = "com.segurancafamiliar.app.REFRESH_TOKEN"
        const val ACTION_STOP_FALLBACK_ALARM = "com.segurancafamiliar.app.STOP_FALLBACK_ALARM"
        const val EXTRA_TOKEN = "id_token"
        const val FALLBACK_ALARM_NOTIF_ID = 9111

        private val triggeredAlertIds = HashSet<String>()
        private val respondedRequestIds = HashSet<String>()
        private val notifiedLock = Any()

        fun ensureCheckInChannel(context: Context) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                val nm = context.getSystemService(NotificationManager::class.java)
                val channel = NotificationChannel(
                    CHECKIN_CHANNEL_ID,
                    "Check-ins e Zonas Seguras",
                    NotificationManager.IMPORTANCE_HIGH
                ).apply {
                    description = "Avisos de chegada, check-in e solicitações de posição da família."
                    enableVibration(true)
                }
                nm.createNotificationChannel(channel)
            }
        }

        fun markAndCheckEventNotified(context: Context, eventId: String): Boolean {
            if (eventId.isBlank()) return false
            synchronized(notifiedLock) {
                val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                val raw = prefs.getString(KEY_NOTIFIED_EVENTS, "[]") ?: "[]"
                val arr = runCatching { JSONArray(raw) }.getOrElse { JSONArray() }
                val list = ArrayList<String>(arr.length() + 1)
                for (i in 0 until arr.length()) {
                    val v = arr.optString(i)
                    if (v.isNotBlank()) list.add(v)
                }
                if (list.contains(eventId)) return true
                list.add(eventId)
                while (list.size > 120) {
                    list.removeAt(0)
                }
                prefs.edit().putString(KEY_NOTIFIED_EVENTS, JSONArray(list).toString()).apply()
                return false
            }
        }
    }

    private lateinit var fusedClient: FusedLocationProviderClient
    private val ioExecutor = Executors.newSingleThreadExecutor()
    private var locationCallback: LocationCallback? = null
    private var alertPollTimer: java.util.Timer? = null
    private var fallbackAlarmPlayer: MediaPlayer? = null
    private var fallbackVibrator: Vibrator? = null

    override fun onCreate() {
        super.onCreate()
        fusedClient = LocationServices.getFusedLocationProviderClient(this)
        ensureChannel()
        ensureCheckInChannel(this)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_STOP -> {
                stopFallbackDistressAlarm()
                getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                    .edit()
                    .putBoolean(KEY_ENABLED, false)
                    .apply()
                stopSelf()
                return START_NOT_STICKY
            }
            ACTION_STOP_FALLBACK_ALARM -> {
                stopFallbackDistressAlarm()
                return START_STICKY
            }
            ACTION_REFRESH_TOKEN -> {
                val newToken = intent.getStringExtra(EXTRA_TOKEN) ?: ""
                if (newToken.isNotBlank()) {
                    val prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                    val raw = prefs.getString(KEY_CONFIG_JSON, null)
                    if (!raw.isNullOrBlank()) {
                        runCatching {
                            val obj = JSONObject(raw)
                            obj.put("idToken", newToken)
                            prefs.edit().putString(KEY_CONFIG_JSON, obj.toString()).apply()
                        }
                    }
                }
            }
        }

        val notif = buildForegroundNotification()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(NOTIF_ID, notif, ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION)
        } else {
            startForeground(NOTIF_ID, notif)
        }

        startFusedUpdates()
        startAlertPolling()
        return START_STICKY
    }

    private fun readConfig(): JSONObject? {
        val prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        if (!prefs.getBoolean(KEY_ENABLED, false)) return null
        val raw = prefs.getString(KEY_CONFIG_JSON, null) ?: return null
        return runCatching { JSONObject(raw) }.getOrNull()
    }

    @SuppressLint("MissingPermission")
    private fun startFusedUpdates() {
        locationCallback?.let { fusedClient.removeLocationUpdates(it) }

        val cfg = readConfig() ?: return
        val intervalMs = cfg.optLong("intervalMs", 60_000L).coerceAtLeast(15_000L)

        // Fuses GPS satellites + nearby Wi-Fi networks + Mobile Cell Towers automatically
        val req = LocationRequest.Builder(Priority.PRIORITY_HIGH_ACCURACY, intervalMs)
            .setMinUpdateIntervalMillis((intervalMs / 2L).coerceAtLeast(10_000L))
            .setMaxUpdateDelayMillis(intervalMs)
            .build()

        val cb = object : LocationCallback() {
            override fun onLocationResult(result: LocationResult) {
                val loc = result.lastLocation ?: return
                val activeCfg = readConfig() ?: return
                val speedKmh = if (loc.hasSpeed()) Math.round(loc.speed * 3.6f) else 0
                ioExecutor.execute {
                    uploadTelemetryToFirestore(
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
        fusedClient.requestLocationUpdates(req, cb, Looper.getMainLooper())
    }

    private fun startAlertPolling() {
        alertPollTimer?.cancel()
        val timer = java.util.Timer(true)
        timer.scheduleAtFixedRate(object : java.util.TimerTask() {
            override fun run() {
                val cfg = readConfig() ?: return
                ioExecutor.execute {
                    pollActiveAlertsAndRequests(cfg)
                }
            }
        }, 3_000L, 15_000L)
        alertPollTimer = timer
    }

    private fun getBatterySnapshot(): Pair<Int, Boolean> {
        val bm = getSystemService(Context.BATTERY_SERVICE) as? BatteryManager
        val level = bm?.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY)?.coerceIn(0, 100) ?: 100
        val charging = bm?.isCharging ?: false
        return Pair(level, charging)
    }

    private fun isoNowUtc(): String {
        val sdf = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US)
        sdf.timeZone = TimeZone.getTimeZone("UTC")
        return sdf.format(Date())
    }

    private fun refreshIdToken(cfg: JSONObject): String? {
        val apiKey = cfg.optString("apiKey")
        val refreshToken = cfg.optString("refreshToken")
        if (apiKey.isBlank() || refreshToken.isBlank()) return null

        return runCatching {
            val endpoint = "https://securetoken.googleapis.com/v1/token?key=$apiKey"
            val payload = "grant_type=refresh_token&refresh_token=${java.net.URLEncoder.encode(refreshToken, "UTF-8")}"
            val conn = (URL(endpoint).openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                connectTimeout = 8000
                readTimeout = 8000
                doOutput = true
                setRequestProperty("Content-Type", "application/x-www-form-urlencoded")
            }
            OutputStreamWriter(conn.outputStream, Charsets.UTF_8).use { it.write(payload) }
            if (conn.responseCode !in 200..299) {
                conn.disconnect()
                return@runCatching null
            }
            val raw = conn.inputStream.bufferedReader().use { it.readText() }
            conn.disconnect()
            val res = JSONObject(raw)
            val newIdToken = res.optString("id_token")
            val newRefresh = res.optString("refresh_token")
            if (newIdToken.isNotBlank()) {
                cfg.put("idToken", newIdToken)
                if (newRefresh.isNotBlank()) cfg.put("refreshToken", newRefresh)
                getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                    .edit()
                    .putString(KEY_CONFIG_JSON, cfg.toString())
                    .apply()
                newIdToken
            } else {
                null
            }
        }.getOrNull()
    }

    private fun uploadTelemetryToFirestore(
        cfg: JSONObject,
        lat: Double,
        lng: Double,
        accuracy: Double,
        speedKmh: Int
    ) {
        val projectId = cfg.optString("projectId")
        val databaseId = cfg.optString("databaseId", "(default)")
        val circleId = cfg.optString("circleId")
        val deviceId = cfg.optString("deviceId")
        var idToken = cfg.optString("idToken")
        if (projectId.isBlank() || circleId.isBlank() || deviceId.isBlank() || idToken.isBlank()) return

        val (batteryLevel, isCharging) = getBatterySnapshot()
        val movementState = if (speedKmh >= 3) "moving" else "stationary"

        val docPath = "projects/$projectId/databases/$databaseId/documents/circles/$circleId/members/$deviceId"
        val endpoint = "https://firestore.googleapis.com/v1/projects/$projectId/databases/$databaseId/documents:commit"

        val fields = JSONObject().apply {
            put("lat", JSONObject().put("doubleValue", lat))
            put("lng", JSONObject().put("doubleValue", lng))
            put("accuracy", JSONObject().put("doubleValue", accuracy))
            put("batteryLevel", JSONObject().put("integerValue", batteryLevel.toString()))
            put("isCharging", JSONObject().put("booleanValue", isCharging))
            put("speedKmh", JSONObject().put("integerValue", speedKmh.toString()))
            put("movementState", JSONObject().put("stringValue", movementState))
            put("addressLabel", JSONObject().put("stringValue", "Atualização em tempo real (App Android)"))
            put("sharingEnabled", JSONObject().put("booleanValue", true))
        }

        val writeObj = JSONObject().apply {
            put("update", JSONObject().apply {
                put("name", docPath)
                put("fields", fields)
            })
            put("updateMask", JSONObject().put("fieldPaths", JSONArray(listOf(
                "lat", "lng", "accuracy", "batteryLevel", "isCharging",
                "speedKmh", "movementState", "addressLabel", "sharingEnabled"
            ))))
            put("updateTransforms", JSONArray().put(
                JSONObject().apply {
                    put("fieldPath", "updatedAt")
                    put("setToServerValue", "REQUEST_TIME")
                }
            ))
        }

        val body = JSONObject().put("writes", JSONArray().put(writeObj)).toString()
        fun postWithToken(token: String): Int {
            return runCatching {
                val conn = (URL(endpoint).openConnection() as HttpURLConnection).apply {
                    requestMethod = "POST"
                    connectTimeout = 8000
                    readTimeout = 8000
                    doOutput = true
                    setRequestProperty("Authorization", "Bearer $token")
                    setRequestProperty("Content-Type", "application/json; charset=UTF-8")
                }
                OutputStreamWriter(conn.outputStream, Charsets.UTF_8).use { it.write(body) }
                val code = conn.responseCode
                conn.disconnect()
                code
            }.getOrDefault(0)
        }

        val status = postWithToken(idToken)
        if (status == 401) {
            val renewed = refreshIdToken(cfg)
            if (!renewed.isNullOrBlank()) {
                postWithToken(renewed)
            }
        }
    }

    @SuppressLint("MissingPermission")
    private fun pollActiveAlertsAndRequests(cfg: JSONObject) {
        val projectId = cfg.optString("projectId")
        val databaseId = cfg.optString("databaseId", "(default)")
        val circleId = cfg.optString("circleId")
        val uid = cfg.optString("uid")
        val deviceId = cfg.optString("deviceId")
        var idToken = cfg.optString("idToken")
        if (projectId.isBlank() || circleId.isBlank() || uid.isBlank() || idToken.isBlank()) return

        val endpoint = "https://firestore.googleapis.com/v1/projects/$projectId/databases/$databaseId/documents/circles/$circleId:runQuery"
        val queryBody = JSONObject().apply {
            put("structuredQuery", JSONObject().apply {
                put("from", JSONArray().put(JSONObject().put("collectionId", "checkIns")))
                put("where", JSONObject().put("fieldFilter", JSONObject().apply {
                    put("field", JSONObject().put("fieldPath", "circleMemberUids"))
                    put("op", "ARRAY_CONTAINS")
                    put("value", JSONObject().put("stringValue", uid))
                }))
                put("limit", 500)
            })
        }.toString()

        fun fetchQuery(token: String): Pair<Int, String?> {
            return runCatching {
                val conn = (URL(endpoint).openConnection() as HttpURLConnection).apply {
                    requestMethod = "POST"
                    connectTimeout = 8000
                    readTimeout = 8000
                    doOutput = true
                    setRequestProperty("Authorization", "Bearer $token")
                    setRequestProperty("Content-Type", "application/json; charset=UTF-8")
                }
                OutputStreamWriter(conn.outputStream, Charsets.UTF_8).use { it.write(queryBody) }
                val code = conn.responseCode
                val text = if (code in 200..299) {
                    conn.inputStream.bufferedReader().use { it.readText() }
                } else {
                    null
                }
                conn.disconnect()
                Pair(code, text)
            }.getOrDefault(Pair(0, null))
        }

        runCatching {
            var (code, raw) = fetchQuery(idToken)
            if (code == 401) {
                val renewed = refreshIdToken(cfg)
                if (!renewed.isNullOrBlank()) {
                    idToken = renewed
                    val retried = fetchQuery(idToken)
                    code = retried.first
                    raw = retried.second
                }
            }
            val safeRaw = raw?.takeIf { it.isNotBlank() && code in 200..299 } ?: return@runCatching

            val arr = JSONArray(safeRaw)
            var hasActiveIncomingDistress = false
            val nowMs = System.currentTimeMillis()
            val isoFormat = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss", Locale.US).apply {
                timeZone = TimeZone.getTimeZone("UTC")
            }

            for (i in 0 until arr.length()) {
                val doc = arr.optJSONObject(i)?.optJSONObject("document") ?: continue
                val fields = doc.optJSONObject("fields") ?: continue
                val type = fields.optJSONObject("type")?.optString("stringValue") ?: ""
                val authorUid = fields.optJSONObject("authorUid")?.optString("stringValue") ?: ""
                val checkInId = fields.optJSONObject("checkInId")?.optString("stringValue") ?: ""
                val ackObj = fields.optJSONObject("acknowledgedAt")
                val ack = ackObj != null && !ackObj.has("nullValue")
                val createdTs = fields.optJSONObject("createdAt")?.optString("timestampValue") ?: ""
                val createdMs = runCatching {
                    isoFormat.parse(createdTs.take(19))?.time ?: nowMs
                }.getOrDefault(nowMs)

                if (authorUid == uid || ack) continue

                if (type == "attention" && (nowMs - createdMs) < 15 * 60 * 1000L) {
                    hasActiveIncomingDistress = true
                    if (!triggeredAlertIds.contains(checkInId)) {
                        triggeredAlertIds.add(checkInId)
                        val memberName = fields.optJSONObject("memberName")?.optString("stringValue") ?: "Familiar"
                        val deviceName = fields.optJSONObject("deviceName")?.optString("stringValue") ?: "Celular"
                        val message = fields.optJSONObject("message")?.optString("stringValue") ?: "Pedido de Socorro!"
                        val alarmIntent = Intent(this, SocorroAlarmService::class.java).apply {
                            putExtra("checkInId", checkInId)
                            putExtra("memberName", memberName)
                            putExtra("deviceName", deviceName)
                            putExtra("message", message)
                        }
                        val startedDedicated = runCatching {
                            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                                startForegroundService(alarmIntent)
                            } else {
                                startService(alarmIntent)
                            }
                        }.isSuccess
                        if (!startedDedicated) {
                            startFallbackDistressAlarm(memberName, deviceName, message)
                        }
                    }
                } else if ((type == "checkin" || type == "zone_entry") && (nowMs - createdMs) < 5 * 60 * 1000L) {
                    if (!markAndCheckEventNotified(this, checkInId)) {
                        val memberName = fields.optJSONObject("memberName")?.optString("stringValue") ?: "Familiar"
                        val deviceName = fields.optJSONObject("deviceName")?.optString("stringValue") ?: "Celular"
                        val message = fields.optJSONObject("message")?.optString("stringValue") ?: "Check-in registrado"
                        val title = if (type == "zone_entry") {
                            "Zona Segura · $memberName"
                        } else {
                            "Check-in · $memberName"
                        }
                        postFamilyNotification(checkInId, title, "$message ($deviceName)")
                    }
                } else if (type == "location_request" && (nowMs - createdMs) < 5 * 60 * 1000L) {
                    val targetDeviceId = fields.optJSONObject("targetDeviceId")?.optString("stringValue") ?: ""
                    if (targetDeviceId.isBlank() || targetDeviceId == deviceId) {
                        if (!respondedRequestIds.contains(checkInId)) {
                            respondedRequestIds.add(checkInId)
                            fusedClient.lastLocation.addOnSuccessListener { loc ->
                                if (loc != null) {
                                    ioExecutor.execute {
                                        uploadTelemetryToFirestore(cfg, loc.latitude, loc.longitude, loc.accuracy.toDouble(), 0)
                                    }
                                }
                            }
                        }
                        if (!markAndCheckEventNotified(this, checkInId)) {
                            val memberName = fields.optJSONObject("memberName")?.optString("stringValue") ?: "Familiar"
                            postFamilyNotification(
                                checkInId,
                                "Solicitação de Posição — $memberName",
                                "$memberName pediu sua localização atual."
                            )
                        }
                    }
                }
            }

            if (!hasActiveIncomingDistress) {
                val lastBridgeMs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                    .getLong(KEY_LAST_BRIDGE_ALARM_MS, 0L)
                if ((nowMs - lastBridgeMs) > 25_000L) {
                    runCatching { stopService(Intent(this, SocorroAlarmService::class.java)) }
                    stopFallbackDistressAlarm()
                }
            }
        }
    }

    private fun startFallbackDistressAlarm(
        memberName: String,
        deviceName: String,
        message: String
    ) {
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val ch = NotificationChannel(
                SocorroAlarmService.CHANNEL_ID,
                "Alertas de Socorro",
                NotificationManager.IMPORTANCE_HIGH
            ).apply {
                description = "Alarme sonoro contínuo para Pedido de Socorro da família."
                enableVibration(true)
                lockscreenVisibility = Notification.VISIBILITY_PUBLIC
                setBypassDnd(true)
            }
            nm.createNotificationChannel(ch)
        }
        val openIntent = PendingIntent.getActivity(
            this,
            9111,
            Intent(this, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
            },
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val stopIntent = PendingIntent.getService(
            this,
            9112,
            Intent(this, LocationForegroundService::class.java).apply {
                action = ACTION_STOP_FALLBACK_ALARM
            },
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val notif = NotificationCompat.Builder(this, SocorroAlarmService.CHANNEL_ID)
            .setContentTitle("SOCORRO! $memberName ($deviceName)")
            .setContentText(message)
            .setStyle(NotificationCompat.BigTextStyle().bigText(message))
            .setSmallIcon(android.R.drawable.ic_dialog_alert)
            .setCategory(NotificationCompat.CATEGORY_ALARM)
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setOngoing(true)
            .setFullScreenIntent(openIntent, true)
            .setContentIntent(openIntent)
            .addAction(android.R.drawable.ic_menu_close_clear_cancel, "Silenciar aqui", stopIntent)
            .build()
        nm.notify(FALLBACK_ALARM_NOTIF_ID, notif)

        if (fallbackAlarmPlayer?.isPlaying == true) return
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
                mp.setDataSource(this, uri)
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
        runCatching {
            val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            nm.cancel(FALLBACK_ALARM_NOTIF_ID)
        }
    }

    private fun postFamilyNotification(eventId: String, title: String, body: String) {
        ensureCheckInChannel(this)
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        val openIntent = PendingIntent.getActivity(
            this,
            eventId.hashCode(),
            Intent(this, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
            },
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val notif = NotificationCompat.Builder(this, CHECKIN_CHANNEL_ID)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(body))
            .setSmallIcon(android.R.drawable.ic_dialog_info)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setAutoCancel(true)
            .setContentIntent(openIntent)
            .build()
        nm.notify(5200 + (eventId.hashCode() and 0x0FFF), notif)
    }

    private fun ensureChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val nm = getSystemService(NotificationManager::class.java)
            val channel = NotificationChannel(
                CHANNEL_ID,
                "Rastreamento em Tempo Real",
                NotificationManager.IMPORTANCE_LOW
            ).apply {
                description = "Mantém a localização da família atualizada mesmo em segundo plano."
                setShowBadge(false)
            }
            nm.createNotificationChannel(channel)
        }
    }

    private fun buildForegroundNotification(): Notification {
        val openIntent = PendingIntent.getActivity(
            this,
            0,
            Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle("Segurança Familiar ativa")
            .setContentText("Compartilhando posição e monitorando pedidos de socorro.")
            .setSmallIcon(android.R.drawable.ic_menu_mylocation)
            .setOngoing(true)
            .setContentIntent(openIntent)
            .build()
    }

    override fun onDestroy() {
        stopFallbackDistressAlarm()
        alertPollTimer?.cancel()
        locationCallback?.let { fusedClient.removeLocationUpdates(it) }
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null
}
