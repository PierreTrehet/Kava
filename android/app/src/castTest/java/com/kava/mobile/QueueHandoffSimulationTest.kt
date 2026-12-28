@file:androidx.annotation.OptIn(androidx.media3.common.util.UnstableApi::class)

package com.kava.mobile

import android.app.Application
import android.os.Looper
import androidx.media3.common.MediaItem
import androidx.media3.common.Player
import androidx.media3.common.Timeline
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.ShuffleOrder
import androidx.media3.session.MediaController
import androidx.media3.session.MediaSession
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows
import org.robolectric.annotation.Config

/** No files are opened. Compare Media3's real shuffle with the same controller used by Kava. */
@RunWith(RobolectricTestRunner::class)
@Config(application = Application::class, sdk = [35], manifest = Config.NONE)
class QueueHandoffSimulationTest {
    private val context: Application = RuntimeEnvironment.getApplication()
    private val player = ExoPlayer.Builder(context).build()
    private val media =
        List(5) {
            MediaItem.Builder().setMediaId("m$it").setUri("file:///synthetic-$it.mp4").build()
        }
    private val order = intArrayOf(3, 1, 4, 2, 0)

    @Before
    fun queue() {
        player.setMediaItems(media, 1, 4221L)
        player.setShuffleOrder(ShuffleOrder.DefaultShuffleOrder(order, 8L))
    }

    @After fun release() = player.release()

    @Test
    fun emptyAndDisconnectedQueuesAreNotSent() {
        assertTrue(nearbyQueueIds(null).isEmpty())
        player.clearMediaItems()
        assertTrue(nearbyQueueIds(player).isEmpty())
    }

    @Test
    fun normalOrderStartsAtTheCurrentTrackAndNeverWraps() {
        for (repeat in
            listOf(Player.REPEAT_MODE_ALL, Player.REPEAT_MODE_ONE, Player.REPEAT_MODE_OFF)) {
            player.repeatMode = repeat
            assertEquals(listOf("m1", "m2", "m3", "m4"), nearbyQueueIds(player))
            assertEquals(repeat, player.repeatMode)
            assertEquals(4221L, player.currentPosition)
        }
    }

    @Test
    fun currentTrackAndFutureShuffleAreKeptWithoutReplayingEarlierTracks() {
        player.shuffleModeEnabled = true
        for (repeat in
            listOf(Player.REPEAT_MODE_ALL, Player.REPEAT_MODE_ONE, Player.REPEAT_MODE_OFF)) {
            player.repeatMode = repeat
            assertEquals(listOf("m1", "m4", "m2", "m0"), nearbyQueueIds(player))
            assertTrue(player.shuffleModeEnabled)
            assertEquals(repeat, player.repeatMode)
        }
        player.seekTo(4, 7700L)
        assertEquals(listOf("m4", "m2", "m0"), nearbyQueueIds(player))
        player.seekTo(0, 50L)
        assertEquals(listOf("m0"), nearbyQueueIds(player))
    }

    @Test
    fun sessionAndMediaControllerKeepTheSameFutureEvenWhenTheTimelineIsSerialized() {
        player.shuffleModeEnabled = true
        player.repeatMode = Player.REPEAT_MODE_ALL
        val sessionPlayer = PrivateSessionPlayer(player).apply { discreet = true }
        val session = MediaSession.Builder(context, sessionPlayer).setId("handoff").build()
        val future = MediaController.Builder(context, session.token).buildAsync()
        try {
            for (i in 1..500) {
                Shadows.shadowOf(Looper.getMainLooper()).idle()
                if (future.isDone) break
                Thread.sleep(5)
            }
            assertTrue("MediaController connected", future.isDone)
            val controller = future.get()
            val index = controller.currentMediaItemIndex
            assertEquals(1, index)
            assertTrue(controller.shuffleModeEnabled)
            assertEquals(Player.REPEAT_MODE_ALL, controller.repeatMode)
            assertEquals(4, controller.nextMediaItemIndex)
            val timeline = Timeline.fromBundle(controller.currentTimeline.toBundle())
            assertEquals(4, timeline.getNextWindowIndex(index, Player.REPEAT_MODE_OFF, true))
            assertEquals(listOf("m1", "m4", "m2", "m0"), nearbyQueueIds(controller))
            assertEquals(4221L, controller.currentPosition)
        } finally {
            MediaController.releaseFuture(future)
            session.release()
        }
    }
}
