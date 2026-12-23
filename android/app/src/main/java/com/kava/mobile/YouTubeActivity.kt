package com.kava.mobile

import android.annotation.SuppressLint
import android.content.Intent
import android.os.Bundle
import android.view.View
import android.view.ViewGroup
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.automirrored.outlined.OpenInNew
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat

/** The official, foreground-only YouTube player. No link to the extractor or its storage. */
class YouTubeActivity : ComponentActivity() {
    companion object {
        const val VIDEO_ID = "com.kava.mobile.VIDEO_ID"
    }

    private var player: WebView? = null
    private var customView by mutableStateOf<View?>(null)
    private var fullCallback: WebChromeClient.CustomViewCallback? = null
    private val bars by lazy { WindowInsetsControllerCompat(window, window.decorView) }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val id = intent.getStringExtra(VIDEO_ID)
        if (id == null || !Links.videoId.matches(id)) {
            finish()
            return
        }
        enableEdgeToEdge()
        bars.isAppearanceLightStatusBars = false
        val web =
            try {
                buildPlayer(id)
            } catch (_: RuntimeException) {
                openYouTube(this, id)
                finish()
                return
            }
        player = web
        val title = intent.getStringExtra(Intent.EXTRA_TITLE).orEmpty()
        val author = intent.getStringExtra(Intent.EXTRA_TEXT).orEmpty()
        setContent {
            KavaTheme {
                // Let WebView restore its surface before onHideCustomView detaches the fullscreen
                // one.
                BackHandler(customView != null) { fullCallback?.onCustomViewHidden() }
                Column(
                    Modifier.fillMaxSize()
                        .background(Forest)
                        .windowInsetsPadding(WindowInsets.safeDrawing)
                ) {
                    Row(
                        Modifier.fillMaxWidth().padding(horizontal = 6.dp, vertical = 4.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        ActionIcon(Icons.AutoMirrored.Outlined.ArrowBack, "Retour à Kava", Cream) {
                            finish()
                        }
                        Text(
                            "Lecteur YouTube",
                            Modifier.weight(1f).padding(horizontal = 6.dp),
                            style = type(17, 800),
                            color = Cream,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        ActionIcon(
                            Icons.AutoMirrored.Outlined.OpenInNew,
                            "Ouvrir dans YouTube",
                            Cream,
                        ) {
                            openYouTube(this@YouTubeActivity, id)
                        }
                    }
                    BoxWithConstraints(Modifier.fillMaxSize().background(Paper)) {
                        val wide = maxWidth > maxHeight
                        val height =
                            if (wide) maxHeight else (maxWidth * 9 / 16).coerceAtLeast(216.dp)
                        Column(Modifier.fillMaxSize()) {
                            AndroidView(
                                factory = { web },
                                modifier =
                                    Modifier.fillMaxWidth().height(height).background(Color.Black),
                            )
                            if (!wide) {
                                Column(
                                    Modifier.verticalScroll(rememberScrollState()).padding(20.dp)
                                ) {
                                    if (title.isNotBlank()) Text(title, style = type(21, 800))
                                    if (author.isNotBlank())
                                        Text(
                                            author,
                                            Modifier.padding(top = 5.dp),
                                            style = type(15, 650),
                                            color = Green,
                                        )
                                    Text(
                                        "La vidéo est lue par YouTube. Laisse cet écran ouvert pendant la lecture.",
                                        Modifier.padding(top = 18.dp),
                                        style = type(14),
                                        color = Muted,
                                    )
                                    TextAction(
                                        "Retour aux transferts",
                                        Icons.AutoMirrored.Outlined.ArrowBack,
                                    ) {
                                        finish()
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    @SuppressLint(
        "SetJavaScriptEnabled"
    ) // Required by the fixed HTTPS embed. No native JS interface.
    private fun buildPlayer(id: String): WebView =
        WebView(this).apply {
            // AndroidView defaults to WRAP_CONTENT. Chromium then gives percentage-height
            // elements a zero-height viewport, including when exiting fullscreen.
            layoutParams =
                ViewGroup.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.MATCH_PARENT,
                )
            setBackgroundColor(android.graphics.Color.BLACK)
            settings.apply {
                allowContentAccess = false
                allowFileAccess = false
                mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
                mediaPlaybackRequiresUserGesture = true
                domStorageEnabled = true
                javaScriptEnabled = true
            }
            webViewClient =
                object : WebViewClient() {
                    override fun shouldOverrideUrlLoading(
                        view: WebView,
                        request: WebResourceRequest,
                    ): Boolean {
                        if (!request.isForMainFrame) return false
                        val uri = request.url
                        if (
                            request.hasGesture() &&
                                uri.scheme == "https" &&
                                Links.source(uri.toString()) == "YouTube"
                        ) {
                            runCatching { startActivity(Intent(Intent.ACTION_VIEW, uri)) }
                        }
                        return true
                    }
                }
            webChromeClient =
                object : WebChromeClient() {
                    override fun onShowCustomView(view: View, callback: CustomViewCallback) {
                        if (customView != null) {
                            callback.onCustomViewHidden()
                            return
                        }
                        customView = view
                        fullCallback = callback
                        (window.decorView as ViewGroup).addView(view, -1, -1)
                        bars.systemBarsBehavior =
                            WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
                        bars.hide(WindowInsetsCompat.Type.systemBars())
                    }

                    override fun onHideCustomView() = leaveFullScreen()
                }
            // The base URL identifies this app to YouTube. Only a validated video ID varies.
            loadDataWithBaseURL(
                "https://$packageName/",
                """<!doctype html>
                <html lang="fr"><head>
                <meta name="viewport" content="width=device-width,initial-scale=1">
                <style>html,body,iframe{width:100%;height:100%;border:0;margin:0;background:#000;display:block}</style>
                </head><body><iframe title="Lecteur vidéo YouTube"
                  src="https://www.youtube.com/embed/$id?playsinline=1&amp;hl=fr"
                  allow="encrypted-media; fullscreen"
                  referrerpolicy="strict-origin-when-cross-origin"></iframe></body></html>""",
                "text/html",
                "utf-8",
                null,
            )
        }

    private fun leaveFullScreen() {
        val view = customView ?: return
        customView = null
        (view.parent as? ViewGroup)?.removeView(view)
        bars.show(WindowInsetsCompat.Type.systemBars())
        fullCallback = null
    }

    override fun onPause() {
        player?.onPause()
        super.onPause()
    }

    override fun onResume() {
        super.onResume()
        player?.onResume()
    }

    override fun onDestroy() {
        leaveFullScreen()
        super.onDestroy()
        player?.let {
            (it.parent as? ViewGroup)?.removeView(it)
            it.destroy()
        }
        player = null
    }
}
