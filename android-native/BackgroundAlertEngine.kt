package com.segurancafamiliar.app

import android.Manifest
import android.annotation.SuppressLint
import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.media.RingtoneManager
import android.net.Uri
import android.os.BatteryManager
import android.os.Build
import android.os.PowerManager
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import androidx.work.Constraints
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.NetworkType
import androidx.work.PeriodicWorkRequest
import androidx.work.WorkManager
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
import java.util.concurrent.TimeUnit

object BackgroundAlertEngine {

    const val PREFS_NAME = "sf_native_tracking"
    const val KEY_CONFIG_JSON = "config_json"
    const val KEY_ENABLED = "tracking_enabled"
    const val KEY_NOTIFIED_EVENTS = "notified_event_ids"
    const val KEY_LAST_BRIDGE_ALARM_MS = "last_bridge_alarm_ms"
    const val KEY_POLLER_SEEDED_CIRCLE = "poller_seeded_circle"
    const val KEY_LAST_SEEN_EVENT_MARKER = "last_seen_circle_event"
    const val KEY_LAST_FULL_QUERY_MS = "last_full_query_ms"
    const val KEY_HAS_ACTIVE_DISTRESS = "has_active_distress"
    const val KEY_LAST_POLL_MS = "last_poll_ms"
    const val KEY_SILENCED_ALARM_ID = "silenced_alarm_id"

    const val ALARM_CHANNEL_ID = "sf_socorro_alarm_channel_v3"
    const val CHECKIN_CHANNEL_ID = "sf_family_checkins_channel"
    const val ALARM_NOTIF_ID = 9112
    const val WORK_NAME = "sf_alert_check_work"

    private const val ALARM_REQUEST_CODE = 7101
    private val notifiedLock = Any()
    private val pollLock = Any()
    private val activeAlarmIds = HashSet<String>()
    private val respondedLocReqIds = HashSet<String>()

    fun isTrackingEnabled(context: Context): Boolean {
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        if (!prefs.getBoolean(KEY_ENABLED, false)) return false
        return !prefs.getString(KEY_CONFIG_JSON, null).isNullOrBlank()
    }

    fun readConfig(context: Context): JSONObject? {
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        if (!prefs.getBoolean(KEY_ENABLED, false)) return null
        val raw = prefs.getString(KEY_CONFIG_JSON, null) ?: return null
        return runCatching { JSONObject(raw) }.getOrNull()
    }

    fun updateAuthTokens(context: Context, idToken: String, refreshToken: String = "") {
        if (idToken.isBlank() && refreshToken.isBlank()) return
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val raw = prefs.getString(KEY_CONFIG_JSON, null) ?: return
        runCatching {
            val obj = JSONObject(raw)
            if (idToken.isNotBlank()) obj.put("idToken", idToken)
            if (refreshToken.isNotBlank()) obj.put("refreshToken", refreshToken)
            prefs.edit().putString(KEY_CONFIG_JSON, obj.toString()).apply()
        }
    }

    fun ensureCheckInChannel(context: Context) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val nm = context.getSystemService(NotificationManager::class.java) ?: return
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

