package com.segurancafamiliar.app

import android.Manifest
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
import android.provider.Settings
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import com.getcapacitor.BridgeActivity
import org.json.JSONObject

class MainActivity : BridgeActivity() {

    private val requestRuntimePerms = registerForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions()
    ) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_BACKGROUND_LOCATION) != PackageManager.PERMISSION_GRANTED
        ) {
            requestBgLocation.launch(Manifest.permission.ACCESS_BACKGROUND_LOCATION)
        }
    }

    private val requestBgLocation = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { _ -> }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        val webView: WebView? = bridge?.webView
        webView?.settings?.let { settings ->
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.userAgentString = settings.userAgentString
                .replace("; wv)", ")")
                .replace("Version/4.0 ", "")
        }

        // Expose bridge expected by src/lib/nativeAndroidBridge.ts
        webView?.addJavascriptInterface(NativeBridge(), "SegurancaFamiliarAndroid")

        ensureRequiredPermissions()
    }

    private fun ensureRequiredPermissions() {
        val needed = mutableListOf<String>()
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION) != PackageManager.PERMISSION_GRANTED) {
            needed.add(Manifest.permission.ACCESS_FINE_LOCATION)
            needed.add(Manifest.permission.ACCESS_COARSE_LOCATION)
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            needed.add(Manifest.permission.POST_NOTIFICATIONS)
        }
        if (needed.isNotEmpty()) {
            requestRuntimePerms.launch(needed.toTypedArray())
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
            if (!pm.isIgnoringBatteryOptimizations(packageName)) {
                runCatching {
                    val i = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS).apply {
                        data = Uri.parse("package:$packageName")
                    }
                    startActivity(i)
                }
            }
        }
    }

    inner class NativeBridge {
        @JavascriptInterface
        fun isNativeApk(): Boolean = true

        @JavascriptInterface
        fun startBackgroundLocation(configJson: String) {
            getSharedPreferences(LocationForegroundService.PREFS_NAME, Context.MODE_PRIVATE)
                .edit()
                .putString(LocationForegroundService.KEY_CONFIG_JSON, configJson)
                .putBoolean(LocationForegroundService.KEY_ENABLED, true)
                .apply()

            val svcIntent = Intent(this@MainActivity, LocationForegroundService::class.java)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                startForegroundService(svcIntent)
            } else {
                startService(svcIntent)
            }
        }

        @JavascriptInterface
        fun stopBackgroundLocation() {
            val svcIntent = Intent(this@MainActivity, LocationForegroundService::class.java).apply {
                action = LocationForegroundService.ACTION_STOP
            }
            startService(svcIntent)
        }

        @JavascriptInterface
        fun refreshAuthToken(idToken: String) {
            val svcIntent = Intent(this@MainActivity, LocationForegroundService::class.java).apply {
                action = LocationForegroundService.ACTION_REFRESH_TOKEN
                putExtra(LocationForegroundService.EXTRA_TOKEN, idToken)
            }
            startService(svcIntent)
        }

        @JavascriptInterface
        fun startDistressAlarm(payloadJson: String) {
            val obj = runCatching { JSONObject(payloadJson) }.getOrNull()
            val svcIntent = Intent(this@MainActivity, SocorroAlarmService::class.java).apply {
                putExtra("checkInId", obj?.optString("checkInId") ?: "")
                putExtra("memberName", obj?.optString("memberName") ?: "Familiar")
                putExtra("deviceName", obj?.optString("deviceName") ?: "Celular")
                putExtra("message", obj?.optString("message") ?: "Pedido de Socorro ativo!")
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                startForegroundService(svcIntent)
            } else {
                startService(svcIntent)
            }
        }

        @JavascriptInterface
        fun stopDistressAlarm() {
            val svcIntent = Intent(this@MainActivity, SocorroAlarmService::class.java).apply {
                action = SocorroAlarmService.ACTION_STOP_ALARM
            }
            startService(svcIntent)
        }
    }
}

class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val prefs = context.getSharedPreferences(LocationForegroundService.PREFS_NAME, Context.MODE_PRIVATE)
        if (!prefs.getBoolean(LocationForegroundService.KEY_ENABLED, false)) return
        val svcIntent = Intent(context, LocationForegroundService::class.java)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            context.startForegroundService(svcIntent)
        } else {
            context.startService(svcIntent)
        }
    }
}
