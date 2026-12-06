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
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.activity.result.contract.ActivityResultContracts
import androidx.browser.customtabs.CustomTabsIntent
import androidx.core.content.ContextCompat
import com.getcapacitor.BridgeActivity
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.net.ServerSocket
import java.net.Socket
import java.util.UUID
import java.util.concurrent.Executors

class MainActivity : BridgeActivity() {

    companion object {
        private const val AUTH_ORIGIN =
            "https://ais-pre-y6ha5w547iyflhosnn755w-940281188416.us-east1.run.app"
    }

    private val httpExecutor = Executors.newCachedThreadPool()

    @Volatile
    private var authServerSocket: ServerSocket? = null

    @Volatile
    private var activeAuthNonce: String = ""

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

        if (webView != null) {
            runCatching {
                val cm = CookieManager.getInstance()
                cm.setAcceptCookie(true)
                cm.setAcceptThirdPartyCookies(webView, true)
            }
        }

        // Expose bridge expected by src/lib/nativeAndroidBridge.ts
        webView?.addJavascriptInterface(NativeBridge(), "SegurancaFamiliarAndroid")

        ensureRequiredPermissions()
        handleAuthReturnIntent(intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleAuthReturnIntent(intent)
    }

    override fun onDestroy() {
        stopAuthLoopbackServer()
        httpExecutor.shutdownNow()
        super.onDestroy()
    }

    private fun handleAuthReturnIntent(incomingIntent: Intent?) {
        val data = incomingIntent?.data ?: return
        if (data.scheme != "com.segurancafamiliar.app" || data.host != "auth-return") return

        val nonce = data.getQueryParameter("nonce") ?: ""
        val idToken = data.getQueryParameter("idToken") ?: ""
        val accessToken = data.getQueryParameter("accessToken") ?: ""
        val expectedNonce = activeAuthNonce

        if (expectedNonce.isBlank() || nonce != expectedNonce) return
        if (idToken.isBlank() && accessToken.isBlank()) return

        stopAuthLoopbackServer()
        val payload = JSONObject().apply {
            put("idToken", idToken)
            put("accessToken", accessToken)
        }.toString()
        deliverNativeAuthPayload(payload)
    }

    private fun stopAuthLoopbackServer() {
        runCatching { authServerSocket?.close() }
        authServerSocket = null
        activeAuthNonce = ""
    }

    private fun launchLoopbackGoogleAuth() {
        stopAuthLoopbackServer()

        val nonce = UUID.randomUUID().toString()
        activeAuthNonce = nonce
        val server = ServerSocket(0)
        authServerSocket = server
        val port = server.localPort

        Thread {
            try {
                while (!server.isClosed) {
                    val client = server.accept()
                    if (!client.inetAddress.isLoopbackAddress) {
                        runCatching { client.close() }
                        continue
                    }
                    httpExecutor.execute {
                        handleLoopbackHttpClient(client, server, nonce)
                    }
                }
            } catch (_: Exception) {
                // Socket closed cleanly after auth or deep link return
            }
        }.apply {
            isDaemon = true
            start()
        }

        val authUrl = Uri.parse(
            "$AUTH_ORIGIN/apk-auth.html?nonce=${Uri.encode(nonce)}&port=$port"
        )
        runOnUiThread {
            val customTabStarted = runCatching {
                CustomTabsIntent.Builder()
                    .setShowTitle(true)
                    .build()
                    .launchUrl(this@MainActivity, authUrl)
            }.isSuccess

            if (!customTabStarted) {
                runCatching {
                    startActivity(Intent(Intent.ACTION_VIEW, authUrl))
                }.onFailure {
                    stopAuthLoopbackServer()
                    deliverNativeAuthPayload("""{"error":"Não foi possível abrir o navegador para login."}""")
                }
            }
        }
    }

