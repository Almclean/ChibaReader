package dev.chibareader.app

import android.content.Intent
import android.content.res.Configuration
import android.net.Uri
import android.os.Bundle
import android.view.ActionMode
import android.view.ViewGroup
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.activity.OnBackPressedCallback
import androidx.activity.enableEdgeToEdge
import androidx.core.content.IntentCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import java.lang.ref.WeakReference
import java.util.concurrent.Executors

class MainActivity : TauriActivity() {
    companion object {
        @Volatile
        private var currentRef: WeakReference<MainActivity>? = null

        fun currentActivity(): MainActivity? = currentRef?.get()
    }

    class ChibaWebBridge(private val onEditingChanged: (Boolean) -> Unit) {
        @JavascriptInterface
        fun setEditing(editing: Boolean) {
            onEditingChanged(editing)
        }
    }

    private var webView: WebView? = null

    @Volatile
    var editingText: Boolean = false

    private var lastDarkChrome: Boolean? = null
    private var lastReading: Boolean = false
    private var lastInsets: WindowInsetsCompat? = null
    private val intentExecutor = Executors.newSingleThreadExecutor()

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        WindowCompat.setDecorFitsSystemWindows(window, false)
        super.onCreate(savedInstanceState)
        currentRef = WeakReference(this)
        if (savedInstanceState == null) {
            handleIncomingIntent(intent)
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleIncomingIntent(intent)
    }

    override fun onResume() {
        super.onResume()
        currentRef = WeakReference(this)
        pushCachedMetrics()
    }

    override fun onDestroy() {
        if (currentRef?.get() === this) {
            currentRef = null
        }
        intentExecutor.shutdownNow()
        super.onDestroy()
    }

    override fun onWebViewCreate(webView: WebView) {
        super.onWebViewCreate(webView)
        this.webView = webView

        if (BuildConfig.DEBUG) {
            WebView.setWebContentsDebuggingEnabled(true)
        }

        webView.settings.textZoom = 100
        webView.settings.useWideViewPort = true
        webView.settings.loadWithOverviewMode = true
        webView.layoutParams = ViewGroup.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT,
        )
        webView.addJavascriptInterface(ChibaWebBridge { editingText = it }, "ChibaAndroid")

        // Register back handler here (after Tauri's AppPlugin init) because OnBackPressedDispatcher is LIFO.
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                val wv = this@MainActivity.webView
                if (wv == null) {
                    moveTaskToBack(true)
                    return
                }
                wv.evaluateJavascript(
                    "(function(){ try { return String(Boolean(window.__chibaBack && window.__chibaBack())); } catch(e) { return 'false'; } })()",
                ) { res ->
                    if (res != "\"true\"" && res != "true") {
                        moveTaskToBack(true)
                    }
                }
            }
        })

        ViewCompat.setOnApplyWindowInsetsListener(webView) { view, insets ->
            lastInsets = insets
            pushInsetsToWebView(insets)
            ViewCompat.onApplyWindowInsets(view, insets)
        }
        ViewCompat.requestApplyInsets(webView)

        webView.post { pushCachedMetrics() }
        webView.postDelayed({ pushCachedMetrics() }, 400L)
        webView.postDelayed({ pushCachedMetrics() }, 1200L)
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        pushFontScaleToWebView(newConfig.fontScale)
        val wv = webView
        if (wv != null) {
            wv.requestLayout()
            wv.invalidate()
            wv.post {
                ViewCompat.requestApplyInsets(wv)
                wv.requestLayout()
                wv.invalidate()
                pushCachedMetrics()
            }
            wv.postDelayed({
                ViewCompat.requestApplyInsets(wv)
                wv.invalidate()
                pushCachedMetrics()
            }, 250L)
        }
        setSystemBars(lastDarkChrome, lastReading)
    }

    override fun onActionModeStarted(mode: ActionMode?) {
        super.onActionModeStarted(mode)
        if (!editingText) {
            mode?.finish()
        }
    }

    fun setSystemBars(darkChrome: Boolean?, reading: Boolean) {
        lastDarkChrome = darkChrome
        lastReading = reading
        runOnUiThread {
            val isNightMode =
                (resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES
            val isDark = darkChrome ?: isNightMode
            val lightBars = !isDark
            val controller = WindowInsetsControllerCompat(window, window.decorView)
            controller.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            if (reading) {
                controller.hide(WindowInsetsCompat.Type.statusBars())
            } else {
                controller.show(WindowInsetsCompat.Type.statusBars())
            }
            controller.isAppearanceLightStatusBars = lightBars
            controller.isAppearanceLightNavigationBars = lightBars
            val targetView = webView ?: window.decorView
            ViewCompat.requestApplyInsets(targetView)
            webView?.postDelayed({ pushCachedMetrics() }, 150L)
        }
    }

    private fun pushCachedMetrics() {
        val targetView = webView ?: window.decorView
        val currentInsets = ViewCompat.getRootWindowInsets(targetView) ?: lastInsets
        if (currentInsets != null) {
            pushInsetsToWebView(currentInsets)
        }
        pushFontScaleToWebView(resources.configuration.fontScale)
    }

    private fun pushInsetsToWebView(insets: WindowInsetsCompat) {
        val wv = webView ?: return
        val density = resources.displayMetrics.density.takeIf { it > 0f } ?: 1f
        val safe = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
        val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
        val top = safe.top / density
        val bottom = safe.bottom / density
        val left = safe.left / density
        val right = safe.right / density
        val keyboard = maxOf(0f, (ime.bottom - safe.bottom) / density)
        val js = "window.__chibaSetInsets && window.__chibaSetInsets({top:$top,bottom:$bottom,left:$left,right:$right,keyboard:$keyboard});"
        wv.post { wv.evaluateJavascript(js, null) }
    }

    private fun pushFontScaleToWebView(fontScale: Float) {
        val wv = webView ?: return
        val js = "window.__chibaSetFontScale && window.__chibaSetFontScale($fontScale);"
        wv.post { wv.evaluateJavascript(js, null) }
    }

    private fun handleIncomingIntent(intent: Intent?) {
        if (intent == null) return
        if ((intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) return

        val uris = linkedSetOf<Uri>()
        when (intent.action) {
            Intent.ACTION_VIEW -> {
                intent.data?.let { uris.add(it) }
                collectClipDataUris(intent, uris)
            }
            Intent.ACTION_SEND -> {
                IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri::class.java)?.let {
                    uris.add(it)
                }
                collectClipDataUris(intent, uris)
            }
            Intent.ACTION_SEND_MULTIPLE -> {
                IntentCompat.getParcelableArrayListExtra(intent, Intent.EXTRA_STREAM, Uri::class.java)?.forEach {
                    uris.add(it)
                }
                collectClipDataUris(intent, uris)
            }
            else -> return
        }

        val validUris = uris.filter { u ->
            val s = u.scheme?.lowercase()
            s == "content" || s == "file"
        }
        if (validUris.isEmpty()) return

        intentExecutor.execute {
            val copiedPaths = validUris.mapNotNull { uri ->
                FileHelper.copyUriToInbox(this, uri)
            }
            if (copiedPaths.isNotEmpty()) {
                ChibaAndroidPlugin.deliverIncomingPaths(copiedPaths)
            }
        }
    }

    private fun collectClipDataUris(intent: Intent, out: MutableSet<Uri>) {
        val clip = intent.clipData ?: return
        for (i in 0 until clip.itemCount) {
            clip.getItemAt(i)?.uri?.let { out.add(it) }
        }
    }
}
