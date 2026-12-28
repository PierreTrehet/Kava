@file:androidx.annotation.OptIn(androidx.media3.common.util.UnstableApi::class)

package com.kava.mobile

import androidx.media3.common.MediaItem
import androidx.media3.common.Player
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.ShuffleOrder
import androidx.media3.session.MediaController
import androidx.media3.session.MediaSession
import androidx.test.platform.app.InstrumentationRegistry
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test

/** Isolated Media3 session, no playback, no database edits, no pairing or server. */
class QueueHandoffDeviceTest {
    @Test
    fun controllerReturnsOnlyTheCurrentAndRemainingShuffledTracks() = runBlocking {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        assumeTrue(context.packageName == "com.kava.mobile.debug")
        val main = Dispatchers.Main.immediate
        val player = withContext(main) { ExoPlayer.Builder(context).build() }
        try {
            val session =
                withContext(main) {
                    val entries =
                        List(5) {
                            MediaItem.Builder()
                                .setMediaId("m$it")
                                .setUri("file:///synthetic-$it.mp4")
                                .build()
                        }
                    player.setMediaItems(entries, 1, 4221L)
                    player.setShuffleOrder(
                        ShuffleOrder.DefaultShuffleOrder(intArrayOf(3, 1, 4, 2, 0), 8L)
                    )
                    player.repeatMode = Player.REPEAT_MODE_ALL
                    player.shuffleModeEnabled = true
                    val source = PrivateSessionPlayer(player).apply { discreet = true }
                    MediaSession.Builder(context, source).setId("kava-handoff-test").build()
                }
            try {
                val future =
                    withContext(main) {
                        MediaController.Builder(context, session.token).buildAsync()
                    }
                try {
                    val controller =
                        withContext(Dispatchers.IO) { future.get(10, TimeUnit.SECONDS) }
                    withContext(main) {
                        assertTrue(controller.shuffleModeEnabled)
                        assertEquals(4, controller.nextMediaItemIndex)
                        assertEquals(listOf("m1", "m4", "m2", "m0"), nearbyQueueIds(controller))
                        assertEquals(4221L, controller.currentPosition)
                        assertEquals(1, player.currentMediaItemIndex)
                        assertEquals(Player.REPEAT_MODE_ALL, player.repeatMode)
                        assertFalse(player.playWhenReady)
                    }
                } finally {
                    withContext(main) { MediaController.releaseFuture(future) }
                }
            } finally {
                withContext(main) { session.release() }
            }
        } finally {
            withContext(main) { player.release() }
        }
    }
}
