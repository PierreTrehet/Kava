@file:androidx.annotation.OptIn(androidx.media3.common.util.UnstableApi::class)

package com.kava.mobile

import androidx.media3.common.ForwardingSimpleBasePlayer
import androidx.media3.common.MediaMetadata
import androidx.media3.common.Player
import androidx.media3.common.Timeline
import androidx.media3.exoplayer.source.ForwardingTimeline

/** Preserve the underlying decoder and queue, with stable paused metadata for system controls. */
internal class PrivateSessionPlayer(
    private val source: Player,
    private val pausedPosition: PausedPosition = PausedPosition(),
    private val localOutput: () -> Boolean = { true },
) : ForwardingSimpleBasePlayer(source) {
    var discreet: Boolean = false
        set(value) {
            if (field != value) {
                field = value
                invalidateState()
            }
        }

    private fun masked(metadata: MediaMetadata) =
        MediaMetadata.Builder()
            .setTitle("Kava")
            .setDisplayTitle("Kava")
            .setArtist("Lecture en cours")
            .setMediaType(metadata.mediaType)
            .setExtras(metadata.extras)
            .build()

    private inner class MaskedTimeline(original: Timeline) : ForwardingTimeline(original) {
        override fun getWindow(
            index: Int,
            window: Window,
            defaultPositionProjectionUs: Long,
        ): Window {
            val result = super.getWindow(index, window, defaultPositionProjectionUs)
            val item = result.mediaItem
            result.mediaItem = item.buildUpon().setMediaMetadata(masked(item.mediaMetadata)).build()
            return result
        }
    }

    override fun getState(): State {
        val original = super.getState()
        val paused =
            !original.playWhenReady &&
                original.playbackState == Player.STATE_READY &&
                !original.timeline.isEmpty &&
                localOutput()
        val seek =
            original.hasPositionDiscontinuity &&
                original.positionDiscontinuityReason in
                    setOf(
                        Player.DISCONTINUITY_REASON_SEEK,
                        Player.DISCONTINUITY_REASON_SEEK_ADJUSTMENT,
                    )
        val fixed =
            pausedPosition.sample(
                source.currentMediaItem?.mediaId,
                original.contentPositionMsSupplier.get(),
                paused,
                seek,
            )
        val state =
            if (!paused) original else original.buildUpon().setContentPositionMs(fixed).build()
        if (!discreet || state.timeline.isEmpty) return state
        return state
            .buildUpon()
            .setPlaylist(
                MaskedTimeline(state.timeline),
                state.currentTracks,
                masked(state.currentMetadata),
            )
            .setPlaylistMetadata(MediaMetadata.EMPTY)
            .build()
    }
}
