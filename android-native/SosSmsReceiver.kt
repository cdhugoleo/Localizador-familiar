package com.segurancafamiliar.app

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.PowerManager
import android.provider.Telephony

class SosSmsReceiver : BroadcastReceiver() {

    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Telephony.Sms.Intents.SMS_RECEIVED_ACTION) return
        if (!BackgroundAlertEngine.isTrackingEnabled(context)) return

        val messages = Telephony.Sms.Intents.getMessagesFromIntent(intent) ?: return
        if (messages.isEmpty()) return

        val sender = messages.firstOrNull()?.displayOriginatingAddress?.trim().orEmpty()
        val fullBody = buildString {
            for (sms in messages) {
                append(sms.messageBody ?: "")
            }
        }.trim()

        if (fullBody.isBlank()) return

        val isSos = fullBody.contains("[SF-SOCORRO]", ignoreCase = true)
        val isCheckIn = !isSos && fullBody.contains("[SF-CHECKIN]", ignoreCase = true)
        val isZoneAlert = !isSos && !isCheckIn && fullBody.contains("[SF-ZONA]", ignoreCase = true)
        if (!isSos && !isCheckIn && !isZoneAlert) return

        val pm = context.getSystemService(Context.POWER_SERVICE) as? PowerManager
        val wakeLock = runCatching {
            pm?.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "SegurancaFamiliar:SosSmsWake")
        }.getOrNull()
        runCatching { wakeLock?.acquire(10_000L) }

        try {
            val timeBucket = System.currentTimeMillis() / 15_000L
            val dedupeKey = "sms_${sender}_${fullBody.hashCode()}_$timeBucket"
            if (BackgroundAlertEngine.markAndCheckEventNotified(context, dedupeKey)) {
                return
            }

            if (isSos) {
                val afterTag = fullBody
                    .replace(Regex("\\[SF-SOCORRO\\]", RegexOption.IGNORE_CASE), "")
                    .trim()
                val colonIdx = afterTag.indexOf(':')
                val parsedSenderName = if (colonIdx in 1..40 && !afterTag.substring(0, colonIdx).contains("http")) {
                    afterTag.substring(0, colonIdx).trim()
                } else {
                    sender.ifBlank { "Familiar" }
                }
                val cleanBody = if (colonIdx in 1..40 && !afterTag.substring(0, colonIdx).contains("http")) {
                    afterTag.substring(colonIdx + 1).trim().ifBlank { "Pedido de Socorro recebido via SMS!" }
                } else {
                    afterTag.ifBlank { "Pedido de Socorro recebido via SMS!" }
                }

                val smsEventId = "sms_${System.currentTimeMillis()}"
                BackgroundAlertEngine.postDistressNotification(
                    context,
                    smsEventId,
                    parsedSenderName,
                    if (sender.isNotBlank()) "SMS $sender" else "SMS de Emergência",
                    cleanBody
                )

                val alarmIntent = Intent(context, SocorroAlarmService::class.java).apply {
                    putExtra("checkInId", smsEventId)
                    putExtra("memberName", parsedSenderName)
                    putExtra("deviceName", if (sender.isNotBlank()) "SMS $sender" else "SMS")
                    putExtra("message", cleanBody)
                }
                runCatching {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                        context.startForegroundService(alarmIntent)
                    } else {
                        context.startService(alarmIntent)
                    }
                }
            } else if (isCheckIn) {
                val afterTag = fullBody
                    .replace(Regex("\\[SF-CHECKIN\\]", RegexOption.IGNORE_CASE), "")
                    .trim()
                val colonIdx = afterTag.indexOf(':')
                val parsedSenderName = if (colonIdx in 1..40 && !afterTag.substring(0, colonIdx).contains("http")) {
                    afterTag.substring(0, colonIdx).trim()
                } else {
                    sender.ifBlank { "Familiar" }
                }
                val cleanBody = if (colonIdx in 1..40 && !afterTag.substring(0, colonIdx).contains("http")) {
                    afterTag.substring(colonIdx + 1).trim().ifBlank { "check in: estou bem e em segurança" }
                } else {
                    afterTag.ifBlank { "check in: estou bem e em segurança" }
                }
                BackgroundAlertEngine.postFamilyNotification(
                    context,
                    dedupeKey,
                    "Check-in · $parsedSenderName",
                    cleanBody
                )
            } else if (isZoneAlert) {
                val afterTag = fullBody
                    .replace(Regex("\\[SF-ZONA\\]", RegexOption.IGNORE_CASE), "")
                    .trim()
                val colonIdx = afterTag.indexOf(':')
                val parsedSenderName = if (colonIdx in 1..40 && !afterTag.substring(0, colonIdx).contains("http")) {
                    afterTag.substring(0, colonIdx).trim()
                } else {
                    sender.ifBlank { "Familiar" }
                }
                val cleanBody = if (colonIdx in 1..40 && !afterTag.substring(0, colonIdx).contains("http")) {
                    afterTag.substring(colonIdx + 1).trim().ifBlank { "Movimentação em zona segura." }
                } else {
                    afterTag.ifBlank { "Movimentação em zona segura." }
                }
                BackgroundAlertEngine.postFamilyNotification(
                    context,
                    dedupeKey,
                    "Zona Segura · $parsedSenderName",
                    cleanBody
                )
            }
        } finally {
            runCatching {
                if (wakeLock?.isHeld == true) {
                    wakeLock.release()
                }
            }
        }
    }
}
