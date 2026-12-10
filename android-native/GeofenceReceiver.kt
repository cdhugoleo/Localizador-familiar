package com.segurancafamiliar.app

import android.Manifest
import android.annotation.SuppressLint
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.PowerManager
import androidx.core.content.ContextCompat
import com.google.android.gms.location.Geofence
import com.google.android.gms.location.GeofencingEvent
import com.google.android.gms.location.LocationServices
import com.google.android.gms.location.Priority
import com.google.android.gms.tasks.Tasks
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import kotlin.math.roundToInt

class GeofenceReceiver : BroadcastReceiver() {

    companion object {
        private val executor = Executors.newSingleThreadExecutor()
    }

    @SuppressLint("MissingPermission")
    override fun onReceive(context: Context, intent: Intent) {
        val appContext = context.applicationContext
        if (!BackgroundAlertEngine.isTrackingEnabled(appContext)) return

        val event = GeofencingEvent.fromIntent(intent) ?: return
        if (event.hasError()) return

        val transition = event.geofenceTransition
        if (transition != Geofence.GEOFENCE_TRANSITION_ENTER &&
            transition != Geofence.GEOFENCE_TRANSITION_EXIT &&
            transition != Geofence.GEOFENCE_TRANSITION_DWELL
        ) {
            return
        }

        val cfg = BackgroundAlertEngine.readConfig(appContext) ?: return
        if (!cfg.optBoolean("sharingEnabled", true)) return

        val pendingResult = goAsync()
        val pm = appContext.getSystemService(Context.POWER_SERVICE) as? PowerManager
        val wakeLock = runCatching {
            pm?.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "SegurancaFamiliar:GeofenceWake")
                ?.apply { acquire(14_000L) }
        }.getOrNull()

        executor.execute {
            try {
                var loc = event.triggeringLocation
                val hasFine = ContextCompat.checkSelfPermission(
                    appContext,
                    Manifest.permission.ACCESS_FINE_LOCATION
                ) == PackageManager.PERMISSION_GRANTED
                val hasCoarse = ContextCompat.checkSelfPermission(
                    appContext,
                    Manifest.permission.ACCESS_COARSE_LOCATION
                ) == PackageManager.PERMISSION_GRANTED

                val fused = LocationServices.getFusedLocationProviderClient(appContext)
                if (loc == null && (hasFine || hasCoarse)) {
                    loc = runCatching {
                        Tasks.await(
                            fused.getCurrentLocation(Priority.PRIORITY_BALANCED_POWER_ACCURACY, null),
                            6,
                            TimeUnit.SECONDS
                        )
                    }.getOrNull() ?: runCatching {
                        Tasks.await(fused.lastLocation, 3, TimeUnit.SECONDS)
                    }.getOrNull()
                }

                if (loc != null) {
                    val speedKmh = if (loc.hasSpeed()) (loc.speed * 3.6f).roundToInt() else 0
                    var outcome = BackgroundAlertEngine.processLocationSample(
                        appContext,
                        cfg,
                        loc.latitude,
                        loc.longitude,
                        loc.accuracy.toDouble(),
                        speedKmh,
                        forceUpload = false,
                        isTelemetryTick = false
                    )

                    if (outcome.needsHighAccuracyExitCheck && (hasFine || hasCoarse)) {
                        val fineLoc = runCatching {
                            Tasks.await(
                                fused.getCurrentLocation(Priority.PRIORITY_HIGH_ACCURACY, null),
                                6,
                                TimeUnit.SECONDS
                            )
                        }.getOrNull()
                        if (fineLoc != null) {
                            val fineSpeed = if (fineLoc.hasSpeed()) (fineLoc.speed * 3.6f).roundToInt() else 0
                            outcome = BackgroundAlertEngine.processLocationSample(
                                appContext,
                                cfg,
                                fineLoc.latitude,
                                fineLoc.longitude,
                                fineLoc.accuracy.toDouble(),
                                fineSpeed,
                                forceUpload = false,
                                isTelemetryTick = false
                            )
                        }
                    }

                    if (outcome.zoneStateChanged) {
                        BackgroundAlertEngine.notifyForegroundServiceZoneMode(appContext)
                    }
                }
            } finally {
                runCatching {
                    if (wakeLock?.isHeld == true) wakeLock.release()
                }
                pendingResult.finish()
            }
        }
    }
}