    private fun handleLoopbackHttpClient(
        socket: Socket,
        server: ServerSocket,
        expectedNonce: String
    ) {
        socket.use { client ->
            client.soTimeout = 10_000
            val input = BufferedInputStream(client.getInputStream())
            val output = client.getOutputStream()

            val headerBytes = ByteArrayOutputStream()
            var crlfState = 0
            while (headerBytes.size() < 32_768) {
                val b = input.read()
                if (b == -1) break
                headerBytes.write(b)
                if (b == '\r'.code && (crlfState == 0 || crlfState == 2)) {
                    crlfState += 1
                } else if (b == '\n'.code && (crlfState == 1 || crlfState == 3)) {
                    crlfState += 1
                    if (crlfState == 4) break
                } else {
                    crlfState = 0
                }
            }

            val headerText = headerBytes.toString("UTF-8")
            val lines = headerText.split("\r\n")
            val requestLine = lines.firstOrNull() ?: return
            val parts = requestLine.split(" ")
            if (parts.size < 2) return

            val method = parts[0].uppercase()
            val reqPath = parts[1].substringBefore("?").trimStart('/')

            if (method == "OPTIONS") {
                val headers = (
                    "HTTP/1.1 204 No Content\r\n" +
                        "Access-Control-Allow-Origin: $AUTH_ORIGIN\r\n" +
                        "Access-Control-Allow-Methods: POST, OPTIONS\r\n" +
                        "Access-Control-Allow-Headers: Content-Type\r\n" +
                        "Access-Control-Allow-Private-Network: true\r\n" +
                        "Connection: close\r\n\r\n"
                    ).toByteArray(Charsets.UTF_8)
                output.write(headers)
                output.flush()
                return
            }

            if (method == "POST" && reqPath == "apk-auth-complete") {
                var contentLength = 0
                for (line in lines.drop(1)) {
                    val idx = line.indexOf(':')
                    if (idx > 0) {
                        val name = line.substring(0, idx).trim().lowercase()
                        if (name == "content-length") {
                            contentLength = line.substring(idx + 1).trim().toIntOrNull() ?: 0
                        }
                    }
                }
                val bodyBytes = ByteArray(contentLength.coerceIn(0, 65_536))
                var readTotal = 0
                while (readTotal < bodyBytes.size) {
                    val n = input.read(bodyBytes, readTotal, bodyBytes.size - readTotal)
                    if (n <= 0) break
                    readTotal += n
                }
                val bodyJson = String(bodyBytes, 0, readTotal, Charsets.UTF_8)
                val parsed = runCatching { JSONObject(bodyJson) }.getOrNull()
                if (parsed == null || parsed.optString("nonce") != expectedNonce || activeAuthNonce != expectedNonce) {
                    writeHttpResponse(output, 403, "application/json; charset=utf-8", """{"ok":false}""".toByteArray())
                    return
                }

                writeHttpResponse(output, 200, "application/json; charset=utf-8", """{"ok":true}""".toByteArray())
                runCatching { server.close() }
                authServerSocket = null
                activeAuthNonce = ""
                deliverNativeAuthPayload(parsed.toString())
                return
            }

            writeHttpResponse(output, 404, "text/plain; charset=utf-8", "Not Found".toByteArray())
        }
    }

    private fun writeHttpResponse(
        output: java.io.OutputStream,
        status: Int,
        contentType: String,
        body: ByteArray
    ) {
        val statusText = when (status) {
            200 -> "OK"
            403 -> "Forbidden"
            404 -> "Not Found"
            else -> "Error"
        }
        val headers = (
            "HTTP/1.1 $status $statusText\r\n" +
                "Content-Type: $contentType\r\n" +
                "Content-Length: ${body.size}\r\n" +
                "Access-Control-Allow-Origin: $AUTH_ORIGIN\r\n" +
                "Access-Control-Allow-Private-Network: true\r\n" +
                "Cache-Control: no-store\r\n" +
                "Connection: close\r\n\r\n"
            ).toByteArray(Charsets.UTF_8)
        output.write(headers)
        output.write(body)
        output.flush()
    }

    private fun deliverNativeAuthPayload(payloadJson: String) {
        val quoted = JSONObject.quote(payloadJson)
        runOnUiThread {
            bridge?.webView?.evaluateJavascript(
                "window.__sfOnNativeGoogleAuth && window.__sfOnNativeGoogleAuth($quoted);",
                null
            )
        }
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
        fun startGoogleLogin() {
            launchLoopbackGoogleAuth()
        }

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
