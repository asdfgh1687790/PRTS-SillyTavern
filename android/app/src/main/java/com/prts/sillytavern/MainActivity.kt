package com.prts.sillytavern

import android.Manifest
import android.annotation.SuppressLint
import android.app.DownloadManager
import android.content.ContentValues
import android.content.Intent
import android.content.pm.PackageManager
import android.content.res.ColorStateList
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.provider.MediaStore
import android.util.Base64
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.URLUtil
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.launch
import java.io.BufferedOutputStream
import java.io.File
import java.io.FileOutputStream
import java.io.OutputStream
import java.util.concurrent.ConcurrentHashMap

class MainActivity : AppCompatActivity() {
    private lateinit var webView: WebView
    private lateinit var splashOverlay: FrameLayout
    private lateinit var statusText: TextView
    private lateinit var subHintText: TextView
    private lateinit var progressBar: ProgressBar
    private lateinit var retryButton: Button
    private lateinit var errorDetailView: TextView
    private lateinit var errorScroll: ScrollView

    private val downloadBridge = AndroidDownloadBridge()
    private var fileChooserCallback: ValueCallback<Array<Uri>>? = null
    private var loadedRunId = -1
    private var lastBackPressMs = 0L

    private val filePickerLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        val cb = fileChooserCallback
        fileChooserCallback = null
        if (cb == null) return@registerForActivityResult
        if (result.resultCode != RESULT_OK || result.data == null) {
            cb.onReceiveValue(null)
            return@registerForActivityResult
        }
        val data = result.data!!
        val clip = data.clipData
        val uris = if (clip != null && clip.itemCount > 0) {
            Array(clip.itemCount) { idx -> clip.getItemAt(idx).uri }
        } else {
            data.data?.let { arrayOf(it) }
        }
        cb.onReceiveValue(uris)
    }

    private val notifPermLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { /* optional notification permission on Android 13+ */ }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            if (ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS)
                != PackageManager.PERMISSION_GRANTED
            ) {
                notifPermLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
            }
        }

        val root = FrameLayout(this).apply {
            setBackgroundColor(Color.parseColor("#0C0E12"))
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT,
            )
        }

        // Android 15 (targetSdk 35) enforces edge-to-edge by default.
        // Apply status bar, display cutout, navigation bar, and IME insets to the root container so
        // neither PRTS shell nor vanilla SillyTavern's top bar ever overlaps the phone status bar.
        ViewCompat.setOnApplyWindowInsetsListener(root) { view, windowInsets ->
            val bars = windowInsets.getInsets(
                WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
            )
            val ime = windowInsets.getInsets(WindowInsetsCompat.Type.ime())
            val bottomInset = maxOf(bars.bottom, ime.bottom)
            view.setPadding(bars.left, bars.top, bars.right, bottomInset)
            WindowInsetsCompat.CONSUMED
        }

        webView = WebView(this).apply {
            layoutParams = FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT,
            )
            setBackgroundColor(Color.parseColor("#0C0E12"))
            visibility = View.INVISIBLE
        }
        configureWebView(webView)
        root.addView(webView)

        splashOverlay = buildSplashOverlay()
        root.addView(splashOverlay)

        setContentView(root)
        applySystemBarTheme(isLightPaper = false)

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (webView.visibility == View.VISIBLE) {
                    // Close open modal dialogs (Preset Stitcher), admire mode, popovers, or drawers before exiting
                    webView.evaluateJavascript(
                        """
                        (function() {
                            if (document.body.classList.contains('ak-admire-mode')) {
                                document.body.classList.remove('ak-admire-mode');
                                return 'closed';
                            }
                            if (typeof window.__prtsCloseOverlays === 'function' && window.__prtsCloseOverlays()) {
                                return 'closed';
                            }
                            var dlg = document.querySelector('dialog.popup[open]');
                            if (dlg) {
                                var btn = dlg.querySelector('.popup-button-cancel, .popup-button-ok, .popup-button-close');
                                if (btn) { btn.click(); return 'closed'; }
                            }
                            var pops = document.querySelectorAll('#ak-we-popover.is-open, #ak-proxy-popover.is-open, #ak-helper-popover.is-open, #ak-reader-popover.is-open, #ak-more-popover.is-open, #ak-quick-switcher-popover.is-open, #ak-quick-console-popover.is-open');
                            if (pops.length > 0) {
                                document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
                                return 'closed';
                            }
                            if (document.body.classList.contains('ak-drawer-open') || document.querySelector('#top-settings-holder .drawer-content.openDrawer')) {
                                document.getElementById('ak-btn-close-drawer')?.click();
                                document.getElementById('ak-drawer-scrim')?.click();
                                return 'closed';
                            }
                            return 'none';
                        })()
                        """.trimIndent()
                    ) { result ->
                        if (result == "\"closed\"") return@evaluateJavascript
                        val now = System.currentTimeMillis()
                        if (now - lastBackPressMs < 1800) {
                            moveTaskToBack(true)
                        } else {
                            lastBackPressMs = now
                            Toast.makeText(this@MainActivity, "再按一次返回切到后台（服务保持运行）", Toast.LENGTH_SHORT).show()
                        }
                    }
                } else {
                    moveTaskToBack(true)
                }
            }
        })

        observeServerState()
        ServerService.start(this)
    }

    override fun onPause() {
        super.onPause()
        // Pause active video wallpapers on backgrounding without freezing JS so streaming replies continue smoothly.
        if (::webView.isInitialized && webView.visibility == View.VISIBLE) {
            webView.evaluateJavascript("document.getElementById('ak-full-bg-video')?.pause?.();", null)
        }
    }

    override fun onResume() {
        super.onResume()
        if (::webView.isInitialized && webView.visibility == View.VISIBLE) {
            webView.evaluateJavascript("window.__prtsOnResume?.();", null)
        }
    }

    override fun onTrimMemory(level: Int) {
        super.onTrimMemory(level)
        if (level >= TRIM_MEMORY_RUNNING_LOW && ::webView.isInitialized) {
            webView.clearCache(false)
            webView.evaluateJavascript("window.__prtsOnMemoryTrim?.();", null)
        }
    }

    override fun onDestroy() {
        downloadBridge.abortAll()
        fileChooserCallback?.onReceiveValue(null)
        fileChooserCallback = null
        if (::webView.isInitialized) {
            try {
                (webView.parent as? ViewGroup)?.removeView(webView)
                webView.removeJavascriptInterface("PrtsAndroidBridge")
                webView.stopLoading()
                webView.destroy()
            } catch (_: Throwable) {
            }
        }
        super.onDestroy()
    }

    private fun dp(value: Int): Int = (value * resources.displayMetrics.density).toInt()

    private fun applySystemBarTheme(isLightPaper: Boolean) {
        try {
            val bgColor = Color.parseColor(if (isLightPaper) "#F6F2E8" else "#0C0E12")
            findViewById<View>(android.R.id.content)?.setBackgroundColor(bgColor)
            @Suppress("DEPRECATION")
            window.statusBarColor = bgColor
            @Suppress("DEPRECATION")
            window.navigationBarColor = Color.parseColor(if (isLightPaper) "#F3EEE4" else "#0B0D12")
            val controller = WindowInsetsControllerCompat(window, window.decorView)
            controller.isAppearanceLightStatusBars = isLightPaper
            controller.isAppearanceLightNavigationBars = isLightPaper
        } catch (_: Throwable) {
        }
    }

    private fun buildSplashOverlay(): FrameLayout {
        val wrapper = FrameLayout(this).apply {
            background = GradientDrawable(
                GradientDrawable.Orientation.TL_BR,
                intArrayOf(
                    Color.parseColor("#0D1118"),
                    Color.parseColor("#111A22"),
                    Color.parseColor("#0A0D12"),
                ),
            )
            layoutParams = FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT,
            )
        }

        // Clean PRTS terminal status card (neutral aesthetic, user chooses custom background & character color accent inside app)
        val card = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_HORIZONTAL
            setPadding(dp(24), dp(24), dp(24), dp(24))
            background = GradientDrawable().apply {
                setColor(Color.parseColor("#EE10141C"))
                setStroke(dp(1), Color.parseColor("#6642D6A4"))
                cornerRadius = dp(6).toFloat()
            }
            layoutParams = FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.WRAP_CONTENT,
                Gravity.CENTER,
            ).apply {
                setMargins(dp(22), dp(22), dp(22), dp(22))
            }
        }

        val badge = TextView(this).apply {
            text = "RHODES ISLAND // PRTS TERMINAL"
            textSize = 10.5f
            setTextColor(Color.parseColor("#42D6A4"))
            letterSpacing = 0.16f
            typeface = Typeface.MONOSPACE
            gravity = Gravity.CENTER
        }
        val title = TextView(this).apply {
            text = "PRTS-SillyTavern"
            textSize = 23f
            typeface = Typeface.DEFAULT_BOLD
            setTextColor(Color.WHITE)
            setPadding(0, dp(6), 0, dp(4))
            gravity = Gravity.CENTER
        }
        subHintText = TextView(this).apply {
            text = "v${BuildConfig.VERSION_NAME} · 离线本地酒馆 + 内置反代 + 预设缝合工坊"
            textSize = 11.5f
            setTextColor(Color.parseColor("#9BA6B8"))
            gravity = Gravity.CENTER
            setPadding(0, 0, 0, dp(14))
        }
        statusText = TextView(this).apply {
            text = "正在初始化本地酒馆环境…"
            textSize = 13.5f
            setTextColor(Color.parseColor("#E8ECF4"))
            gravity = Gravity.CENTER
            setPadding(0, 0, 0, dp(10))
        }
        progressBar = ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal).apply {
            max = 100
            progress = 10
            isIndeterminate = true
            progressTintList = ColorStateList.valueOf(Color.parseColor("#42D6A4"))
            indeterminateTintList = ColorStateList.valueOf(Color.parseColor("#42D6A4"))
            progressBackgroundTintList = ColorStateList.valueOf(Color.parseColor("#33FFFFFF"))
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                dp(6),
            )
        }
        errorDetailView = TextView(this).apply {
            textSize = 11f
            typeface = Typeface.MONOSPACE
            setTextColor(Color.parseColor("#FCA5A5"))
            visibility = View.GONE
            setPadding(0, dp(12), 0, dp(8))
        }
        errorScroll = ScrollView(this).apply {
            visibility = View.GONE
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                dp(160),
            )
            addView(errorDetailView)
        }
        retryButton = Button(this).apply {
            text = "重新启动服务"
            visibility = View.GONE
            setTextColor(Color.parseColor("#0B1015"))
            typeface = Typeface.DEFAULT_BOLD
            background = GradientDrawable().apply {
                setColor(Color.parseColor("#42D6A4"))
                cornerRadius = dp(4).toFloat()
            }
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                dp(42),
            ).apply {
                topMargin = dp(10)
            }
            setOnClickListener {
                errorDetailView.visibility = View.GONE
                errorScroll.visibility = View.GONE
                visibility = View.GONE
                ServerService.start(this@MainActivity)
            }
        }

        card.addView(badge)
        card.addView(title)
        card.addView(subHintText)
        card.addView(statusText)
        card.addView(progressBar)
        card.addView(errorScroll)
        card.addView(retryButton)
        wrapper.addView(card)
        return wrapper
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun configureWebView(wv: WebView) {
        CookieManager.getInstance().setAcceptCookie(true)
        CookieManager.getInstance().setAcceptThirdPartyCookies(wv, true)

        wv.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            allowFileAccess = true
            allowContentAccess = true
            mediaPlaybackRequiresUserGesture = false
            mixedContentMode = WebSettings.MIXED_CONTENT_ALWAYS_ALLOW
            useWideViewPort = true
            loadWithOverviewMode = true
            builtInZoomControls = false
            displayZoomControls = false
            setSupportMultipleWindows(true)
            javaScriptCanOpenWindowsAutomatically = true
            cacheMode = WebSettings.LOAD_DEFAULT
        }
        wv.overScrollMode = View.OVER_SCROLL_NEVER

        wv.addJavascriptInterface(downloadBridge, "PrtsAndroidBridge")

        wv.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
                val uri = request?.url ?: return false
                val host = uri.host ?: ""
                // Keep localhost SillyTavern inside WebView; open local proxy admin consoles (8787/8081) or external links in system browser
                if ((host == "127.0.0.1" || host == "localhost") && (uri.port == ServerController.DEFAULT_PORT || uri.port in 8000..8010)) {
                    return false
                }
                return try {
                    startActivity(Intent(Intent.ACTION_VIEW, uri))
                    true
                } catch (_: Throwable) {
                    false
                }
            }
        }

        wv.webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(
                webView: WebView?,
                filePathCallback: ValueCallback<Array<Uri>>?,
                fileChooserParams: FileChooserParams?,
            ): Boolean {
                fileChooserCallback?.onReceiveValue(null)
                fileChooserCallback = filePathCallback
                val intent = try {
                    fileChooserParams?.createIntent()
                } catch (_: Throwable) {
                    null
                } ?: Intent(Intent.ACTION_GET_CONTENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = "*/*"
                }
                if (fileChooserParams?.mode == FileChooserParams.MODE_OPEN_MULTIPLE) {
                    intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
                }
                return try {
                    filePickerLauncher.launch(intent)
                    true
                } catch (_: Throwable) {
                    fileChooserCallback = null
                    false
                }
            }

            override fun onCreateWindow(
                view: WebView?,
                isDialog: Boolean,
                isUserGesture: Boolean,
                resultMsg: android.os.Message?,
            ): Boolean {
                val href = view?.hitTestResult?.extra
                if (!href.isNullOrBlank()) {
                    try { startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(href))) } catch (_: Throwable) {}
                    return false
                }
                val tempWebView = WebView(this@MainActivity)
                tempWebView.webViewClient = object : WebViewClient() {
                    override fun shouldOverrideUrlLoading(v: WebView?, req: WebResourceRequest?): Boolean {
                        req?.url?.let { u ->
                            try { startActivity(Intent(Intent.ACTION_VIEW, u)) } catch (_: Throwable) {}
                        }
                        v?.destroy()
                        return true
                    }
                }
                val transport = resultMsg?.obj as? WebView.WebViewTransport ?: return false
                transport.webView = tempWebView
                resultMsg.sendToTarget()
                return true
            }
        }

        wv.setDownloadListener { url, userAgent, contentDisposition, mimeType, _ ->
            if (url.startsWith("blob:")) {
                val filename = URLUtil.guessFileName(url, contentDisposition, mimeType)
                    .ifBlank { "prts-export.zip" }
                val safeName = filename.replace("\\", "\\\\").replace("'", "\\'")
                val safeMime = (mimeType ?: "application/octet-stream").replace("'", "")
                val safeUrl = url.replace("'", "")
                wv.evaluateJavascript(
                    """
                    (async function() {
                        const bridge = window.PrtsAndroidBridge;
                        if (!bridge) return;
                        let transferId = '';
                        try {
                            const r = await fetch('$safeUrl');
                            const blob = await r.blob();
                            if (typeof bridge.beginChunkedSave === 'function') {
                                transferId = bridge.beginChunkedSave('$safeName', '$safeMime');
                                if (!transferId) return;
                                const chunkSize = 262144;
                                for (let offset = 0; offset < blob.size; offset += chunkSize) {
                                    const slice = blob.slice(offset, Math.min(offset + chunkSize, blob.size));
                                    const buf = new Uint8Array(await slice.arrayBuffer());
                                    let bin = '';
                                    const step = 32768;
                                    for (let i = 0; i < buf.length; i += step) {
                                        bin += String.fromCharCode.apply(null, buf.subarray(i, i + step));
                                    }
                                    if (!bridge.appendChunkBase64(transferId, btoa(bin))) {
                                        throw new Error('Chunk write failed');
                                    }
                                }
                                bridge.finishChunkedSave(transferId, '$safeName');
                            } else {
                                const fr = new FileReader();
                                fr.onloadend = () => {
                                    const b64 = String(fr.result || '').split(',')[1] || '';
                                    bridge.saveBase64File('$safeName', b64);
                                };
                                fr.readAsDataURL(blob);
                            }
                        } catch (e) {
                            if (transferId && typeof bridge.abortChunkedSave === 'function') {
                                bridge.abortChunkedSave(transferId);
                            }
                        }
                    })();
                    """.trimIndent(),
                    null,
                )
                return@setDownloadListener
            }
            try {
                val filename = URLUtil.guessFileName(url, contentDisposition, mimeType)
                val req = DownloadManager.Request(Uri.parse(url)).apply {
                    setMimeType(mimeType)
                    addRequestHeader("User-Agent", userAgent)
                    addRequestHeader("Cookie", CookieManager.getInstance().getCookie(url) ?: "")
                    setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
                    setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, filename)
                }
                getSystemService(DownloadManager::class.java).enqueue(req)
                Toast.makeText(this, "开始下载：$filename", Toast.LENGTH_SHORT).show()
            } catch (e: Throwable) {
                Toast.makeText(this, "下载失败：${e.message}", Toast.LENGTH_SHORT).show()
            }
        }
    }

    private fun observeServerState() {
        lifecycleScope.launch {
            ServerController.state.collect { st ->
                when (st) {
                    is ServerController.State.Preparing -> {
                        splashOverlay.visibility = View.VISIBLE
                        retryButton.visibility = View.GONE
                        errorDetailView.visibility = View.GONE
                        errorScroll.visibility = View.GONE
                        statusText.text = st.message
                        progressBar.visibility = View.VISIBLE
                        progressBar.isIndeterminate = st.progress <= 5
                        progressBar.progress = st.progress
                    }
                    ServerController.State.Starting -> {
                        splashOverlay.visibility = View.VISIBLE
                        retryButton.visibility = View.GONE
                        errorDetailView.visibility = View.GONE
                        errorScroll.visibility = View.GONE
                        statusText.text = "正在拉起本地 PRTS-SillyTavern 引擎…"
                        progressBar.visibility = View.VISIBLE
                        progressBar.isIndeterminate = true
                    }
                    is ServerController.State.Running -> {
                        splashOverlay.visibility = View.GONE
                        webView.visibility = View.VISIBLE
                        if (loadedRunId != st.runId) {
                            loadedRunId = st.runId
                            webView.loadUrl(st.url)
                        }
                    }
                    is ServerController.State.Failed -> {
                        splashOverlay.visibility = View.VISIBLE
                        webView.visibility = View.INVISIBLE
                        progressBar.visibility = View.GONE
                        statusText.text = "启动遇到问题"
                        errorDetailView.text = st.message
                        errorDetailView.visibility = View.VISIBLE
                        errorScroll.visibility = View.VISIBLE
                        retryButton.visibility = View.VISIBLE
                    }
                    ServerController.State.Stopped -> {
                        splashOverlay.visibility = View.VISIBLE
                        progressBar.visibility = View.GONE
                        statusText.text = "后台服务已停止"
                        retryButton.visibility = View.VISIBLE
                    }
                }
            }
        }
    }

    private class ActiveDownload(
        val stream: OutputStream,
        val displayName: String,
        val mediaUri: Uri? = null,
        val legacyFile: File? = null,
    )

    inner class AndroidDownloadBridge {
        private val activeDownloads = ConcurrentHashMap<String, ActiveDownload>()

        fun abortAll() {
            for (id in activeDownloads.keys.toList()) {
                abortChunkedSave(id)
            }
        }

        @JavascriptInterface
        fun setThemeMode(isLightPaper: Boolean) {
            runOnUiThread { applySystemBarTheme(isLightPaper) }
        }

        private fun openDownloadTarget(filename: String, mimeType: String): ActiveDownload {
            val safeName = filename.replace(Regex("[\\\\/:*?\"<>|]"), "_").ifBlank { "prts-export.bin" }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                val values = ContentValues().apply {
                    put(MediaStore.Downloads.DISPLAY_NAME, safeName)
                    put(MediaStore.Downloads.MIME_TYPE, mimeType.ifBlank { "application/octet-stream" })
                    put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS)
                    put(MediaStore.Downloads.IS_PENDING, 1)
                }
                val uri = contentResolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
                    ?: throw IllegalStateException("无法创建下载文件")
                val raw = contentResolver.openOutputStream(uri)
                    ?: throw IllegalStateException("无法打开下载输出流")
                return ActiveDownload(BufferedOutputStream(raw, 65536), safeName, mediaUri = uri)
            }
            val dir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS)
            dir.mkdirs()
            val outFile = File(dir, safeName)
            return ActiveDownload(BufferedOutputStream(FileOutputStream(outFile), 65536), safeName, legacyFile = outFile)
        }

        @JavascriptInterface
        fun beginChunkedSave(filename: String, mimeType: String): String {
            return try {
                val id = "dl_${System.nanoTime()}"
                activeDownloads[id] = openDownloadTarget(filename, mimeType)
                id
            } catch (e: Throwable) {
                runOnUiThread {
                    Toast.makeText(this@MainActivity, "创建下载失败：${e.message}", Toast.LENGTH_LONG).show()
                }
                ""
            }
        }

        @JavascriptInterface
        fun appendChunkBase64(transferId: String, base64Chunk: String): Boolean {
            val target = activeDownloads[transferId] ?: return false
            return try {
                if (base64Chunk.isNotEmpty()) {
                    val bytes = Base64.decode(base64Chunk, Base64.DEFAULT)
                    target.stream.write(bytes)
                }
                true
            } catch (e: Throwable) {
                abortChunkedSave(transferId)
                runOnUiThread {
                    Toast.makeText(this@MainActivity, "写入下载失败：${e.message}", Toast.LENGTH_LONG).show()
                }
                false
            }
        }

        @JavascriptInterface
        fun finishChunkedSave(transferId: String, filename: String) {
            val target = activeDownloads.remove(transferId) ?: return
            try {
                target.stream.flush()
                target.stream.close()
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && target.mediaUri != null) {
                    val values = ContentValues().apply { put(MediaStore.Downloads.IS_PENDING, 0) }
                    contentResolver.update(target.mediaUri, values, null, null)
                }
                runOnUiThread {
                    Toast.makeText(this@MainActivity, "已保存到下载目录：${target.displayName}", Toast.LENGTH_LONG).show()
                }
            } catch (e: Throwable) {
                runOnUiThread {
                    Toast.makeText(this@MainActivity, "保存失败：${e.message}", Toast.LENGTH_LONG).show()
                }
            }
        }

        @JavascriptInterface
        fun abortChunkedSave(transferId: String) {
            val target = activeDownloads.remove(transferId) ?: return
            try { target.stream.close() } catch (_: Throwable) {}
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && target.mediaUri != null) {
                    contentResolver.delete(target.mediaUri, null, null)
                } else {
                    target.legacyFile?.delete()
                }
            } catch (_: Throwable) {}
        }

        @JavascriptInterface
        fun saveBase64File(filename: String, base64Data: String) {
            val id = beginChunkedSave(filename, "application/octet-stream")
            if (id.isEmpty()) return
            if (appendChunkBase64(id, base64Data)) {
                finishChunkedSave(id, filename)
            }
        }
    }
}
