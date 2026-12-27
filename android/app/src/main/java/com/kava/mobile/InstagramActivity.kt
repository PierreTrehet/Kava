package com.kava.mobile

import android.annotation.SuppressLint
import android.app.Activity
import android.content.Intent
import android.content.res.Configuration
import android.os.Bundle
import android.view.ViewGroup
import android.view.WindowManager
import android.webkit.CookieManager
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.Login
import androidx.compose.material.icons.automirrored.outlined.Logout
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import java.net.URI
import kotlinx.coroutines.delay

/** Fixed first-party sign-in page. No Javascript bridge, password fields or URLs from intents. */
class InstagramActivity : ComponentActivity() {
    private var browser: WebView? = null

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        enableEdgeToEdge()
        val account = (application as Kava).instagram
        account.beginLogin()
        if (account.confirm()) {
            setResult(RESULT_OK)
            finish()
            return
        }
        var failed by mutableStateOf(false)
        val web = runCatching {
            WebView(this).apply {
                // Instagram replaces its splash with a percentage-height page. WRAP_CONTENT
                // can give that page zero height even when the Compose host fills the screen.
                layoutParams = ViewGroup.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.MATCH_PARENT,
                )
                settings.apply {
                    allowFileAccess = false
                    allowContentAccess = false
                    mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
                    javaScriptEnabled = true
                    domStorageEnabled = true
                }
                CookieManager.getInstance().setAcceptThirdPartyCookies(this, false)
                webViewClient = object : WebViewClient() {
                    override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) =
                        request.isForMainFrame && !runCatching {
                            Links.instagramOrigin(URI(request.url.toString()))
                        }.getOrDefault(false)

                    override fun onReceivedError(
                        view: WebView,
                        request: WebResourceRequest,
                        error: android.webkit.WebResourceError,
                    ) {
                        if (request.isForMainFrame) failed = true
                    }
                }
                loadUrl("${INSTAGRAM}accounts/login/")
            }
        }.getOrNull()
        browser = web
        setContent {
            KavaTheme {
                val landscape =
                    LocalConfiguration.current.orientation == Configuration.ORIENTATION_LANDSCAPE
                // WebView scrolls to a tapped field, but not when an open keyboard rotates
                // over it. Keep the page and focus, then let a tap reopen the keyboard.
                LaunchedEffect(landscape) {
                    if (landscape) {
                        WindowInsetsControllerCompat(window, window.decorView)
                            .hide(WindowInsetsCompat.Type.ime())
                    }
                }
                Column(Modifier.fillMaxSize().safeDrawingPadding().imePadding().background(Paper)) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        ActionIcon(Icons.Outlined.Close, "Fermer") { finish() }
                        Text("www.instagram.com", style = type(16, 800))
                    }
                    Text(
                        "Kava garde cette session sur cet appareil pour les liens Instagram. Tu peux la retirer dans Réglages.",
                        style = type(13),
                        modifier = Modifier.padding(horizontal = 16.dp, vertical = 6.dp),
                    )
                    when {
                        web == null -> Text("Android System WebView est indisponible.")
                        failed -> TextAction("Réessayer", Icons.Outlined.Refresh) {
                            failed = false
                            web.loadUrl("${INSTAGRAM}accounts/login/")
                        }
                        else -> AndroidView(factory = { web }, modifier = Modifier.fillMaxSize())
                    }
                }
                if (web != null) LaunchedEffect(web) {
                    while (!isFinishing) {
                        delay(750)
                        if (account.confirm()) {
                            setResult(RESULT_OK)
                            finish()
                            break
                        }
                    }
                }
            }
        }
    }

    override fun onDestroy() {
        browser?.stopLoading()
        browser?.destroy()
        browser = null
        super.onDestroy()
    }
}

@Composable
internal fun StoryScope(model: KavaModel) {
    TextAction(
        if (model.allStories) "Revenir à la story partagée" else "Toutes les stories vidéo disponibles",
        if (model.allStories) Icons.Outlined.Movie else Icons.Outlined.VideoLibrary,
        onClick = model::switchStories,
    )
}

@Composable
internal fun InstagramAccount(model: KavaModel, retry: Boolean = false) {
    val context = LocalContext.current
    val session = model.app.instagram
    var connected by remember { mutableStateOf(session.connected()) }
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) { connected = session.connected() }
    var pending by rememberSaveable { mutableStateOf("") }
    val login = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) {
        connected = session.connected()
        if (it.resultCode == Activity.RESULT_OK && connected && retry && pending == model.link)
            model.analyze()
        pending = ""
    }
    val launch = {
        pending = model.link
        login.launch(Intent(context, InstagramActivity::class.java))
    }
    if (retry) {
        if (connected) {
            Text("Session Instagram enregistrée sur cet appareil.", style = type(13, 650))
        } else {
            TextAction(
                "Se connecter à Instagram",
                Icons.AutoMirrored.Outlined.Login,
                onClick = launch,
            )
        }
    } else {
        SectionTitle("Comptes connectés")
        SheetAction(
            if (connected) Icons.AutoMirrored.Outlined.Logout else Icons.AutoMirrored.Outlined.Login,
            "Instagram",
            if (connected) "Se déconnecter sur cet appareil"
            else "Se connecter pour les stories vidéo, reels et publications",
        ) {
            if (connected) {
                session.forget()
                connected = false
                model.message("Session Instagram retirée de Kava.")
            } else launch()
        }
    }
}
