package com.kava.mobile

import android.app.Activity
import android.app.SearchManager
import android.content.ComponentName
import android.os.Bundle
import android.provider.MediaStore
import androidx.core.content.ContextCompat
import androidx.media3.session.MediaController
import androidx.media3.session.SessionToken
import kotlinx.coroutines.launch

/**
 * Fallback for privileged media assistants using the older voice intent instead of MediaBrowser.
 */
class VoicePlaybackActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val app = application as Kava
        if (
            savedInstanceState == null &&
                intent.action == MediaStore.INTENT_ACTION_MEDIA_PLAY_FROM_SEARCH &&
                !app.discreet.value
        ) {
            val query = intent.getStringExtra(SearchManager.QUERY).orEmpty().take(160)
            val token = SessionToken(app, ComponentName(app, PlaybackService::class.java))
            val future = MediaController.Builder(app, token).buildAsync()
            future.addListener(
                {
                    app.scope.launch {
                        try {
                            val browser = runCatching { future.get() }.getOrNull() ?: return@launch
                            val catalog =
                                runCatching { app.carCatalog() }.getOrNull() ?: return@launch
                            val row = catalog.search(query).firstOrNull() ?: return@launch
                            val queue = catalog.queue(row.id) ?: return@launch
                            if (app.discreet.value) return@launch
                            browser.setMediaItems(
                                queue.items.map { it.asPlayerItem(playlistId = queue.playlist) },
                                queue.index,
                                queue.position,
                            )
                            browser.prepare()
                            browser.play()
                        } finally {
                            MediaController.releaseFuture(future)
                        }
                    }
                },
                ContextCompat.getMainExecutor(app),
            )
        }
        finish()
    }
}
