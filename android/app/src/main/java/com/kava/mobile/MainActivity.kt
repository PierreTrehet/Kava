package com.kava.mobile

import android.app.PictureInPictureParams
import android.content.Intent
import android.graphics.Rect
import android.content.ClipboardManager
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.os.Build
import android.os.PowerManager
import android.util.Rational
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.viewModels
import androidx.compose.runtime.SideEffect
import androidx.core.view.WindowInsetsControllerCompat

class MainActivity : ComponentActivity() {
    private val model: KavaModel by viewModels()
    private var autoPicture = false
    private var videoBounds: Rect? = null
    private var pasteRequested = false
    internal val supportsPicture by lazy {
        packageManager.hasSystemFeature(PackageManager.FEATURE_PICTURE_IN_PICTURE)
    }

    private fun pictureParameters(automatic: Boolean): PictureInPictureParams {
        val video = model.player?.videoSize
        val ratio = if (video != null && video.width > 0 && video.height > 0)
            Rational(video.width, video.height).takeIf { it.toDouble() in .42..2.38 } else null
        val builder = PictureInPictureParams.Builder().setAspectRatio(ratio ?: Rational(16, 9))
        videoBounds?.let { builder.setSourceRectHint(it) }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) builder.setAutoEnterEnabled(automatic)
        return builder.build()
    }

    internal fun videoBounds(bounds: Rect) {
        if (!supportsPicture || isInPictureInPictureMode || bounds.isEmpty || bounds == videoBounds) return
        videoBounds = Rect(bounds)
        if (autoPicture && Build.VERSION.SDK_INT >= Build.VERSION_CODES.S)
            runCatching { setPictureInPictureParams(pictureParameters(true)) }
    }

    internal fun configurePicture(automatic: Boolean) {
        if (!supportsPicture || autoPicture == automatic) return
        autoPicture = automatic
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            runCatching { setPictureInPictureParams(pictureParameters(automatic)) }
        }
    }

    internal fun enterPicture() {
        if (!supportsPicture || isInPictureInPictureMode || model.player?.currentMediaItem == null) return
        if (!runCatching { enterPictureInPictureMode(pictureParameters(autoPicture)) }.getOrDefault(false))
            model.message("Image dans l’image indisponible. Vérifie l’autorisation de Kava dans Android.")
    }

    override fun onUserLeaveHint() {
        super.onUserLeaveHint()
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S && autoPicture && model.player?.isPlaying == true)
            enterPicture()
    }

    override fun onPictureInPictureModeChanged(isInPictureInPictureMode: Boolean, newConfig: Configuration) {
        super.onPictureInPictureModeChanged(isInPictureInPictureMode, newConfig)
        model.inPicture = isInPictureInPictureMode
    }

    override fun onStop() {
        // Dismissing the floating window pauses playback. Screen lock keeps the same audio service.
        if (model.inPicture && !isChangingConfigurations && getSystemService(PowerManager::class.java).isInteractive)
            model.player?.pause()
        super.onStop()
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge(
            statusBarStyle = SystemBarStyle.dark(0),
            navigationBarStyle = SystemBarStyle.light(0, 0),
        )
        model.inPicture = isInPictureInPictureMode
        if (savedInstanceState == null) receive(intent)
        setContent {
            val dark = model.expanded
            SideEffect {
                WindowInsetsControllerCompat(window, window.decorView)
                    .isAppearanceLightNavigationBars = !dark
            }
            KavaTheme { MobileApp(model) }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        receive(intent)
    }

    override fun onStart() {
        super.onStart()
        model.app.updates.onOpen()
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus && pasteRequested) pasteFromWidget()
    }

    private fun pasteFromWidget() {
        pasteRequested = false
        val clip = getSystemService(ClipboardManager::class.java)?.primaryClip
        val text = clip?.takeIf { it.itemCount > 0 }?.getItemAt(0)?.text?.toString()
        if (text.isNullOrBlank()) model.message("Aucun lien dans le presse-papiers.")
        else model.shared(text)
    }

    private fun receive(intent: Intent) {
        when (intent.action) {
            Intent.ACTION_SEND ->
                if (intent.type == "text/plain") {
                    val text = intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString().orEmpty()
                    model.shared(
                        text.ifBlank {
                            intent.clipData
                                ?.takeIf { it.itemCount > 0 }
                                ?.getItemAt(0)
                                ?.text
                                ?.toString()
                                .orEmpty()
                        }
                    )
                }
            SHOW_PLAYER -> model.expanded = true
            OPEN_WIDGET -> {
                val command = model.app.home.pending ?: return
                model.app.home.pending = null
                when (command) {
                    WidgetAction.PASTE -> {
                        model.expanded = false
                        model.page = Page.DOWNLOADS
                        pasteRequested = true
                        if (hasWindowFocus()) pasteFromWidget()
                    }
                    WidgetAction.PLAY -> model.resumeFromWidget()
                    WidgetAction.LIST -> model.openPinnedList()
                }
            }
        }
    }
}
