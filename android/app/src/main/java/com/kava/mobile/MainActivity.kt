package com.kava.mobile

import android.content.Intent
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

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge(
            statusBarStyle = SystemBarStyle.dark(0),
            navigationBarStyle = SystemBarStyle.light(0, 0),
        )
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
        }
    }
}
