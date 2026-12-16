package io.github.chrisjowen.wheelhouse.tv

import android.annotation.SuppressLint
import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.TypedValue
import android.view.Gravity
import android.view.KeyEvent
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.WindowManager
import android.webkit.CookieManager
import android.webkit.PermissionRequest
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.window.OnBackInvokedDispatcher
import android.widget.FrameLayout
import android.widget.TextView
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONObject

/**
 * Wheelhouse on a TV: one full-screen WebView of the gateway's /tv, which signs the TV in as a
 * screen and opens the machine's Wheelhouse at /tv. The page does the rest; this app adds what a
 * WebView lacks on a TV: Back goes to the page first, the remote's mic key opens Talk to
 * Firstmate, and speech comes from Android's own recogniser ([Voice]), as WebView has no
 * SpeechRecognition.
 */
class MainActivity : Activity() {
    private lateinit var web: WebView
    private lateinit var offline: TextView
    private lateinit var voice: Voice
    private val handler = Handler(Looper.getMainLooper())
    private val retry = Runnable { load() }
    private var failed = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // /tv has its own ambient screen against burn-in, so the TV's screensaver stays away.
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        adopt(intent)

        web = WebView(this)
        offline = TextView(this).apply {
            setBackgroundColor(getColor(R.color.night))
            setTextColor(0xFFEEF1F3.toInt())
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 22f)
            gravity = Gravity.CENTER
            setPadding(96, 54, 96, 54)
            visibility = View.GONE
        }
        setContentView(FrameLayout(this).apply {
            addView(web, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT))
            addView(offline, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT))
        })
        voice = Voice(this) { js -> web.evaluateJavascript(js, null) }
        configure()
        // Android 13 and later hand Back to a callback, never to dispatchKeyEvent.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            onBackInvokedDispatcher.registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT) { back() }
        }
        load()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        if (adopt(intent)) load()
    }

    /** What the app opens: a debug build's `--es url` (or `--ez reset true`), else the built-in address. */
    private fun startUrl(): String =
        getSharedPreferences(PREFS, MODE_PRIVATE).getString(KEY_URL, null) ?: BuildConfig.START_URL

    /**
     * A debug build takes another address from adb (`am start … --es url http://127.0.0.1:4310/tv`),
     * kept until `--ez reset true`. A release build never does: any app on the TV could start it.
     */
    private fun adopt(intent: Intent?): Boolean {
        if (!BuildConfig.DEBUG || intent == null) return false
        val prefs = getSharedPreferences(PREFS, MODE_PRIVATE)
        if (intent.getBooleanExtra("reset", false)) {
            prefs.edit().remove(KEY_URL).apply()
            return true
        }
        val url = intent.getStringExtra("url") ?: return false
        if (Uri.parse(url).scheme !in setOf("https", "http")) return false
        prefs.edit().putString(KEY_URL, url).apply()
        return true
    }

    private fun load() {
        handler.removeCallbacks(retry)
        failed = false
        web.loadUrl(startUrl())
    }

    /** The gateway, its relay hosts (`<label>.<gateway>`) and their previews: the only pages the app opens. */
    private fun trusted(uri: Uri): Boolean {
        val base = Uri.parse(startUrl())
        val host = uri.host ?: return false
        val schemes = if (BuildConfig.DEBUG) setOf("https", "http") else setOf("https")
        return uri.scheme in schemes && (host == base.host || host.endsWith(".${base.host}"))
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun configure() {
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG)
        web.setBackgroundColor(getColor(R.color.night))
        web.isFocusable = true
        web.isFocusableInTouchMode = true
        web.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            mediaPlaybackRequiresUserGesture = false
            // The gateway's TV pages ask for a 1920px-wide viewport, which WebView honours only with
            // these; Wheelhouse's /tv scales its own 1920×1080 stage to whatever it gets.
            useWideViewPort = true
            loadWithOverviewMode = true
            // Both draw at a fixed size; the TV's font size would break them.
            textZoom = 100
            setSupportZoom(false)
            userAgentString = "$userAgentString WheelhouseTV/${BuildConfig.VERSION_NAME}"
        }
        // The screen's sign-in cookies, and a preview framed from its own relay host.
        CookieManager.getInstance().apply {
            setAcceptCookie(true)
            setAcceptThirdPartyCookies(web, true)
        }
        web.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean =
                !trusted(request.url)

            override fun onPageFinished(view: WebView, url: String) {
                if (!failed) offline.visibility = View.GONE
                view.requestFocus()
            }

            override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                if (!request.isForMainFrame) return
                failed = true
                val host = Uri.parse(startUrl()).host
                offline.text = "Wheelhouse can't reach $host.\n${error.description}\n\nTrying again every 15 seconds."
                offline.visibility = View.VISIBLE
                handler.postDelayed(retry, RETRY_MS)
            }

            override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                recreate()
                return true
            }
        }
        web.webChromeClient = object : WebChromeClient() {
            // Speech goes through the app's own recogniser; the page gets no camera or mic of its own.
            override fun onPermissionRequest(request: PermissionRequest) = request.deny()
        }
        if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            val base = Uri.parse(startUrl())
            val port = if (base.port > 0) ":${base.port}" else ""
            val rules = mutableSetOf("${base.scheme}://${base.host}$port")
            // Relay hosts are subdomains of a gateway's name; an address such as 127.0.0.1 has none.
            if (base.host?.any { it.isLetter() } == true && base.host != "localhost") {
                rules += "${base.scheme}://*.${base.host}$port"
            }
            // Only the top page speaks to the app: never a preview framed in it.
            WebViewCompat.addWebMessageListener(web, BRIDGE, rules) { _, message, _, isMainFrame, _ ->
                if (!isMainFrame || !trusted(Uri.parse(web.url ?: ""))) return@addWebMessageListener
                val m = runCatching { JSONObject(message.data ?: "") }.getOrNull() ?: return@addWebMessageListener
                when (m.optString("type")) {
                    "listen" -> voice.listen(m.optString("lang", "en-GB"))
                    "stop" -> voice.stop()
                }
            }
        }
    }

    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        when (event.keyCode) {
            KeyEvent.KEYCODE_BACK -> if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
                if (event.action == KeyEvent.ACTION_UP && !event.isCanceled) back()
                return true
            }
            // A remote's mic or search key, when the system lets it through (the Assistant button doesn't).
            KeyEvent.KEYCODE_SEARCH, KeyEvent.KEYCODE_VOICE_ASSIST -> {
                if (event.action == KeyEvent.ACTION_UP) page("mic")
                return true
            }
        }
        return super.dispatchKeyEvent(event)
    }

    /** Back closes what the page has open first; with nothing left to close, the app closes. */
    private fun back() {
        if (failed) return finish()
        web.evaluateJavascript("(function(){var t=window.wheelhouseTv;return t&&t.back?t.back():null})()") { r ->
            when (r) {
                "true" -> Unit
                "false" -> finish()
                else -> if (web.canGoBack()) web.goBack() else finish()
            }
        }
    }

    private fun page(fn: String) =
        web.evaluateJavascript("window.wheelhouseTv&&window.wheelhouseTv.$fn&&window.wheelhouseTv.$fn()", null)

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, results: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, results)
        if (requestCode == Voice.REQUEST) voice.permitted(results.firstOrNull() == 0)
    }

    override fun onResume() {
        super.onResume()
        web.onResume()
    }

    override fun onPause() {
        voice.pause()
        web.onPause()
        super.onPause()
    }

    override fun onDestroy() {
        handler.removeCallbacks(retry)
        voice.stop()
        web.destroy()
        super.onDestroy()
    }

    private companion object {
        const val PREFS = "wheelhouse"
        const val KEY_URL = "url"
        const val BRIDGE = "WheelhouseAndroid"
        const val RETRY_MS = 15_000L
    }
}
