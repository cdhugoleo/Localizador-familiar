package com.segurancafamiliar.app

import android.Manifest
import android.app.AlarmManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
import android.provider.Settings
import android.telephony.SmsManager
import android.view.View
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.activity.result.contract.ActivityResultContracts
import androidx.browser.customtabs.CustomTabsIntent
import androidx.core.app.ActivityCompat
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import com.getcapacitor.BridgeActivity
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.BufferedOutputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.ServerSocket
import java.net.Socket
import java.net.URL
import java.util.UUID
import java.util.concurrent.Executors
import java.util.zip.ZipInputStream

class MainActivity : BridgeActivity() {

    companion object {
        private const val AUTH_ORIGIN =
            "https://ais-pre-y6ha5w547iyflhosnn755w-940281188416.us-east1.run.app"
        private const val OTA_PREFS = "sf_ota_prefs"
        private const val KEY_OTA_DIR = "active_bundle_dir"
        private const val KEY_OTA_VERSION = "active_bundle_version"
        private const val KEY_OTA_NATIVE_VERSION = "active_bundle_native_version"
        private const val NATIVE_VERSION = 8
        private const val BRAND_BLUE_HEX = "#1D4ED8"
        private const val TEST_CHANNEL_ID = "sf_test_notifications"
    }

    private val httpExecutor = Executors.newCachedThreadPool()

    @Volatile
    private var authServerSocket: ServerSocket? = null

    @Volatile
    private var activeAuthNonce: String = ""

    @Volatile
    private var pendingApkFilePath: String? = null

    @Volatile
    private var pendingApkRemoteVer: String = ""

