package com.segurancafamiliar.app

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.PowerManager
import java.util.concurrent.Executors

class AlertPollReceiver : BroadcastReceiver() {

    companion object {
        private val executor = Executors.newSingleThreadExecutor()
    }

    override fun onReceive(context: Context, intent: Intent) {
        val appContext = context.applicationContext
        if (!BackgroundAlertEngine.isTrackingEnabled(appContext)) {
            BackgroundAlertEngine.cancelScheduledAlarm(appContext)
            return
        }

        val pendingResult = goAsync()
        val pm = appContext.getSystemService(Context.POWER_SERVICE) as? PowerManager
        val wakeLock = runCatching {
            pm?.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "SegurancaFamiliar:AlertPollWakeLock")
                ?.apply { acquire(12_000L) }
        }.getOrNull()

        executor.execute {
            try {
                BackgroundAlertEngine.pollOnce(appContext)
                BackgroundAlertEngine.tryEnsureForegroundServiceRunning(appContext)
                BackgroundAlertEngine.scheduleNextAlarm(appContext, 25_000L)
            } finally {
                runCatching {
                    if (wakeLock?.isHeld == true) wakeLock.release()
                }
                pendingResult.finish()
            }
        }
    }
}
