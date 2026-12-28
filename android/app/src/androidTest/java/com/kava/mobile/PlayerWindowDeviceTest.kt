@file:androidx.annotation.OptIn(androidx.media3.common.util.UnstableApi::class)

package com.kava.mobile

import android.content.Intent
import android.os.SystemClock
import android.view.View
import android.view.ViewGroup
import androidx.core.content.FileProvider
import androidx.lifecycle.ViewModelProvider
import androidx.media3.common.Player
import androidx.media3.ui.PlayerView
import androidx.test.core.app.ActivityScenario
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test

/**
 * Requires a synthetic, silent 10-second window-fixture.mp4 in this debug app's external directory.
 */
class PlayerWindowDeviceTest {
    private val app =
        InstrumentationRegistry.getInstrumentation().targetContext.applicationContext as Kava

    private fun View.video(): PlayerView? {
        if (this is PlayerView) return this
        if (this is ViewGroup)
            for (i in 0 until childCount) getChildAt(i).video()?.let {
                return it
            }
        return null
    }

    @Test
    fun miniWidgetAndPausedPictureUseTheExistingController() = runBlocking {
        assumeTrue(
            BuildConfig.DEBUG &&
                InstrumentationRegistry.getArguments().getString("kavaWindow") == "yes"
        )
        val source = File(requireNotNull(app.getExternalFilesDir(null)), "window-fixture.mp4")
        val directory = File(app.cacheDir, "shared-clips").apply { mkdirs() }
        val file = File.createTempFile("window-", ".mp4", directory)
        source.copyTo(file, overwrite = true)
        val uri = FileProvider.getUriForFile(app, app.packageName + ".clips", file)
        val row =
            Media(
                title = "Mire",
                url = "",
                hidden = true,
                imported = true,
                uri = uri.toString(),
                size = file.length(),
                kind = Kind.VIDEO,
                phase = Phase.READY,
                fileName = file.name,
                seconds = 10,
            )
        val status = app.updates.status.value
        app.updates.status.value = status.copy(automatic = false)
        try {
            app.catalog.insert(listOf(row))
            ActivityScenario.launch(MainActivity::class.java).use { scenario ->
                fun activity(action: (MainActivity, KavaModel) -> Unit) {
                    scenario.onActivity { action(it, ViewModelProvider(it)[KavaModel::class.java]) }
                }
                fun waitFor(label: String, test: (MainActivity, KavaModel) -> Boolean) {
                    repeat(100) {
                        var ready = false
                        activity { a, model -> ready = test(a, model) }
                        if (ready) {
                            InstrumentationRegistry.getInstrumentation()
                                .sendStatus(
                                    0,
                                    android.os.Bundle().apply {
                                        putString("stream", "\nKAVA_WINDOW $label\n")
                                    },
                                )
                            return
                        }
                        SystemClock.sleep(100)
                    }
                    var detail = ""
                    activity { a, m ->
                        val p = m.player
                        val saved = app.memory.last.value
                        detail = "selected=" + (p?.currentMediaItem?.mediaId == row.id) +
                            " time=" + p?.currentPosition + " ready=" + p?.playWhenReady +
                            " playing=" + p?.isPlaying + " state=" + p?.playbackState +
                            " current=" + (saved.currentId == row.id) +
                            " saved=" + saved.position + " pip=" + a.isInPictureInPictureMode
                    }
                    throw AssertionError("État absent · $label · $detail")
                }
                var original: Player? = null
                waitFor("lecteur") { _, m -> m.player != null && row.id in m.shelf.value.byId }
                activity { a, m ->
                    assumeTrue(a.supportsPicture)
                    original = m.player
                    m.play(row)
                }
                waitFor("lecture vidéo") { a, m ->
                    a.window.decorView.video() != null &&
                        m.player?.isPlaying == true &&
                        (m.player?.currentPosition ?: 0) > 250
                }
                activity { _, m ->
                    m.player?.pause()
                    m.player?.seekTo(2400)
                    m.expanded = false
                    m.page = Page.LIBRARY
                }
                waitFor("lecteur réduit en pause") { a, m ->
                    !m.expanded &&
                        m.player === original &&
                        m.player?.isPlaying == false &&
                        a.window.decorView.video() != null &&
                        (m.player?.currentPosition ?: -1L) in 2350L..2500L
                }
                activity { a, _ ->
                    a.startActivity(
                        Intent(a, WidgetLaunchActivity::class.java)
                            .setAction(WidgetAction.PLAY.name)
                    )
                }
                // Leave room for the controller's optimistic clock to settle
                // before pausing. A pause requested at 2600 ms can be confirmed
                // a few ms earlier by the decoder. Keep the service threshold
                // and the controller/decoder agreement checks below.
                waitFor("reprise par le raccourci") { _, m ->
                    m.expanded &&
                        m.player === original &&
                        m.player?.isPlaying == true &&
                        (m.player?.currentPosition ?: -1L) in 3000L..9000L &&
                        m.player?.mediaItemCount == 1
                }
                activity { _, m -> m.player?.pause() }
                // Pause reaches the service through MediaController asynchronously. Use the
                // position acknowledged by the service, not the optimistic controller clock.
                waitFor("pause confirmée par le service") { _, m ->
                    val saved = app.memory.last.value
                    saved.currentId == row.id &&
                        saved.position >= 2600L &&
                        m.player?.playWhenReady == false &&
                        m.player?.isPlaying == false &&
                        kotlin.math.abs(saved.position - (m.player?.currentPosition ?: 0L)) <= 80L
                }
                val position = app.memory.last.value.position
                activity { a, _ -> a.enterPicture() }
                waitFor("image dans l’image") { a, m ->
                    a.isInPictureInPictureMode &&
                        m.inPicture &&
                        m.player === original &&
                        m.player?.playWhenReady == false &&
                        a.window.decorView.video() != null
                }
                activity { a, m ->
                    assertEquals(
                        position.toDouble(),
                        requireNotNull(m.player).currentPosition.toDouble(),
                        100.0,
                    )
                    a.startActivity(
                        Intent(a, MainActivity::class.java)
                            .setAction(SHOW_PLAYER)
                            .addFlags(
                                Intent.FLAG_ACTIVITY_SINGLE_TOP or
                                    Intent.FLAG_ACTIVITY_REORDER_TO_FRONT
                            )
                    )
                }
                waitFor("retour depuis l’image dans l’image") { a, m ->
                    !a.isInPictureInPictureMode &&
                        !m.inPicture &&
                        m.player === original &&
                        !requireNotNull(m.player).playWhenReady &&
                        m.player?.currentMediaItem?.mediaId == row.id
                }
                activity { _, m ->
                    assertEquals(
                        position.toDouble(),
                        requireNotNull(m.player).currentPosition.toDouble(),
                        100.0,
                    )
                    m.player?.stop()
                    m.player?.clearMediaItems()
                    m.expanded = false
                }
                waitFor("fermeture") { a, m ->
                    m.player?.mediaItemCount == 0 &&
                        !m.inPicture &&
                        a.window.decorView.video() == null
                }
            }
        } finally {
            app.updates.status.value = status
            app.catalog.forget(row.id)
            file.delete()
        }
    }
}