    private val zoneStateReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            if (intent.action != BackgroundAlertEngine.ACTION_ZONE_STATE_CHANGED) return
            deliverNativeZoneState(BackgroundAlertEngine.getNativeSafeZoneStateJson(this@MainActivity))
        }
    }

    private val requestRuntimePerms = registerForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions()
    ) {
        ensureServiceRunningIfConfigured()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_BACKGROUND_LOCATION) != PackageManager.PERMISSION_GRANTED
        ) {
            requestBgLocation.launch(Manifest.permission.ACCESS_BACKGROUND_LOCATION)
        } else {
            promptIgnoreBatteryOptimizationsIfNeeded()
        }
    }

    private val requestBgLocation = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { _ ->
        ensureServiceRunningIfConfigured()
        promptIgnoreBatteryOptimizationsIfNeeded()
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        applyProtectiveSystemBars()

        // Discard any older OTA web bundle when a newer APK or native version is installed
        val otaPrefs = getSharedPreferences(OTA_PREFS, Context.MODE_PRIVATE)
        val savedOtaDir = otaPrefs.getString(KEY_OTA_DIR, null)
        val savedOtaVersion = otaPrefs.getString(KEY_OTA_VERSION, "") ?: ""
        val savedOtaNativeVer = otaPrefs.getInt(KEY_OTA_NATIVE_VERSION, -1)
        val bundledBuildVersion = getBundledBuildVersion()
        val staleOta = !savedOtaDir.isNullOrBlank() && (
            savedOtaNativeVer != NATIVE_VERSION ||
                compareVersions(bundledBuildVersion, savedOtaVersion) >= 0
            )
        if (staleOta) {
            runCatching { File(savedOtaDir!!).deleteRecursively() }
            otaPrefs.edit()
                .remove(KEY_OTA_DIR)
                .remove(KEY_OTA_VERSION)
                .remove(KEY_OTA_NATIVE_VERSION)
                .apply()
        } else if (!savedOtaDir.isNullOrBlank()) {
            val dir = File(savedOtaDir)
            if (File(dir, "index.html").exists()) {
                runCatching { bridge?.setServerBasePath(dir.absolutePath) }
            }
        }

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

        ContextCompat.registerReceiver(
            this,
            zoneStateReceiver,
            IntentFilter(BackgroundAlertEngine.ACTION_ZONE_STATE_CHANGED),
            ContextCompat.RECEIVER_NOT_EXPORTED
        )

        ensureRequiredPermissions()
        handleAuthReturnIntent(intent)
    }

    private fun applyProtectiveSystemBars() {
        val brandBlue = Color.parseColor(BRAND_BLUE_HEX)
        WindowCompat.setDecorFitsSystemWindows(window, true)
        window.decorView.setBackgroundColor(brandBlue)
        @Suppress("DEPRECATION")
        run {
            window.statusBarColor = brandBlue
            window.navigationBarColor = brandBlue
        }
        val controller = WindowInsetsControllerCompat(window, window.decorView)
        controller.isAppearanceLightStatusBars = false
        controller.isAppearanceLightNavigationBars = false

        val contentView = findViewById<View>(android.R.id.content)
        contentView?.setBackgroundColor(brandBlue)
        if (contentView != null) {
            ViewCompat.setOnApplyWindowInsetsListener(contentView) { view, windowInsets ->
                val insets = windowInsets.getInsets(
                    WindowInsetsCompat.Type.systemBars() or
                        WindowInsetsCompat.Type.displayCutout() or
                        WindowInsetsCompat.Type.ime()
                )
                view.setBackgroundColor(brandBlue)
                view.setPadding(insets.left, insets.top, insets.right, insets.bottom)
                WindowInsetsCompat.CONSUMED
            }
            ViewCompat.requestApplyInsets(contentView)
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleAuthReturnIntent(intent)
    }

    override fun onResume() {
        super.onResume()
        val pendingPath = pendingApkFilePath
        if (!pendingPath.isNullOrBlank()) {
            val canInstall = Build.VERSION.SDK_INT < Build.VERSION_CODES.O ||
                packageManager.canRequestPackageInstalls()
            if (canInstall) {
                val apkFile = File(pendingPath)
                pendingApkFilePath = null
                if (apkFile.exists() && apkFile.length() > 100_000L) {
                    launchApkInstaller(apkFile, pendingApkRemoteVer)
                }
            }
        }
    }

    override fun onDestroy() {
        runCatching { unregisterReceiver(zoneStateReceiver) }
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

    private fun deliverNativeZoneState(stateJson: String) {
        val quoted = JSONObject.quote(stateJson)
        runOnUiThread {
            bridge?.webView?.evaluateJavascript(
                "window.__sfOnNativeZoneState && window.__sfOnNativeZoneState($quoted);",
                null
            )
        }
    }

    private fun emitUpdateStatus(state: String, message: String, newVersion: String = "") {
        val payload = JSONObject().apply {
            put("state", state)
            put("message", message)
            if (newVersion.isNotBlank()) put("version", newVersion)
        }.toString()
        val quoted = JSONObject.quote(payload)
        runOnUiThread {
            bridge?.webView?.evaluateJavascript(
                "window.__sfOnNativeUpdateStatus && window.__sfOnNativeUpdateStatus($quoted);",
                null
            )
        }
    }

    private fun getBundledBuildVersion(): String {
        val fromRes = runCatching {
            val resId = resources.getIdentifier("sf_bundled_version", "string", packageName)
            if (resId != 0) getString(resId).trim() else ""
        }.getOrDefault("")
        if (fromRes.isNotBlank()) return fromRes
        val pkgVerCode = runCatching {
            val info = packageManager.getPackageInfo(packageName, 0)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                info.longVersionCode
            } else {
                @Suppress("DEPRECATION")
                info.versionCode.toLong()
            }
        }.getOrDefault(1L)
        return pkgVerCode.toString()
    }

    private fun getBundledGithubRepo(): String {
        return runCatching {
            val resId = resources.getIdentifier("sf_github_repo", "string", packageName)
            if (resId != 0) getString(resId).trim() else ""
        }.getOrDefault("")
    }

    private fun compareVersions(a: String, b: String): Int {
        val cleanA = a.trim()
        val cleanB = b.trim()
        if (cleanA.isBlank() && cleanB.isBlank()) return 0
        if (cleanA.isBlank()) return -1
        if (cleanB.isBlank()) return 1
        val numA = cleanA.toLongOrNull()
        val numB = cleanB.toLongOrNull()
        if (numA != null && numB != null) {
            return numA.compareTo(numB)
        }
        return cleanA.compareTo(cleanB)
    }

    private fun openFollowingRedirects(startUrl: String, acceptHeader: String? = null): HttpURLConnection {
        var currentUrl = startUrl
        for (hop in 0 until 6) {
            val conn = (URL(currentUrl).openConnection() as HttpURLConnection).apply {
                instanceFollowRedirects = false
                useCaches = false
                connectTimeout = 15_000
                readTimeout = 30_000
                setRequestProperty("User-Agent", "SegurancaFamiliar-Android")
                setRequestProperty("Cache-Control", "no-cache, no-store, must-revalidate")
                setRequestProperty("Pragma", "no-cache")
                if (!acceptHeader.isNullOrBlank()) {
                    setRequestProperty("Accept", acceptHeader)
                }
            }
            val code = conn.responseCode
            if (code in listOf(301, 302, 303, 307, 308)) {
                val loc = conn.getHeaderField("Location")
                conn.disconnect()
                if (loc.isNullOrBlank()) throw IllegalStateException("Redirecionamento inválido.")
                currentUrl = URL(URL(currentUrl), loc).toString()
                continue
            }
            return conn
        }
        throw IllegalStateException("Muitos redirecionamentos ao baixar atualização.")
    }

    private fun appendCacheBuster(rawUrl: String): String {
        val sep = if (rawUrl.contains("?")) "&" else "?"
        return "${rawUrl}${sep}_t=${System.currentTimeMillis()}"
    }

    private fun launchApkInstaller(apkFile: File, remoteBundleVer: String) {
        val apkUri = FileProvider.getUriForFile(
            this@MainActivity,
            "${packageName}.fileprovider",
            apkFile
        )
        emitUpdateStatus(
            "apk_ready",
            "Atualização pronta (build $remoteBundleVer)! Confirme 'Atualizar' na tela do Android.",
            remoteBundleVer
        )
        runOnUiThread {
            val installIntent = Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(apkUri, "application/vnd.android.package-archive")
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            runCatching { startActivity(installIntent) }.onFailure { err ->
                emitUpdateStatus(
                    "error",
                    err.message ?: "Não foi possível abrir o instalador do Android."
                )
            }
        }
    }

    private fun performOtaOrApkUpdate(githubRepo: String, currentBundleVersion: String) {
        val effectiveRepo = githubRepo.trim().ifBlank { getBundledGithubRepo() }
        val repoRegex = Regex("^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$")
        if (!repoRegex.matches(effectiveRepo)) {
            emitUpdateStatus("error", "Repositório GitHub não configurado para atualização automática.")
            return
        }

        emitUpdateStatus("checking", "Verificando atualizações no GitHub...")

        runCatching {
            val apiUrl = appendCacheBuster(
                "https://api.github.com/repos/$effectiveRepo/releases/tags/latest-apk"
            )
            val conn = openFollowingRedirects(apiUrl, "application/vnd.github+json")
            val code = conn.responseCode
            if (code !in 200..299) {
                conn.disconnect()
                val msg = if (code == 404 || code == 401 || code == 403) {
                    "Nenhuma atualização pública publicada ainda no GitHub ($effectiveRepo). Verifique se o repositório está público e o workflow já concluiu."
                } else {
                    "Não foi possível consultar atualizações (código $code)."
                }
                emitUpdateStatus("error", msg)
                return
            }

            val releaseRaw = conn.inputStream.bufferedReader().use { it.readText() }
            conn.disconnect()
            val releaseObj = JSONObject(releaseRaw)
            val assets = releaseObj.optJSONArray("assets")

            var versionJsonUrl = ""
            var webBundleZipUrl = ""
            var apkUrl = ""

            if (assets != null) {
                for (i in 0 until assets.length()) {
                    val asset = assets.optJSONObject(i) ?: continue
                    when (asset.optString("name")) {
                        "version.json" -> versionJsonUrl = asset.optString("browser_download_url")
                        "web-bundle.zip" -> webBundleZipUrl = asset.optString("browser_download_url")
                        "SegurancaFamiliar.apk" -> apkUrl = asset.optString("browser_download_url")
                    }
                }
            }

            if (versionJsonUrl.isBlank()) {
                emitUpdateStatus("error", "Pacote version.json ainda não encontrado nesta release.")
                return
            }

            val verConn = openFollowingRedirects(appendCacheBuster(versionJsonUrl))
            if (verConn.responseCode !in 200..299) {
                verConn.disconnect()
                emitUpdateStatus("error", "Falha ao ler versão disponível.")
                return
            }
            val verText = verConn.inputStream.bufferedReader().use { it.readText() }
            verConn.disconnect()
            val verObj = JSONObject(verText)
            val remoteBundleVer = verObj.optString("bundleVersion")
            val remoteNativeVer = verObj.optInt("nativeVersion", NATIVE_VERSION)

            val otaPrefs = getSharedPreferences(OTA_PREFS, Context.MODE_PRIVATE)
            val otaDir = otaPrefs.getString(KEY_OTA_DIR, null)
            val otaActive = !otaDir.isNullOrBlank() && File(otaDir, "index.html").exists()
            val savedOtaVer = if (otaActive) (otaPrefs.getString(KEY_OTA_VERSION, "") ?: "") else ""
            val bundledVer = getBundledBuildVersion()
            var activeLocalVer = bundledVer
            if (compareVersions(currentBundleVersion, activeLocalVer) > 0) {
                activeLocalVer = currentBundleVersion
            }
            if (savedOtaVer.isNotBlank() && compareVersions(savedOtaVer, activeLocalVer) > 0) {
                activeLocalVer = savedOtaVer
            }

            if (remoteNativeVer > NATIVE_VERSION && apkUrl.isNotBlank()) {
                emitUpdateStatus("downloading", "Baixando nova versão completa do APK (build $remoteBundleVer)...")
                val apkFile = File(cacheDir, "SegurancaFamiliar-update.apk")
                val apkConn = openFollowingRedirects(appendCacheBuster(apkUrl))
                if (apkConn.responseCode !in 200..299) {
                    apkConn.disconnect()
                    emitUpdateStatus("error", "Falha ao baixar o arquivo APK atualizado.")
                    return
                }
                apkConn.inputStream.use { input ->
                    FileOutputStream(apkFile).use { output -> input.copyTo(output) }
                }
                apkConn.disconnect()

                if (!apkFile.exists() || apkFile.length() < 100_000L) {
                    emitUpdateStatus("error", "Arquivo APK baixado está incompleto. Tente novamente.")
                    return
                }

                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !packageManager.canRequestPackageInstalls()) {
                    pendingApkFilePath = apkFile.absolutePath
                    pendingApkRemoteVer = remoteBundleVer
                    emitUpdateStatus(
                        "apk_ready",
                        "Libere 'Permitir desta fonte' na tela de permissões do Android que acabou de abrir e volte ao aplicativo para instalar automaticamente.",
                        remoteBundleVer
                    )
                    runOnUiThread {
                        val permIntent = Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES).apply {
                            data = Uri.parse("package:$packageName")
                            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                        }
                        runCatching { startActivity(permIntent) }
                    }
                    return
                }

                launchApkInstaller(apkFile, remoteBundleVer)
                return
            }

            if (remoteBundleVer.isNotBlank() && compareVersions(remoteBundleVer, activeLocalVer) <= 0) {
                emitUpdateStatus(
                    "up_to_date",
                    "Seu aplicativo já está na versão mais recente publicada no GitHub (build $activeLocalVer).",
                    activeLocalVer
                )
                return
            }

            if (webBundleZipUrl.isBlank()) {
                emitUpdateStatus("error", "Pacote web-bundle.zip não encontrado na release.")
                return
            }

            emitUpdateStatus("downloading", "Baixando atualização rápida (build $remoteBundleVer)...")
            val zipFile = File(cacheDir, "web-bundle-update.zip")
            val zipConn = openFollowingRedirects(appendCacheBuster(webBundleZipUrl))
            if (zipConn.responseCode !in 200..299) {
                zipConn.disconnect()
                emitUpdateStatus("error", "Falha ao baixar pacote de atualização.")
                return
            }
            zipConn.inputStream.use { input ->
                FileOutputStream(zipFile).use { output -> input.copyTo(output) }
            }
            zipConn.disconnect()

            val stagingDir = File(filesDir, "ota_staging")
            if (stagingDir.exists()) stagingDir.deleteRecursively()
            stagingDir.mkdirs()
            val stagingCanonical = stagingDir.canonicalPath + File.separator

            ZipInputStream(BufferedInputStream(zipFile.inputStream())).use { zis ->
                val buffer = ByteArray(8192)
                var entry = zis.nextEntry
                while (entry != null) {
                    val outFile = File(stagingDir, entry.name)
                    if (!outFile.canonicalPath.startsWith(stagingCanonical)) {
                        throw SecurityException("Entrada ZIP inválida.")
                    }
                    if (entry.isDirectory) {
                        outFile.mkdirs()
                    } else {
                        outFile.parentFile?.mkdirs()
                        BufferedOutputStream(FileOutputStream(outFile)).use { bos ->
                            var len = zis.read(buffer)
                            while (len > 0) {
                                bos.write(buffer, 0, len)
                                len = zis.read(buffer)
                            }
                        }
                    }
                    zis.closeEntry()
                    entry = zis.nextEntry
                }
            }
            runCatching { zipFile.delete() }

            if (!File(stagingDir, "index.html").exists()) {
                stagingDir.deleteRecursively()
                emitUpdateStatus("error", "Pacote baixado está incompleto. Nenhuma alteração aplicada.")
                return
            }

            val targetDir = File(filesDir, "ota_bundle_${System.currentTimeMillis()}")
            if (!stagingDir.renameTo(targetDir)) {
                emitUpdateStatus("error", "Não foi possível preparar pasta da atualização.")
                return
            }

            val previousPath = otaPrefs.getString(KEY_OTA_DIR, null)
            otaPrefs.edit()
                .putString(KEY_OTA_DIR, targetDir.absolutePath)
                .putString(KEY_OTA_VERSION, remoteBundleVer)
                .putInt(KEY_OTA_NATIVE_VERSION, NATIVE_VERSION)
                .apply()

            if (!previousPath.isNullOrBlank() && previousPath != targetDir.absolutePath) {
                runCatching { File(previousPath).deleteRecursively() }
            }

            emitUpdateStatus("applied", "Atualização concluída (build $remoteBundleVer)! Recarregando...", remoteBundleVer)
            runOnUiThread {
                android.os.Handler(mainLooper).postDelayed({
                    runCatching { bridge?.setServerBasePath(targetDir.absolutePath) }
                }, 450L)
            }
        }.onFailure { err ->
            emitUpdateStatus("error", err.message ?: "Erro ao verificar atualizações.")
        }
    }

    private fun ensureServiceRunningIfConfigured() {
        if (!BackgroundAlertEngine.isTrackingEnabled(this)) return
        val svcIntent = Intent(this, LocationForegroundService::class.java)
        runCatching {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                startForegroundService(svcIntent)
            } else {
                startService(svcIntent)
            }
        }
        BackgroundAlertEngine.scheduleNextAlarm(this, 25_000L)
        BackgroundAlertEngine.ensureWorkManagerScheduled(this)
    }

    private fun promptIgnoreBatteryOptimizationsIfNeeded() {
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
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.SEND_SMS) != PackageManager.PERMISSION_GRANTED) {
            needed.add(Manifest.permission.SEND_SMS)
        }
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECEIVE_SMS) != PackageManager.PERMISSION_GRANTED) {
            needed.add(Manifest.permission.RECEIVE_SMS)
        }
        if (needed.isNotEmpty()) {
            getSharedPreferences(OTA_PREFS, Context.MODE_PRIVATE)
                .edit()
                .putBoolean("sms_perm_requested", true)
                .apply()
            requestRuntimePerms.launch(needed.toTypedArray())
        } else {
            promptIgnoreBatteryOptimizationsIfNeeded()
        }
    }

    inner class NativeBridge {
        @JavascriptInterface
        fun isNativeApk(): Boolean = true

        @JavascriptInterface
        fun hasNotificationPermission(): Boolean {
            val enabledInOs = NotificationManagerCompat.from(this@MainActivity).areNotificationsEnabled()
            if (!enabledInOs) return false
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                return ContextCompat.checkSelfPermission(
                    this@MainActivity,
                    Manifest.permission.POST_NOTIFICATIONS
                ) == PackageManager.PERMISSION_GRANTED
            }
            return true
        }

        @JavascriptInterface
        fun requestNativeNotificationPermission() {
            runOnUiThread {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
                    ContextCompat.checkSelfPermission(
                        this@MainActivity,
                        Manifest.permission.POST_NOTIFICATIONS
                    ) != PackageManager.PERMISSION_GRANTED
                ) {
                    requestRuntimePerms.launch(arrayOf(Manifest.permission.POST_NOTIFICATIONS))
                    return@runOnUiThread
                }
                val intent = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).apply {
                        putExtra(Settings.EXTRA_APP_PACKAGE, packageName)
                    }
                } else {
                    Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
                        data = Uri.parse("package:$packageName")
                    }
                }
                runCatching { startActivity(intent) }
            }
        }

        @JavascriptInterface
        fun showTestNativeNotification() {
            val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                val ch = NotificationChannel(
                    TEST_CHANNEL_ID,
                    "Notificações Gerais",
                    NotificationManager.IMPORTANCE_HIGH
                ).apply {
                    description = "Testes e alertas gerais do Segurança Familiar."
                }
                nm.createNotificationChannel(ch)
            }
            val openIntent = PendingIntent.getActivity(
                this@MainActivity,
                9001,
                Intent(this@MainActivity, MainActivity::class.java),
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
            val notif = NotificationCompat.Builder(this@MainActivity, TEST_CHANNEL_ID)
                .setContentTitle("Segurança Familiar · Notificações ativas")
                .setContentText("Alertas de Pedido de Socorro e Check-in estão funcionando neste celular.")
                .setSmallIcon(android.R.drawable.ic_dialog_info)
                .setAutoCancel(true)
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setContentIntent(openIntent)
                .build()
            nm.notify(9001, notif)
        }

        @JavascriptInterface
        fun showFamilyNotification(payloadJson: String) {
            val obj = runCatching { JSONObject(payloadJson) }.getOrNull() ?: return
            val id = obj.optString("id").ifBlank { "sf_${System.currentTimeMillis()}" }
            val kind = obj.optString("kind")
            val title = obj.optString("title").ifBlank { "Segurança Familiar" }
            val body = obj.optString("body")
            if (kind == "attention") {
                if (BackgroundAlertEngine.markAndCheckEventNotified(this@MainActivity, "alarm_$id")) {
                    return
                }
                BackgroundAlertEngine.postDistressNotification(
                    this@MainActivity,
                    id,
                    title.removePrefix("URGENTE · Pedido de Socorro — ").ifBlank { "Familiar" },
                    "Celular",
                    body
                )
                return
            }
            if (BackgroundAlertEngine.markAndCheckEventNotified(this@MainActivity, id)) {
                return
            }
            BackgroundAlertEngine.postFamilyNotification(this@MainActivity, id, title, body)
        }

        @JavascriptInterface
        fun isIgnoringBatteryOptimizations(): Boolean {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return true
            val pm = getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return true
            return pm.isIgnoringBatteryOptimizations(packageName)
        }

        @JavascriptInterface
        fun requestIgnoreBatteryOptimizations() {
            runOnUiThread {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                    val launched = runCatching {
                        val i = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS).apply {
                            data = Uri.parse("package:$packageName")
                        }
                        startActivity(i)
                    }.isSuccess
                    if (!launched) {
                        runCatching {
                            startActivity(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS))
                        }
                    }
                }
            }
        }

        @JavascriptInterface
        fun canScheduleExactAlarms(): Boolean {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return true
            val am = getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return true
            return am.canScheduleExactAlarms()
        }

        @JavascriptInterface
        fun requestExactAlarmPermission() {
            runOnUiThread {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    runCatching {
                        startActivity(
                            Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM).apply {
                                data = Uri.parse("package:$packageName")
                            }
                        )
                    }
                }
            }
        }

        @JavascriptInterface
        fun hasBackgroundLocationPermission(): Boolean {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return true
            return ContextCompat.checkSelfPermission(
                this@MainActivity,
                Manifest.permission.ACCESS_BACKGROUND_LOCATION
            ) == PackageManager.PERMISSION_GRANTED
        }

        @JavascriptInterface
        fun requestBackgroundLocationPermission() {
            runOnUiThread {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    if (ContextCompat.checkSelfPermission(
                            this@MainActivity,
                            Manifest.permission.ACCESS_FINE_LOCATION
                        ) == PackageManager.PERMISSION_GRANTED &&
                        ContextCompat.checkSelfPermission(
                            this@MainActivity,
                            Manifest.permission.ACCESS_BACKGROUND_LOCATION
                        ) != PackageManager.PERMISSION_GRANTED
                    ) {
                        requestBgLocation.launch(Manifest.permission.ACCESS_BACKGROUND_LOCATION)
                        return@runOnUiThread
                    }
                }
                runCatching {
                    startActivity(
                        Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
                            data = Uri.parse("package:$packageName")
                        }
                    )
                }
            }
        }

        @JavascriptInterface
        fun hasSmsPermission(): Boolean {
            val canSend = ContextCompat.checkSelfPermission(
                this@MainActivity,
                Manifest.permission.SEND_SMS
            ) == PackageManager.PERMISSION_GRANTED
            val canReceive = ContextCompat.checkSelfPermission(
                this@MainActivity,
                Manifest.permission.RECEIVE_SMS
            ) == PackageManager.PERMISSION_GRANTED
            return canSend && canReceive
        }

        @JavascriptInterface
        fun requestSmsPermission() {
            runOnUiThread {
                val missing = mutableListOf<String>()
                if (ContextCompat.checkSelfPermission(
                        this@MainActivity,
                        Manifest.permission.SEND_SMS
                    ) != PackageManager.PERMISSION_GRANTED
                ) {
                    missing.add(Manifest.permission.SEND_SMS)
                }
                if (ContextCompat.checkSelfPermission(
                        this@MainActivity,
                        Manifest.permission.RECEIVE_SMS
                    ) != PackageManager.PERMISSION_GRANTED
                ) {
                    missing.add(Manifest.permission.RECEIVE_SMS)
                }
                if (missing.isEmpty()) return@runOnUiThread

                val otaPrefs = getSharedPreferences(OTA_PREFS, Context.MODE_PRIVATE)
                val requestedBefore = otaPrefs.getBoolean("sms_perm_requested", false)
                val canShowRationale = missing.any {
                    ActivityCompat.shouldShowRequestPermissionRationale(this@MainActivity, it)
                }
                if (requestedBefore && !canShowRationale) {
                    runCatching {
                        startActivity(
                            Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
                                data = Uri.parse("package:$packageName")
                            }
                        )
                    }
                    return@runOnUiThread
                }

                otaPrefs.edit().putBoolean("sms_perm_requested", true).apply()
                requestRuntimePerms.launch(missing.toTypedArray())
            }
        }

        @JavascriptInterface
        fun sendCircleSms(payloadJson: String): String {
            if (ContextCompat.checkSelfPermission(
                    this@MainActivity,
                    Manifest.permission.SEND_SMS
                ) != PackageManager.PERMISSION_GRANTED
            ) {
                return JSONObject().apply {
                    put("ok", false)
                    put("sentCount", 0)
                    put("failedCount", 0)
                    put("error", "Permissão de envio de SMS não liberada neste celular.")
                }.toString()
            }

            val obj = runCatching { JSONObject(payloadJson) }.getOrNull()
                ?: return JSONObject().apply {
                    put("ok", false)
                    put("sentCount", 0)
                    put("failedCount", 0)
                    put("error", "Dados de SMS inválidos.")
                }.toString()

            val message = obj.optString("message").trim()
            val phonesArr = obj.optJSONArray("phones")
            if (message.isBlank() || phonesArr == null || phonesArr.length() == 0) {
                return JSONObject().apply {
                    put("ok", false)
                    put("sentCount", 0)
                    put("failedCount", 0)
                    put("error", "Nenhum número de telefone cadastrado para envio.")
                }.toString()
            }

            val smsManager: SmsManager? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                getSystemService(SmsManager::class.java)
            } else {
                @Suppress("DEPRECATION")
                SmsManager.getDefault()
            }

            if (smsManager == null) {
                return JSONObject().apply {
                    put("ok", false)
                    put("sentCount", 0)
                    put("failedCount", 0)
                    put("error", "Serviço de SMS indisponível neste aparelho.")
                }.toString()
            }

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

            if (uniquePhones.isEmpty()) {
                return JSONObject().apply {
                    put("ok", false)
                    put("sentCount", 0)
                    put("failedCount", 0)
                    put("error", "Nenhum número de celular válido encontrado no círculo.")
                }.toString()
            }

            var sentCount = 0
            var failedCount = 0
            for (phone in uniquePhones) {
                val sent = runCatching {
                    val parts = smsManager.divideMessage(message)
                    if (parts.size > 1) {
                        smsManager.sendMultipartTextMessage(phone, null, parts, null, null)
                    } else {
                        smsManager.sendTextMessage(phone, null, message, null, null)
                    }
                }.isSuccess
                if (sent) {
                    sentCount += 1
                } else {
                    failedCount += 1
                }
            }

            return JSONObject().apply {
                put("ok", sentCount > 0)
                put("sentCount", sentCount)
                put("failedCount", failedCount)
            }.toString()
        }

        @JavascriptInterface
        fun getAppVersionInfo(): String {
            val otaPrefs = getSharedPreferences(OTA_PREFS, Context.MODE_PRIVATE)
            val otaVer = otaPrefs.getString(KEY_OTA_VERSION, "") ?: ""
            val otaDir = otaPrefs.getString(KEY_OTA_DIR, "") ?: ""
            val otaActive = otaDir.isNotBlank() && File(otaDir, "index.html").exists()
            return JSONObject().apply {
                put("nativeVersion", NATIVE_VERSION)
                put("bundledVersion", getBundledBuildVersion())
                put("otaVersion", if (otaActive) otaVer else "")
                put("otaActive", otaActive)
                put("githubRepo", getBundledGithubRepo())
            }.toString()
        }

        @JavascriptInterface
        fun checkAndInstallUpdate(githubRepo: String, currentBundleVersion: String) {
            httpExecutor.execute {
                performOtaOrApkUpdate(githubRepo, currentBundleVersion)
            }
        }

        @JavascriptInterface
        fun startGoogleLogin() {
            launchLoopbackGoogleAuth()
        }

        @JavascriptInterface
        fun getNativeSafeZoneState(): String {
            return BackgroundAlertEngine.getNativeSafeZoneStateJson(this@MainActivity)
        }

        @JavascriptInterface
        fun reportLocationFix(payloadJson: String) {
            val obj = runCatching { JSONObject(payloadJson) }.getOrNull() ?: return
            val lat = obj.optDouble("lat", Double.NaN)
            val lng = obj.optDouble("lng", Double.NaN)
            val accuracy = obj.optDouble("accuracy", 20.0)
            if (!lat.isFinite() || !lng.isFinite()) return

            httpExecutor.execute {
                val cfg = BackgroundAlertEngine.readConfig(this@MainActivity) ?: return@execute
                if (!cfg.optBoolean("sharingEnabled", true)) return@execute
                val outcome = BackgroundAlertEngine.processLocationSample(
                    this@MainActivity,
                    cfg,
                    lat,
                    lng,
                    accuracy,
                    0,
                    forceUpload = false,
                    isTelemetryTick = false
                )
                if (outcome.zoneStateChanged) {
                    BackgroundAlertEngine.notifyForegroundServiceZoneMode(this@MainActivity)
                }
            }
        }

        @JavascriptInterface
        fun startBackgroundLocation(configJson: String) {
            getSharedPreferences(LocationForegroundService.PREFS_NAME, Context.MODE_PRIVATE)
                .edit()
                .putString(LocationForegroundService.KEY_CONFIG_JSON, configJson)
                .putBoolean(LocationForegroundService.KEY_ENABLED, true)
                .apply()

            val cfg = runCatching { JSONObject(configJson) }.getOrNull()
            BackgroundAlertEngine.reconcileZoneStateWithConfig(this@MainActivity, cfg)
            BackgroundAlertEngine.syncGeofences(this@MainActivity, cfg)

            val svcIntent = Intent(this@MainActivity, LocationForegroundService::class.java)
            runCatching {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    startForegroundService(svcIntent)
                } else {
                    startService(svcIntent)
                }
            }
            BackgroundAlertEngine.scheduleNextAlarm(this@MainActivity, 25_000L)
            BackgroundAlertEngine.ensureWorkManagerScheduled(this@MainActivity)
        }

        @JavascriptInterface
        fun stopBackgroundLocation() {
            BackgroundAlertEngine.cancelScheduledAlarm(this@MainActivity)
            BackgroundAlertEngine.cancelWorkManager(this@MainActivity)
            BackgroundAlertEngine.removeAllGeofences(this@MainActivity)
            val svcIntent = Intent(this@MainActivity, LocationForegroundService::class.java).apply {
                action = LocationForegroundService.ACTION_STOP
            }
            runCatching { startService(svcIntent) }
        }

        @JavascriptInterface
        fun refreshAuthToken(idTokenOrJson: String) {
            if (idTokenOrJson.isBlank()) return
            val trimmed = idTokenOrJson.trim()
            if (trimmed.startsWith("{")) {
                val parsed = runCatching { JSONObject(trimmed) }.getOrNull() ?: return
                BackgroundAlertEngine.updateAuthTokens(
                    this@MainActivity,
                    parsed.optString("idToken"),
                    parsed.optString("refreshToken")
                )
            } else {
                BackgroundAlertEngine.updateAuthTokens(this@MainActivity, trimmed)
            }
        }

        @JavascriptInterface
        fun startDistressAlarm(payloadJson: String) {
            getSharedPreferences(LocationForegroundService.PREFS_NAME, Context.MODE_PRIVATE)
                .edit()
                .putLong(LocationForegroundService.KEY_LAST_BRIDGE_ALARM_MS, System.currentTimeMillis())
                .apply()
            val obj = runCatching { JSONObject(payloadJson) }.getOrNull()
            val checkInId = obj?.optString("checkInId") ?: ""
            val memberName = obj?.optString("memberName") ?: "Familiar"
            val deviceName = obj?.optString("deviceName") ?: "Celular"
            val message = obj?.optString("message") ?: "Pedido de Socorro ativo!"
            val svcIntent = Intent(this@MainActivity, SocorroAlarmService::class.java).apply {
                putExtra("checkInId", checkInId)
                putExtra("memberName", memberName)
                putExtra("deviceName", deviceName)
                putExtra("message", message)
            }
            val started = runCatching {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    startForegroundService(svcIntent)
                } else {
                    startService(svcIntent)
                }
            }.isSuccess
            if (!started) {
                BackgroundAlertEngine.postDistressNotification(
                    this@MainActivity,
                    checkInId.ifBlank { "bridge_${System.currentTimeMillis()}" },
                    memberName,
                    deviceName,
                    message
                )
            }
        }

        @JavascriptInterface
        fun stopDistressAlarm() {
            val prefs = getSharedPreferences(LocationForegroundService.PREFS_NAME, Context.MODE_PRIVATE)
            prefs.edit()
                .putLong(LocationForegroundService.KEY_LAST_BRIDGE_ALARM_MS, 0L)
                .apply()
            runCatching {
                stopService(Intent(this@MainActivity, SocorroAlarmService::class.java))
            }
            BackgroundAlertEngine.cancelDistressNotification(this@MainActivity)
            if (prefs.getBoolean(LocationForegroundService.KEY_ENABLED, false)) {
                runCatching {
                    val stopFallbackIntent = Intent(this@MainActivity, LocationForegroundService::class.java).apply {
                        action = LocationForegroundService.ACTION_STOP_FALLBACK_ALARM
                    }
                    startService(stopFallbackIntent)
                }
            }
        }
    }
}

class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (!BackgroundAlertEngine.isTrackingEnabled(context)) return
        val svcIntent = Intent(context, LocationForegroundService::class.java)
        runCatching {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                context.startForegroundService(svcIntent)
            } else {
                context.startService(svcIntent)
            }
        }
        BackgroundAlertEngine.scheduleNextAlarm(context, 15_000L)
        BackgroundAlertEngine.ensureWorkManagerScheduled(context)
    }
}