    fun ensureAlarmChannel(context: Context) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val nm = context.getSystemService(NotificationManager::class.java) ?: return
            val alarmAttrs = AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_ALARM)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .build()
            val resId = context.resources.getIdentifier("socorro_alarme", "raw", context.packageName)
            val soundUri = if (resId != 0) {
                Uri.parse("android.resource://${context.packageName}/$resId")
            } else {
                RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM)
                    ?: RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE)
            }
            val channel = NotificationChannel(
                ALARM_CHANNEL_ID,
                "Alertas Urgentes de Socorro",
                NotificationManager.IMPORTANCE_HIGH
            ).apply {
                description = "Alarme sonoro prioritário para Pedido de Socorro da família."
                enableVibration(true)
                vibrationPattern = longArrayOf(0, 500, 150, 500, 150, 500)
                lockscreenVisibility = Notification.VISIBILITY_PUBLIC
                setBypassDnd(true)
                if (soundUri != null) {
                    setSound(soundUri, alarmAttrs)
                }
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
            while (list.size > 160) {
                list.removeAt(0)
            }
            prefs.edit().putString(KEY_NOTIFIED_EVENTS, JSONArray(list).toString()).apply()
            return false
        }
    }

    fun markAlarmSilenced(context: Context, checkInId: String) {
        if (checkInId.isBlank()) return
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .edit()
            .putString(KEY_SILENCED_ALARM_ID, checkInId)
            .apply()
    }

    fun isAlarmSilenced(context: Context, checkInId: String): Boolean {
        if (checkInId.isBlank()) return false
        val silencedId = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .getString(KEY_SILENCED_ALARM_ID, "") ?: ""
        return silencedId == checkInId
    }

    fun clearSilencedAlarm(context: Context) {
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .edit()
            .remove(KEY_SILENCED_ALARM_ID)
            .apply()
    }

    fun postDistressNotification(
        context: Context,
        checkInId: String,
        memberName: String,
        deviceName: String,
        message: String
    ) {
        ensureAlarmChannel(context)
        val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
        val openIntent = PendingIntent.getActivity(
            context,
            9112,
            Intent(context, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
                putExtra("checkInId", checkInId)
            },
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val stopIntent = PendingIntent.getService(
            context,
            9113,
            Intent(context, LocationForegroundService::class.java).apply {
                action = LocationForegroundService.ACTION_STOP_FALLBACK_ALARM
                putExtra("checkInId", checkInId)
            },
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val notif = NotificationCompat.Builder(context, ALARM_CHANNEL_ID)
            .setContentTitle("SOCORRO! $memberName ($deviceName)")
            .setContentText(message)
            .setStyle(NotificationCompat.BigTextStyle().bigText(message))
            .setSmallIcon(android.R.drawable.ic_dialog_alert)
            .setCategory(NotificationCompat.CATEGORY_ALARM)
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setAutoCancel(false)
            .setOngoing(true)
            .setFullScreenIntent(openIntent, true)
            .setContentIntent(openIntent)
            .addAction(android.R.drawable.ic_menu_close_clear_cancel, "Silenciar aqui", stopIntent)
            .build()
        // Keep SOS notification sound repeating continuously even if background service start is blocked on Android 12+
        notif.flags = notif.flags or Notification.FLAG_INSISTENT
        nm.notify(ALARM_NOTIF_ID, notif)
    }

    fun cancelDistressNotification(context: Context) {
        runCatching {
            val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
            nm?.cancel(ALARM_NOTIF_ID)
        }
    }

    fun postFamilyNotification(
        context: Context,
        eventId: String,
        title: String,
        body: String
    ) {
        ensureCheckInChannel(context)
        val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
        val openIntent = PendingIntent.getActivity(
            context,
            eventId.hashCode(),
            Intent(context, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
            },
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val notif = NotificationCompat.Builder(context, CHECKIN_CHANNEL_ID)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(body))
            .setSmallIcon(android.R.drawable.ic_dialog_info)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setAutoCancel(true)
            .setContentIntent(openIntent)
            .build()
        nm.notify(5200 + (eventId.hashCode() and 0x0FFF), notif)
    }

    fun scheduleNextAlarm(context: Context, delayMs: Long = 25_000L) {
        val am = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return
        val pi = PendingIntent.getBroadcast(
            context,
            ALARM_REQUEST_CODE,
            Intent(context, AlertPollReceiver::class.java),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        if (!isTrackingEnabled(context)) {
            am.cancel(pi)
            return
        }
        val triggerAt = System.currentTimeMillis() + delayMs.coerceAtLeast(5_000L)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            if (am.canScheduleExactAlarms()) {
                runCatching { am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAt, pi) }
                    .onFailure { am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAt, pi) }
            } else {
                am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAt, pi)
            }
        } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAt, pi)
        } else {
            am.set(AlarmManager.RTC_WAKEUP, triggerAt, pi)
        }
    }

    fun cancelScheduledAlarm(context: Context) {
        val am = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return
        val pi = PendingIntent.getBroadcast(
            context,
            ALARM_REQUEST_CODE,
            Intent(context, AlertPollReceiver::class.java),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        am.cancel(pi)
    }

    fun ensureWorkManagerScheduled(context: Context) {
        if (!isTrackingEnabled(context)) {
            runCatching { WorkManager.getInstance(context).cancelUniqueWork(WORK_NAME) }
            return
        }
        val constraints = Constraints.Builder()
            .setRequiredNetworkType(NetworkType.CONNECTED)
            .build()
        val req = PeriodicWorkRequest.Builder(AlertCheckWorker::class.java, 15, TimeUnit.MINUTES)
            .setConstraints(constraints)
            .build()
        runCatching {
            WorkManager.getInstance(context).enqueueUniquePeriodicWork(
                WORK_NAME,
                ExistingPeriodicWorkPolicy.KEEP,
                req
            )
        }
    }

    fun cancelWorkManager(context: Context) {
        runCatching { WorkManager.getInstance(context).cancelUniqueWork(WORK_NAME) }
    }

    fun tryEnsureForegroundServiceRunning(context: Context) {
        if (!isTrackingEnabled(context)) return
        val canStartFromBg = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            val pm = context.getSystemService(Context.POWER_SERVICE) as? PowerManager
            pm?.isIgnoringBatteryOptimizations(context.packageName) == true ||
                Build.VERSION.SDK_INT < Build.VERSION_CODES.S
        } else {
            true
        }
        if (!canStartFromBg) return
        val svcIntent = Intent(context, LocationForegroundService::class.java)
        runCatching {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                context.startForegroundService(svcIntent)
            } else {
                context.startService(svcIntent)
            }
        }
    }

    private fun refreshIdToken(context: Context, cfg: JSONObject): String? {
        val apiKey = cfg.optString("apiKey")
        val refreshToken = cfg.optString("refreshToken")
        if (apiKey.isBlank() || refreshToken.isBlank()) return null

        return runCatching {
            val endpoint = "https://securetoken.googleapis.com/v1/token?key=$apiKey"
            val payload =
                "grant_type=refresh_token&refresh_token=${java.net.URLEncoder.encode(refreshToken, "UTF-8")}"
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
                context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                    .edit()
                    .putString(KEY_CONFIG_JSON, cfg.toString())
                    .apply()
                newIdToken
            } else {
                null
            }
        }.getOrNull()
    }

    fun uploadTelemetry(
        context: Context,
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
        val idToken = cfg.optString("idToken")
        if (projectId.isBlank() || circleId.isBlank() || deviceId.isBlank() || idToken.isBlank()) return

        val bm = context.getSystemService(Context.BATTERY_SERVICE) as? BatteryManager
        val batteryLevel = bm?.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY)?.coerceIn(0, 100) ?: 100
        val isCharging = bm?.isCharging ?: false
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
            val renewed = refreshIdToken(context, cfg)
            if (!renewed.isNullOrBlank()) {
                postWithToken(renewed)
            }
        }
    }

    @SuppressLint("MissingPermission")
    private fun respondWithFreshLocation(context: Context, cfg: JSONObject) {
        val hasFine = ContextCompat.checkSelfPermission(
            context,
            Manifest.permission.ACCESS_FINE_LOCATION
        ) == PackageManager.PERMISSION_GRANTED
        val hasCoarse = ContextCompat.checkSelfPermission(
            context,
            Manifest.permission.ACCESS_COARSE_LOCATION
        ) == PackageManager.PERMISSION_GRANTED
        if (!hasFine && !hasCoarse) return

        val client = LocationServices.getFusedLocationProviderClient(context)
        runCatching {
            client.getCurrentLocation(Priority.PRIORITY_HIGH_ACCURACY, null)
                .addOnSuccessListener { loc ->
                    if (loc != null) {
                        Thread {
                            uploadTelemetry(context, cfg, loc.latitude, loc.longitude, loc.accuracy.toDouble(), 0)
                        }.start()
                    } else {
                        client.lastLocation.addOnSuccessListener { lastLoc ->
                            if (lastLoc != null) {
                                Thread {
                                    uploadTelemetry(
                                        context,
                                        cfg,
                                        lastLoc.latitude,
                                        lastLoc.longitude,
                                        lastLoc.accuracy.toDouble(),
                                        0
                                    )
                                }.start()
                            }
                        }
                    }
                }
        }
    }

    data class PollOutcome(
        val hasActiveIncomingDistress: Boolean,
        val activeMemberName: String = "",
        val activeDeviceName: String = "",
        val activeMessage: String = "",
        val activeCheckInId: String = ""
    )

    @SuppressLint("MissingPermission")
    fun pollOnce(context: Context, forceQuery: Boolean = false): PollOutcome? {
        synchronized(pollLock) {
            val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            val cfg = readConfig(context) ?: return null
            val projectId = cfg.optString("projectId")
            val databaseId = cfg.optString("databaseId", "(default)")
            val circleId = cfg.optString("circleId")
            val uid = cfg.optString("uid")
            val deviceId = cfg.optString("deviceId")
            val sharingEnabled = cfg.optBoolean("sharingEnabled", true)
            var idToken = cfg.optString("idToken")
            if (projectId.isBlank() || circleId.isBlank() || uid.isBlank() || idToken.isBlank()) {
                return null
            }

            val nowMs = System.currentTimeMillis()
            val lastPollMs = prefs.getLong(KEY_LAST_POLL_MS, 0L)
            if (!forceQuery && (nowMs - lastPollMs) < 6_000L) {
                return null
            }
            prefs.edit().putLong(KEY_LAST_POLL_MS, nowMs).apply()

            val lastFullQueryMs = prefs.getLong(KEY_LAST_FULL_QUERY_MS, 0L)
            val hasActiveDistressCached = prefs.getBoolean(KEY_HAS_ACTIVE_DISTRESS, false)
            val seededCircle = prefs.getString(KEY_POLLER_SEEDED_CIRCLE, "") ?: ""
            val isFirstCircleBoot = seededCircle != circleId

            var shouldRunFullQuery = forceQuery ||
                isFirstCircleBoot ||
                hasActiveDistressCached ||
                (nowMs - lastFullQueryMs) >= 180_000L

            var pendingCircleMarker = ""

            if (!shouldRunFullQuery) {
                val circleUrl =
                    "https://firestore.googleapis.com/v1/projects/$projectId/databases/$databaseId/documents/circles/$circleId"

                fun fetchCircleDoc(token: String): Pair<Int, String?> {
                    return runCatching {
                        val conn = (URL(circleUrl).openConnection() as HttpURLConnection).apply {
                            requestMethod = "GET"
                            useCaches = false
                            connectTimeout = 8000
                            readTimeout = 8000
                            setRequestProperty("Authorization", "Bearer $token")
                            setRequestProperty("Cache-Control", "no-cache, no-store, must-revalidate")
                        }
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

                var (circleCode, circleRaw) = fetchCircleDoc(idToken)
                if (circleCode == 401) {
                    val renewed = refreshIdToken(context, cfg)
                    if (!renewed.isNullOrBlank()) {
                        idToken = renewed
                        val retried = fetchCircleDoc(idToken)
                        circleCode = retried.first
                        circleRaw = retried.second
                    }
                }
                val safeCircleRaw = circleRaw
                if (circleCode in 200..299 && !safeCircleRaw.isNullOrBlank()) {
                    val circleObj = runCatching { JSONObject(safeCircleRaw) }.getOrNull()
                    val remoteMarker = circleObj?.optJSONObject("fields")
                        ?.optJSONObject("lastCheckInId")
                        ?.optString("stringValue") ?: ""
                    val prevMarker = prefs.getString(KEY_LAST_SEEN_EVENT_MARKER, "") ?: ""
                    if (remoteMarker.isNotBlank() && remoteMarker != prevMarker) {
                        // Only commit remoteMarker after fetchQuery() below succeeds
                        pendingCircleMarker = remoteMarker
                        shouldRunFullQuery = true
                    } else if (remoteMarker.isNotBlank()) {
                        return PollOutcome(hasActiveIncomingDistress = false)
                    } else {
                        shouldRunFullQuery = (nowMs - lastFullQueryMs) >= 45_000L
                    }
                } else {
                    shouldRunFullQuery = (nowMs - lastFullQueryMs) >= 45_000L
                }
            }

            if (!shouldRunFullQuery) {
                return PollOutcome(hasActiveIncomingDistress = false)
            }

            val queryEndpoint =
                "https://firestore.googleapis.com/v1/projects/$projectId/databases/$databaseId/documents/circles/$circleId:runQuery"
            val queryBody = JSONObject().apply {
                put("structuredQuery", JSONObject().apply {
                    put("from", JSONArray().put(JSONObject().put("collectionId", "checkIns")))
                    put("where", JSONObject().put("fieldFilter", JSONObject().apply {
                        put("field", JSONObject().put("fieldPath", "circleMemberUids"))
                        put("op", "ARRAY_CONTAINS")
                        put("value", JSONObject().put("stringValue", uid))
                    }))
                    put("limit", 40)
                })
            }.toString()

            fun fetchQuery(token: String): Pair<Int, String?> {
                return runCatching {
                    val conn = (URL(queryEndpoint).openConnection() as HttpURLConnection).apply {
                        requestMethod = "POST"
                        useCaches = false
                        connectTimeout = 8000
                        readTimeout = 8000
                        doOutput = true
                        setRequestProperty("Authorization", "Bearer $token")
                        setRequestProperty("Content-Type", "application/json; charset=UTF-8")
                        setRequestProperty("Cache-Control", "no-cache, no-store, must-revalidate")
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

            var (code, raw) = fetchQuery(idToken)
            if (code == 401) {
                val renewed = refreshIdToken(context, cfg)
                if (!renewed.isNullOrBlank()) {
                    idToken = renewed
                    val retried = fetchQuery(idToken)
                    code = retried.first
                    raw = retried.second
                }
            }
            val safeRaw = raw?.takeIf { it.isNotBlank() && code in 200..299 } ?: return null
            val editor = prefs.edit().putLong(KEY_LAST_FULL_QUERY_MS, nowMs)
            if (pendingCircleMarker.isNotBlank()) {
                editor.putString(KEY_LAST_SEEN_EVENT_MARKER, pendingCircleMarker)
            }
            editor.apply()

            val arr = runCatching { JSONArray(safeRaw) }.getOrNull() ?: return null
            val isoFormat = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss", Locale.US).apply {
                timeZone = TimeZone.getTimeZone("UTC")
            }

            var hasActiveIncomingDistress = false
            var activeMemberName = ""
            var activeDeviceName = ""
            var activeMessage = ""
            var activeCheckInId = ""

            for (i in 0 until arr.length()) {
                val doc = arr.optJSONObject(i)?.optJSONObject("document") ?: continue
                val fields = doc.optJSONObject("fields") ?: continue
                val type = fields.optJSONObject("type")?.optString("stringValue") ?: ""
                val authorUid = fields.optJSONObject("authorUid")?.optString("stringValue") ?: ""
                val checkInId = fields.optJSONObject("checkInId")?.optString("stringValue") ?: ""
                if (checkInId.isBlank()) continue
                val ackObj = fields.optJSONObject("acknowledgedAt")
                val ack = ackObj != null && !ackObj.has("nullValue")
                val createdTs = fields.optJSONObject("createdAt")?.optString("timestampValue") ?: ""
                val createdMs = runCatching {
                    isoFormat.parse(createdTs.take(19))?.time ?: nowMs
                }.getOrDefault(nowMs)
                val ageMs = nowMs - createdMs

                if (authorUid == uid || ack) continue

                if (isFirstCircleBoot && type != "attention" && ageMs > 2 * 60 * 1000L) {
                    markAndCheckEventNotified(context, checkInId)
                    continue
                }

                if (type == "attention" && ageMs < 15 * 60 * 1000L) {
                    hasActiveIncomingDistress = true
                    val memberName = fields.optJSONObject("memberName")?.optString("stringValue") ?: "Familiar"
                    val deviceName = fields.optJSONObject("deviceName")?.optString("stringValue") ?: "Celular"
                    val message = fields.optJSONObject("message")?.optString("stringValue") ?: "Pedido de Socorro!"
                    if (activeCheckInId.isBlank()) {
                        activeCheckInId = checkInId
                        activeMemberName = memberName
                        activeDeviceName = deviceName
                        activeMessage = message
                    }
                    if (!markAndCheckEventNotified(context, "alarm_$checkInId") &&
                        !isAlarmSilenced(context, checkInId)
                    ) {
                        activeAlarmIds.add(checkInId)
                        postDistressNotification(context, checkInId, memberName, deviceName, message)
                        val alarmIntent = Intent(context, SocorroAlarmService::class.java).apply {
                            putExtra("checkInId", checkInId)
                            putExtra("memberName", memberName)
                            putExtra("deviceName", deviceName)
                            putExtra("message", message)
                        }
                        runCatching {
                            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                                context.startForegroundService(alarmIntent)
                            } else {
                                context.startService(alarmIntent)
                            }
                        }
                    }
                } else if ((type == "checkin" || type == "zone_entry") && ageMs < 30 * 60 * 1000L) {
                    if (!markAndCheckEventNotified(context, checkInId)) {
                        val memberName = fields.optJSONObject("memberName")?.optString("stringValue") ?: "Familiar"
                        val deviceName = fields.optJSONObject("deviceName")?.optString("stringValue") ?: "Celular"
                        val message = fields.optJSONObject("message")?.optString("stringValue") ?: "Check-in registrado"
                        val title = if (type == "zone_entry") {
                            "Zona Segura · $memberName"
                        } else {
                            "Check-in · $memberName"
                        }
                        postFamilyNotification(context, checkInId, title, "$message ($deviceName)")
                    }
                } else if (type == "location_request" && ageMs < 15 * 60 * 1000L) {
                    val targetDeviceId = fields.optJSONObject("targetDeviceId")?.optString("stringValue") ?: ""
                    if (targetDeviceId.isBlank() || targetDeviceId == deviceId) {
                        if (sharingEnabled && !respondedLocReqIds.contains(checkInId) &&
                            !markAndCheckEventNotified(context, "locresp_$checkInId")
                        ) {
                            respondedLocReqIds.add(checkInId)
                            respondWithFreshLocation(context, cfg)
                        }
                        if (!markAndCheckEventNotified(context, checkInId)) {
                            val memberName = fields.optJSONObject("memberName")?.optString("stringValue") ?: "Familiar"
                            postFamilyNotification(
                                context,
                                checkInId,
                                "Solicitação de Posição — $memberName",
                                "$memberName pediu sua localização atual."
                            )
                        }
                    }
                }
            }

            if (isFirstCircleBoot) {
                prefs.edit().putString(KEY_POLLER_SEEDED_CIRCLE, circleId).apply()
            }
            prefs.edit().putBoolean(KEY_HAS_ACTIVE_DISTRESS, hasActiveIncomingDistress).apply()

            if (!hasActiveIncomingDistress) {
                clearSilencedAlarm(context)
                val lastBridgeMs = prefs.getLong(KEY_LAST_BRIDGE_ALARM_MS, 0L)
                if ((nowMs - lastBridgeMs) > 25_000L) {
                    runCatching { context.stopService(Intent(context, SocorroAlarmService::class.java)) }
                    cancelDistressNotification(context)
                }
            }

            return PollOutcome(
                hasActiveIncomingDistress = hasActiveIncomingDistress,
                activeMemberName = activeMemberName,
                activeDeviceName = activeDeviceName,
                activeMessage = activeMessage,
                activeCheckInId = activeCheckInId
            )
        }
    }
}
