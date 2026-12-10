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
import android.telephony.SmsManager
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import androidx.work.Constraints
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.NetworkType
import androidx.work.PeriodicWorkRequest
import androidx.work.WorkManager
import com.google.android.gms.location.Geofence
import com.google.android.gms.location.GeofencingRequest
import com.google.android.gms.location.LocationServices
import com.google.android.gms.location.Priority
import org.json.JSONArray
import org.json.JSONObject
import java.io.OutputStreamWriter
import java.net.HttpURLConnection
import java.net.URL
import java.text.Normalizer
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import java.util.UUID
import java.util.concurrent.TimeUnit
import kotlin.math.asin
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.roundToLong
import kotlin.math.sin
import kotlin.math.sqrt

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
    const val KEY_IN_SAFE_ZONE_ECONOMY = "in_safe_zone_economy"
    const val KEY_LAST_ZONE_IDS = "last_safe_zone_ids"
    const val KEY_ACTIVE_ZONE_NAMES = "active_safe_zone_names"
    const val KEY_ZONE_SEEDED_CIRCLE = "zone_seeded_circle"

    const val ACTION_ZONE_STATE_CHANGED = "com.segurancafamiliar.app.ZONE_STATE_CHANGED"

    const val ALARM_CHANNEL_ID = "sf_socorro_alarm_channel_v3"
    const val CHECKIN_CHANNEL_ID = "sf_family_checkins_channel"
    const val ALARM_NOTIF_ID = 9112
    const val WORK_NAME = "sf_alert_check_work"

    private const val ALARM_REQUEST_CODE = 7101
    private const val GEOFENCE_REQUEST_CODE = 7109
    private const val EARTH_RADIUS_METERS = 6371000.0
    private val notifiedLock = Any()
    private val pollLock = Any()
    private val zoneLock = Any()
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

    data class SafeZoneItem(
        val zoneId: String,
        val name: String,
        val lat: Double,
        val lng: Double,
        val radiusMeters: Double
    )

    data class ProcessLocationOutcome(
        val inSafeZone: Boolean,
        val zoneNames: List<String>,
        val zoneStateChanged: Boolean,
        val needsHighAccuracyExitCheck: Boolean
    )

    private data class ZoneEvaluationResult(
        val inSafeZone: Boolean,
        val nextZoneIds: List<String>,
        val activeZones: List<SafeZoneItem>,
        val enteredZones: List<SafeZoneItem>,
        val exitedZones: List<SafeZoneItem>,
        val isInitialSeed: Boolean,
        val zoneStateChanged: Boolean,
        val needsHighAccuracyExitCheck: Boolean
    )

    fun isResponsavelRole(roleLabel: String?): Boolean {
        if (roleLabel.isNullOrBlank()) return false
        val normalized = Normalizer.normalize(roleLabel, Normalizer.Form.NFD)
            .replace(Regex("\\p{InCombiningDiacriticalMarks}+"), "")
            .lowercase(Locale.US)
            .trim()
            .replace(Regex("\\s+"), " ")
        return normalized == "responsavel" || Regex("^responsavel(\\b|$)").containsMatchIn(normalized)
    }

    private fun calculateDistanceMeters(lat1: Double, lng1: Double, lat2: Double, lng2: Double): Double {
        val dLat = Math.toRadians(lat2 - lat1)
        val dLng = Math.toRadians(lng2 - lng1)
        val radLat1 = Math.toRadians(lat1)
        val radLat2 = Math.toRadians(lat2)
        val sinDLat = sin(dLat / 2.0)
        val sinDLng = sin(dLng / 2.0)
        val h = sinDLat * sinDLat + cos(radLat1) * cos(radLat2) * sinDLng * sinDLng
        return 2.0 * EARTH_RADIUS_METERS * asin(min(1.0, sqrt(h)))
    }

    private fun getSafeZoneExitRadiusMeters(radiusMeters: Double): Double {
        val margin = (radiusMeters * 0.15).roundToLong().toDouble().coerceIn(35.0, 80.0)
        return radiusMeters + margin
    }

    private fun parseSafeZones(cfg: JSONObject?): List<SafeZoneItem> {
        val arr = cfg?.optJSONArray("safeZones") ?: return emptyList()
        val list = ArrayList<SafeZoneItem>(arr.length())
        for (i in 0 until arr.length()) {
            val item = arr.optJSONObject(i) ?: continue
            val zoneId = item.optString("zoneId").trim()
            val name = item.optString("name").trim().ifBlank { "Zona Segura" }
            val lat = item.optDouble("lat", Double.NaN)
            val lng = item.optDouble("lng", Double.NaN)
            val radius = item.optDouble("radiusMeters", 150.0)
            if (zoneId.isNotBlank() &&
                lat.isFinite() && lat in -90.0..90.0 &&
                lng.isFinite() && lng in -180.0..180.0
            ) {
                list.add(
                    SafeZoneItem(
                        zoneId = zoneId,
                        name = name.take(50),
                        lat = lat,
                        lng = lng,
                        radiusMeters = radius.coerceIn(50.0, 5000.0)
                    )
                )
            }
        }
        return list
    }

    private fun readStringListFromPrefs(context: Context, key: String): List<String> {
        val raw = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .getString(key, "[]") ?: "[]"
        val arr = runCatching { JSONArray(raw) }.getOrElse { JSONArray() }
        val result = ArrayList<String>(arr.length())
        for (i in 0 until arr.length()) {
            val v = arr.optString(i).trim()
            if (v.isNotBlank()) result.add(v)
        }
        return result
    }

    fun isInSafeZoneEconomy(context: Context): Boolean {
        return context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .getBoolean(KEY_IN_SAFE_ZONE_ECONOMY, false)
    }

    fun getActiveSafeZoneNames(context: Context): List<String> {
        return readStringListFromPrefs(context, KEY_ACTIVE_ZONE_NAMES)
    }

    fun getNativeSafeZoneStateJson(context: Context): String {
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val inSafeZone = prefs.getBoolean(KEY_IN_SAFE_ZONE_ECONOMY, false)
        val zoneIds = readStringListFromPrefs(context, KEY_LAST_ZONE_IDS)
        val zoneNames = readStringListFromPrefs(context, KEY_ACTIVE_ZONE_NAMES)
        return JSONObject().apply {
            put("inSafeZone", inSafeZone)
            put("zoneIds", JSONArray(zoneIds))
            put("zoneNames", JSONArray(zoneNames))
        }.toString()
    }

    private fun broadcastZoneStateChanged(
        context: Context,
        inSafeZone: Boolean,
        zoneIds: List<String>,
        zoneNames: List<String>
    ) {
        val intent = Intent(ACTION_ZONE_STATE_CHANGED).apply {
            setPackage(context.packageName)
            putExtra("inSafeZone", inSafeZone)
            putStringArrayListExtra("zoneIds", ArrayList(zoneIds))
            putStringArrayListExtra("zoneNames", ArrayList(zoneNames))
        }
        runCatching { context.sendBroadcast(intent) }
    }

    fun reconcileZoneStateWithConfig(context: Context, cfg: JSONObject?) {
        val zones = parseSafeZones(cfg)
        val sharingEnabled = cfg?.optBoolean("sharingEnabled", true) ?: false
        val changedPayload: Triple<Boolean, List<String>, List<String>>? = synchronized(zoneLock) {
            val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            val prevInSafe = prefs.getBoolean(KEY_IN_SAFE_ZONE_ECONOMY, false)
            val prevIds = readStringListFromPrefs(context, KEY_LAST_ZONE_IDS)
            if (!sharingEnabled || zones.isEmpty()) {
                if (prevInSafe || prevIds.isNotEmpty()) {
                    prefs.edit()
                        .putBoolean(KEY_IN_SAFE_ZONE_ECONOMY, false)
                        .putString(KEY_LAST_ZONE_IDS, "[]")
                        .putString(KEY_ACTIVE_ZONE_NAMES, "[]")
                        .apply()
                    Triple(false, emptyList(), emptyList())
                } else {
                    null
                }
            } else {
                val zoneById = zones.associateBy { it.zoneId }
                val prunedIds = prevIds.filter { zoneById.containsKey(it) }
                val prunedNames = prunedIds.mapNotNull { zoneById[it]?.name }
                val nextInSafe = prunedIds.isNotEmpty()
                if (prunedIds != prevIds || nextInSafe != prevInSafe) {
                    prefs.edit()
                        .putBoolean(KEY_IN_SAFE_ZONE_ECONOMY, nextInSafe)
                        .putString(KEY_LAST_ZONE_IDS, JSONArray(prunedIds).toString())
                        .putString(KEY_ACTIVE_ZONE_NAMES, JSONArray(prunedNames).toString())
                        .apply()
                    Triple(nextInSafe, prunedIds, prunedNames)
                } else {
                    null
                }
            }
        }
        if (changedPayload != null) {
            broadcastZoneStateChanged(
                context,
                changedPayload.first,
                changedPayload.second,
                changedPayload.third
            )
        }
    }

    private fun getGeofencePendingIntent(context: Context): PendingIntent {
        val flags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE
        } else {
            PendingIntent.FLAG_UPDATE_CURRENT
        }
        return PendingIntent.getBroadcast(
            context,
            GEOFENCE_REQUEST_CODE,
            Intent(context, GeofenceReceiver::class.java),
            flags
        )
    }

    @SuppressLint("MissingPermission")
    fun syncGeofences(context: Context, cfg: JSONObject?) {
        val client = LocationServices.getGeofencingClient(context)
        val pi = getGeofencePendingIntent(context)
        val sharingEnabled = cfg?.optBoolean("sharingEnabled", true) ?: false
        val zones = parseSafeZones(cfg)
        val hasFine = ContextCompat.checkSelfPermission(
            context,
            Manifest.permission.ACCESS_FINE_LOCATION
        ) == PackageManager.PERMISSION_GRANTED
        val hasCoarse = ContextCompat.checkSelfPermission(
            context,
            Manifest.permission.ACCESS_COARSE_LOCATION
        ) == PackageManager.PERMISSION_GRANTED

        runCatching {
            client.removeGeofences(pi).addOnCompleteListener {
                if (!sharingEnabled || zones.isEmpty() || (!hasFine && !hasCoarse)) {
                    return@addOnCompleteListener
                }
                val geofences = zones.take(90).map { zone ->
                    Geofence.Builder()
                        .setRequestId(zone.zoneId)
                        .setCircularRegion(
                            zone.lat,
                            zone.lng,
                            zone.radiusMeters.toFloat().coerceIn(50f, 5000f)
                        )
                        .setTransitionTypes(
                            Geofence.GEOFENCE_TRANSITION_ENTER or Geofence.GEOFENCE_TRANSITION_EXIT
                        )
                        .setNotificationResponsiveness(15_000)
                        .setExpirationDuration(Geofence.NEVER_EXPIRE)
                        .build()
                }
                if (geofences.isEmpty()) return@addOnCompleteListener
                val req = GeofencingRequest.Builder()
                    .setInitialTrigger(
                        GeofencingRequest.INITIAL_TRIGGER_ENTER or GeofencingRequest.INITIAL_TRIGGER_EXIT
                    )
                    .addGeofences(geofences)
                    .build()
                runCatching { client.addGeofences(req, pi) }
            }
        }
    }

    fun removeAllGeofences(context: Context) {
        runCatching {
            LocationServices.getGeofencingClient(context)
                .removeGeofences(getGeofencePendingIntent(context))
        }
    }

    fun notifyForegroundServiceZoneMode(context: Context) {
        if (!isTrackingEnabled(context)) return
        val intent = Intent(context, LocationForegroundService::class.java).apply {
            action = LocationForegroundService.ACTION_SYNC_ZONE_MODE
        }
        val sent = runCatching {
            if (LocationForegroundService.isRunning || Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
                context.startService(intent)
                true
            } else {
                false
            }
        }.getOrDefault(false)
        if (!sent) {
            tryEnsureForegroundServiceRunning(context)
        }
    }

    private fun evaluateSafeZones(
        context: Context,
        cfg: JSONObject,
        lat: Double,
        lng: Double,
        accuracy: Double
    ): ZoneEvaluationResult {
        val circleId = cfg.optString("circleId")
        val zones = parseSafeZones(cfg)
        val safeAccuracy = if (accuracy.isFinite() && accuracy >= 0.0) accuracy else 20.0

        synchronized(zoneLock) {
            val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            val prevInSafe = prefs.getBoolean(KEY_IN_SAFE_ZONE_ECONOMY, false)
            if (zones.isEmpty() || circleId.isBlank()) {
                val changed = prevInSafe
                if (prevInSafe) {
                    prefs.edit()
                        .putBoolean(KEY_IN_SAFE_ZONE_ECONOMY, false)
                        .putString(KEY_LAST_ZONE_IDS, "[]")
                        .putString(KEY_ACTIVE_ZONE_NAMES, "[]")
                        .apply()
                }
                return ZoneEvaluationResult(
                    inSafeZone = false,
                    nextZoneIds = emptyList(),
                    activeZones = emptyList(),
                    enteredZones = emptyList(),
                    exitedZones = emptyList(),
                    isInitialSeed = false,
                    zoneStateChanged = changed,
                    needsHighAccuracyExitCheck = false
                )
            }

            val seededCircle = prefs.getString(KEY_ZONE_SEEDED_CIRCLE, "") ?: ""
            val isInitialSeed = seededCircle != circleId
            val validIds = zones.map { it.zoneId }.toHashSet()
            val prevIds = if (isInitialSeed) {
                emptyList()
            } else {
                readStringListFromPrefs(context, KEY_LAST_ZONE_IDS).filter { validIds.contains(it) }
            }
            val prevSet = prevIds.toHashSet()

            val activeZones = ArrayList<SafeZoneItem>()
            val enteredZones = ArrayList<SafeZoneItem>()
            val exitedZones = ArrayList<SafeZoneItem>()
            var needsHighAccuracyExitCheck = false

            for (zone in zones) {
                val dist = calculateDistanceMeters(lat, lng, zone.lat, zone.lng)
                val wasInside = prevSet.contains(zone.zoneId)
                if (!wasInside) {
                    val entryAccuracyLimit = max(200.0, zone.radiusMeters * 1.2)
                    if (dist <= zone.radiusMeters && safeAccuracy <= entryAccuracyLimit) {
                        activeZones.add(zone)
                        enteredZones.add(zone)
                    }
                } else {
                    val exitRadius = getSafeZoneExitRadiusMeters(zone.radiusMeters)
                    val exitAccuracyLimit = max(150.0, zone.radiusMeters * 0.85)
                    if (dist > exitRadius) {
                        if (safeAccuracy <= exitAccuracyLimit) {
                            exitedZones.add(zone)
                        } else {
                            activeZones.add(zone)
                            needsHighAccuracyExitCheck = true
                        }
                    } else {
                        activeZones.add(zone)
                    }
                }
            }

            val nextZoneIds = activeZones.map { it.zoneId }
            val nextZoneNames = activeZones.map { it.name }
            val nextInSafe = activeZones.isNotEmpty()
            val zoneStateChanged =
                (nextInSafe != prevInSafe) || (nextZoneIds != prevIds) || (isInitialSeed && nextInSafe)

            prefs.edit()
                .putString(KEY_ZONE_SEEDED_CIRCLE, circleId)
                .putBoolean(KEY_IN_SAFE_ZONE_ECONOMY, nextInSafe)
                .putString(KEY_LAST_ZONE_IDS, JSONArray(nextZoneIds).toString())
                .putString(KEY_ACTIVE_ZONE_NAMES, JSONArray(nextZoneNames).toString())
                .apply()

            return ZoneEvaluationResult(
                inSafeZone = nextInSafe,
                nextZoneIds = nextZoneIds,
                activeZones = activeZones,
                enteredZones = if (isInitialSeed) emptyList() else enteredZones,
                exitedZones = if (isInitialSeed) emptyList() else exitedZones,
                isInitialSeed = isInitialSeed,
                zoneStateChanged = zoneStateChanged,
                needsHighAccuracyExitCheck = needsHighAccuracyExitCheck
            )
        }
    }

    private fun postFirestoreCommit(
        context: Context,
        cfg: JSONObject,
        endpoint: String,
        body: String
    ): Boolean {
        val idToken = cfg.optString("idToken")
        if (idToken.isBlank()) return false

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

        var status = postWithToken(idToken)
        if (status == 401) {
            val renewed = refreshIdToken(context, cfg)
            if (!renewed.isNullOrBlank()) {
                status = postWithToken(renewed)
            }
        }
        return status in 200..299
    }

    private fun createCheckInInFirestoreRest(
        context: Context,
        cfg: JSONObject,
        type: String,
        message: String,
        lat: Double,
        lng: Double
    ) {
        val projectId = cfg.optString("projectId")
        val databaseId = cfg.optString("databaseId", "(default)")
        val circleId = cfg.optString("circleId")
        val uid = cfg.optString("uid")
        val deviceId = cfg.optString("deviceId")
        if (projectId.isBlank() || circleId.isBlank() || uid.isBlank() || deviceId.isBlank()) return

        val invertedMs = (9999999999999L - System.currentTimeMillis()).coerceAtLeast(0L)
            .toString()
            .padStart(13, '0')
        val randomSuffix = UUID.randomUUID().toString().replace("-", "").take(8)
        val checkInId = "chk_${invertedMs}_$randomSuffix".take(120)

        val cleanMemberName = cfg.optString("memberName").trim().ifBlank { "Familiar" }.take(50)
        val cleanDeviceName = cfg.optString("deviceName").trim().ifBlank { "Celular" }.take(50)
        val cleanMessage = message.trim().ifBlank { "Movimentação em zona segura" }.take(160)
        val clampedLat = lat.coerceIn(-90.0, 90.0)
        val clampedLng = lng.coerceIn(-180.0, 180.0)

        val memberUidsSet = LinkedHashSet<String>()
        memberUidsSet.add(uid)
        val rawMembers = cfg.optJSONArray("memberUids")
        if (rawMembers != null) {
            for (i in 0 until rawMembers.length()) {
                val mUid = rawMembers.optString(i).trim()
                if (mUid.isNotBlank() && memberUidsSet.size < 15) {
                    memberUidsSet.add(mUid)
                }
            }
        }
        val memberUidValues = JSONArray()
        for (mUid in memberUidsSet) {
            memberUidValues.put(JSONObject().put("stringValue", mUid))
        }

        val checkInDocPath =
            "projects/$projectId/databases/$databaseId/documents/circles/$circleId/checkIns/$checkInId"
        val checkInFields = JSONObject().apply {
            put("checkInId", JSONObject().put("stringValue", checkInId))
            put("circleId", JSONObject().put("stringValue", circleId))
            put("authorUid", JSONObject().put("stringValue", uid))
            put("deviceId", JSONObject().put("stringValue", deviceId))
            put("memberName", JSONObject().put("stringValue", cleanMemberName))
            put("deviceName", JSONObject().put("stringValue", cleanDeviceName))
            put("type", JSONObject().put("stringValue", type))
            put("message", JSONObject().put("stringValue", cleanMessage))
            put("lat", JSONObject().put("doubleValue", clampedLat))
            put("lng", JSONObject().put("doubleValue", clampedLng))
            put("circleMemberUids", JSONObject().put("arrayValue", JSONObject().put("values", memberUidValues)))
        }
        val writeCheckIn = JSONObject().apply {
            put("update", JSONObject().apply {
                put("name", checkInDocPath)
                put("fields", checkInFields)
            })
            put("currentDocument", JSONObject().put("exists", false))
            put("updateTransforms", JSONArray().put(
                JSONObject().apply {
                    put("fieldPath", "createdAt")
                    put("setToServerValue", "REQUEST_TIME")
                }
            ))
        }

        val circleDocPath =
            "projects/$projectId/databases/$databaseId/documents/circles/$circleId"
        val writeCircleMarker = JSONObject().apply {
            put("update", JSONObject().apply {
                put("name", circleDocPath)
                put("fields", JSONObject().apply {
                    put("lastCheckInId", JSONObject().put("stringValue", checkInId))
                })
            })
            put("updateMask", JSONObject().put("fieldPaths", JSONArray(listOf("lastCheckInId"))))
            put("updateTransforms", JSONArray().apply {
                put(JSONObject().apply {
                    put("fieldPath", "lastCheckInAt")
                    put("setToServerValue", "REQUEST_TIME")
                })
                put(JSONObject().apply {
                    put("fieldPath", "updatedAt")
                    put("setToServerValue", "REQUEST_TIME")
                })
            })
        }

        val endpoint =
            "https://firestore.googleapis.com/v1/projects/$projectId/databases/$databaseId/documents:commit"
        val body = JSONObject().put(
            "writes",
            JSONArray().apply {
                put(writeCheckIn)
                put(writeCircleMarker)
            }
        ).toString()
        postFirestoreCommit(context, cfg, endpoint, body)
    }

    private fun sendZoneSmsIfPermitted(
        context: Context,
        cfg: JSONObject,
        senderName: String,
        message: String,
        lat: Double,
        lng: Double
    ) {
        if (ContextCompat.checkSelfPermission(
                context,
                Manifest.permission.SEND_SMS
            ) != PackageManager.PERMISSION_GRANTED
        ) {
            return
        }
        val phonesArr = cfg.optJSONArray("circlePhones") ?: return
        if (phonesArr.length() == 0) return

        val smsManager: SmsManager? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            context.getSystemService(SmsManager::class.java)
        } else {
            @Suppress("DEPRECATION")
            SmsManager.getDefault()
        }
        if (smsManager == null) return

        val uniquePhones = LinkedHashSet<String>()
        for (i in 0 until phonesArr.length()) {
            val raw = phonesArr.optString(i).trim()
            val hasPlus = raw.startsWith("+")
            val digitsOnly = raw.replace(Regex("[^0-9]"), "")
            if (digitsOnly.length in 8..18) {
                val normalized = if (hasPlus) "+$digitsOnly" else digitsOnly
                uniquePhones.add(normalized)
            }
        }
        if (uniquePhones.isEmpty()) return

        val mapUrl = String.format(Locale.US, "https://maps.google.com/?q=%.5f,%.5f", lat, lng)
        val smsBody = "[SF-ZONA] ${senderName.trim().ifBlank { "Familiar" }}: $message Local: $mapUrl"

        for (phone in uniquePhones) {
            runCatching {
                val parts = smsManager.divideMessage(smsBody)
                if (parts.size > 1) {
                    smsManager.sendMultipartTextMessage(phone, null, parts, null, null)
                } else {
                    smsManager.sendTextMessage(phone, null, smsBody, null, null)
                }
            }
        }
    }

    fun processLocationSample(
        context: Context,
        cfg: JSONObject,
        lat: Double,
        lng: Double,
        accuracy: Double,
        speedKmh: Int,
        forceUpload: Boolean = false,
        isTelemetryTick: Boolean = true
    ): ProcessLocationOutcome {
        val eval = evaluateSafeZones(context, cfg, lat, lng, accuracy)
        val activeZoneNames = eval.activeZones.map { it.name }

        if (eval.zoneStateChanged) {
            broadcastZoneStateChanged(context, eval.inSafeZone, eval.nextZoneIds, activeZoneNames)
        }

        val shouldUploadTelemetry = forceUpload || eval.zoneStateChanged || !eval.inSafeZone
        if (shouldUploadTelemetry) {
            val labelOverride = when {
                eval.inSafeZone -> {
                    val namesJoined = activeZoneNames.joinToString(", ").ifBlank { "Zona Segura" }
                    "Na zona segura ($namesJoined) · GPS em economia".take(140)
                }
                eval.exitedZones.isNotEmpty() -> "GPS reativado ao sair da zona segura"
                else -> null
            }
            val effectiveSpeed = if (eval.inSafeZone && isTelemetryTick) 0 else speedKmh
            uploadTelemetry(context, cfg, lat, lng, accuracy, effectiveSpeed, labelOverride)
        }

        val roleLabel = cfg.optString("roleLabel")
        val memberName = cfg.optString("memberName").trim().ifBlank { "Familiar" }
        if (!eval.isInitialSeed && !isResponsavelRole(roleLabel)) {
            for (zone in eval.enteredZones) {
                val msg = "Entrou na zona segura: ${zone.name}"
                createCheckInInFirestoreRest(context, cfg, "zone_entry", msg, lat, lng)
                sendZoneSmsIfPermitted(context, cfg, memberName, msg, lat, lng)
            }
            for (zone in eval.exitedZones) {
                val msg = "Saiu da zona segura: ${zone.name}"
                createCheckInInFirestoreRest(context, cfg, "zone_exit", msg, lat, lng)
                sendZoneSmsIfPermitted(context, cfg, memberName, msg, lat, lng)
            }
        }

        return ProcessLocationOutcome(
            inSafeZone = eval.inSafeZone,
            zoneNames = activeZoneNames,
            zoneStateChanged = eval.zoneStateChanged,
            needsHighAccuracyExitCheck = eval.needsHighAccuracyExitCheck
        )
    }

    fun uploadTelemetry(
        context: Context,
        cfg: JSONObject,
        lat: Double,
        lng: Double,
        accuracy: Double,
        speedKmh: Int,
        addressLabelOverride: String? = null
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
        val clampedSpeed = speedKmh.coerceIn(0, 500)
        val clampedAccuracy = accuracy.coerceIn(0.0, 100000.0)
        val clampedLat = lat.coerceIn(-90.0, 90.0)
        val clampedLng = lng.coerceIn(-180.0, 180.0)
        val movementState = if (clampedSpeed >= 3) "moving" else "stationary"
        val label = (addressLabelOverride?.takeIf { it.isNotBlank() }
            ?: "Atualização em tempo real (App Android)").take(140)

        val docPath = "projects/$projectId/databases/$databaseId/documents/circles/$circleId/members/$deviceId"
        val endpoint = "https://firestore.googleapis.com/v1/projects/$projectId/databases/$databaseId/documents:commit"

        val fields = JSONObject().apply {
            put("lat", JSONObject().put("doubleValue", clampedLat))
            put("lng", JSONObject().put("doubleValue", clampedLng))
            put("accuracy", JSONObject().put("doubleValue", clampedAccuracy))
            put("batteryLevel", JSONObject().put("integerValue", batteryLevel.toString()))
            put("isCharging", JSONObject().put("booleanValue", isCharging))
            put("speedKmh", JSONObject().put("integerValue", clampedSpeed.toString()))
            put("movementState", JSONObject().put("stringValue", movementState))
            put("addressLabel", JSONObject().put("stringValue", label))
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
        postFirestoreCommit(context, cfg, endpoint, body)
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
                } else if ((type == "checkin" || type == "zone_entry" || type == "zone_exit") && ageMs < 30 * 60 * 1000L) {
                    if (!markAndCheckEventNotified(context, checkInId)) {
                        val memberName = fields.optJSONObject("memberName")?.optString("stringValue") ?: "Familiar"
                        val deviceName = fields.optJSONObject("deviceName")?.optString("stringValue") ?: "Celular"
                        val message = fields.optJSONObject("message")?.optString("stringValue") ?: "Check-in registrado"
                        val title = if (type == "zone_entry" || type == "zone_exit") {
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
