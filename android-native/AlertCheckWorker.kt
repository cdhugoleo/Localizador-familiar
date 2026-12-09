package com.segurancafamiliar.app

import android.content.Context
import androidx.work.ListenableWorker
import androidx.work.Worker
import androidx.work.WorkerParameters

class AlertCheckWorker(
    appContext: Context,
    workerParams: WorkerParameters
) : Worker(appContext, workerParams) {

    override fun doWork(): ListenableWorker.Result {
        val context = applicationContext
        if (!BackgroundAlertEngine.isTrackingEnabled(context)) {
            return ListenableWorker.Result.success()
        }
        runCatching {
            BackgroundAlertEngine.pollOnce(context, forceQuery = true)
            BackgroundAlertEngine.tryEnsureForegroundServiceRunning(context)
            BackgroundAlertEngine.scheduleNextAlarm(context, 25_000L)
        }
        return ListenableWorker.Result.success()
    }
}
