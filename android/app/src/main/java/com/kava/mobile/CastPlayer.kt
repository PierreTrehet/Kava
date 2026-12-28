@file:androidx.annotation.OptIn(androidx.media3.common.util.UnstableApi::class)

package com.kava.mobile

import android.os.SystemClock
import androidx.media3.common.C
import androidx.media3.common.DeviceInfo
import androidx.media3.common.ForwardingSimpleBasePlayer
import androidx.media3.common.MediaItem
import androidx.media3.common.PlaybackParameters
import androidx.media3.common.Player
import androidx.media3.common.Timeline
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.ForwardingTimeline
import com.google.android.gms.cast.framework.CastSession
import com.google.common.util.concurrent.Futures
import com.google.common.util.concurrent.ListenableFuture
import kotlinx.coroutines.CoroutineScope

/** Keep the real Media3 timeline, order, shuffle and repeat. Only route playback commands. */
internal class CastPlayer(
    private val app: Kava,
    private val decoder: ExoPlayer,
    private val scope: CoroutineScope,
) : ForwardingSimpleBasePlayer(decoder) {
    var remote: CastRemote? = null
        private set

    private val device =
        DeviceInfo.Builder(DeviceInfo.PLAYBACK_TYPE_REMOTE).setMaxVolume(100).build()
    private val queue =
        object : Player.Listener {
            override fun onMediaItemTransition(mediaItem: MediaItem?, reason: Int) {
                val target = remote ?: return
                if (mediaItem == null) return target.interrupted("")
                val before = target.now ?: return
                if (before.phase == CastPhase.RETURNING) return target.interrupted("")
                target.begin(
                    mediaItem,
                    decoder.currentPosition,
                    before.playWhenReady || before.phase == CastPhase.ENDED,
                    decoder.playbackParameters.speed,
                )
            }

            override fun onTimelineChanged(timeline: Timeline, reason: Int) {
                val target = remote ?: return
                val before = target.item ?: return
                val after = decoder.currentMediaItem ?: return
                // A transfer can publish a local copy in place of a network source while casting.
                if (
                    before.mediaId == after.mediaId &&
                        before.localConfiguration?.uri != after.localConfiguration?.uri
                )
                    target.begin(after, currentPosition, playWhenReady, target.speed)
            }

            override fun onPlayWhenReadyChanged(playWhenReady: Boolean, reason: Int) {
                if (playWhenReady && remote != null) decoder.pause()
            }
        }

    init {
        decoder.addListener(queue)
        app.cast.attach(this)
    }

    fun startRemote(
        session: CastSession,
        network: CastNetwork,
        advance: Boolean,
        captions: CastCaptions?,
        direct: CastDirectSelection? = null,
    ) {
        val item = requireNotNull(decoder.currentMediaItem)
        val ended = decoder.playbackState == Player.STATE_ENDED
        val selected = CastRemote(app, this, scope, session, network, advance, captions, direct)
        remote = selected
        selected.begin(
            item,
            if (ended) 0 else decoder.currentPosition,
            decoder.playWhenReady && !ended,
            decoder.playbackParameters.speed,
        )
    }

    fun silenceDecoder() {
        decoder.pause()
        if (decoder.playbackState != Player.STATE_IDLE) decoder.stop()
    }

    fun changed() {
        invalidateState()
    }

    fun completed(source: CastRemote, advance: Boolean, single: Boolean) {
        if (source !== remote) return
        val item = decoder.currentMediaItem ?: return
        val controls = app.listening
        when (
            val finish =
                castFinish(
                    item.mediaId,
                    decoder.repeatMode == Player.REPEAT_MODE_ONE,
                    advance && !single,
                    controls.timer.value,
                    controls.loop.value,
                    SystemClock.elapsedRealtime(),
                )
        ) {
            CastFinish.Pause -> controls.timer.value = null
            CastFinish.End -> Unit
            is CastFinish.Replay ->
                if (!single) source.begin(item, finish.position, true, source.speed)
            CastFinish.Next -> {
                val next = decoder.nextMediaItemIndex
                if (next !in 0 until decoder.mediaItemCount) return
                if (next == decoder.currentMediaItemIndex) source.begin(item, 0, true, source.speed)
                else decoder.seekToDefaultPosition(next)
            }
        }
    }

    fun restore(source: CastRemote, resume: CastResume?) {
        if (source !== remote) return
        remote = null
        decoder.pause()
        if (resume != null && decoder.currentMediaItem?.mediaId == resume.id) {
            decoder.seekTo(resume.position)
            if (resume.play) {
                decoder.prepare()
                decoder.play()
            }
        }
        invalidateState()
    }

    fun detachCast() {
        app.cast.detach(this)
        decoder.removeListener(queue)
    }

    private class ReceiverTimeline(
        original: Timeline,
        private val current: Int,
        private val duration: Long,
    ) : ForwardingTimeline(original) {
        override fun getWindow(
            index: Int,
            window: Window,
            defaultPositionProjectionUs: Long,
        ): Window {
            val actual = super.getWindow(index, window, defaultPositionProjectionUs)
            if (index == current) {
                if (duration > 0) actual.durationUs = duration * 1000
                actual.isSeekable = true
                actual.isDynamic = false
            }
            return actual
        }
    }

    override fun getState(): State {
        val local = super.getState()
        val target = remote ?: return local
        val now = target.now ?: return local
        if (local.timeline.isEmpty || decoder.currentMediaItem?.mediaId != now.ticket.id)
            return local
        val playback =
            when (now.phase) {
                CastPhase.LOADING,
                CastPhase.BUFFERING,
                CastPhase.RETURNING -> Player.STATE_BUFFERING
                CastPhase.ENDED -> Player.STATE_ENDED
                else -> Player.STATE_READY
            }
        val play = now.playWhenReady && now.phase != CastPhase.RETURNING
        val position =
            if (play && playback == Player.STATE_READY)
                PositionSupplier.getExtrapolating(now.position, target.speed)
            else PositionSupplier.getConstant(now.position)
        val actions =
            local.availableCommands
                .buildUpon()
                .addAll(
                    Player.COMMAND_SEEK_IN_CURRENT_MEDIA_ITEM,
                    Player.COMMAND_SEEK_BACK,
                    Player.COMMAND_SEEK_FORWARD,
                    Player.COMMAND_SEEK_TO_PREVIOUS,
                    Player.COMMAND_GET_DEVICE_VOLUME,
                    Player.COMMAND_SET_DEVICE_VOLUME_WITH_FLAGS,
                    Player.COMMAND_ADJUST_DEVICE_VOLUME_WITH_FLAGS,
                )
                .build()
        val status = app.cast.status.value
        val timeline = ReceiverTimeline(local.timeline, decoder.currentMediaItemIndex, now.duration)
        return local
            .buildUpon()
            .setPlaylist(timeline, local.currentTracks, local.currentMetadata)
            .setAvailableCommands(actions)
            .setPlayerError(null)
            .setPlaybackSuppressionReason(Player.PLAYBACK_SUPPRESSION_REASON_NONE)
            .setPlayWhenReady(play, Player.PLAY_WHEN_READY_CHANGE_REASON_REMOTE)
            .setPlaybackState(playback)
            .setIsLoading(playback == Player.STATE_BUFFERING)
            .setPlaybackParameters(PlaybackParameters(target.speed))
            .setDeviceInfo(device)
            .setDeviceVolume(status.volume ?: 0)
            .setIsDeviceMuted(status.muted)
            .setContentPositionMs(position)
            .setContentBufferedPositionMs(position)
            .setTotalBufferedDurationMs(PositionSupplier.ZERO)
            .build()
    }

    private inline fun remoteAction(action: (CastRemote) -> Unit): ListenableFuture<*>? {
        val target = remote ?: return null
        action(target)
        return Futures.immediateVoidFuture()
    }

    override fun handleSetPlayWhenReady(playWhenReady: Boolean) =
        remoteAction { it.play(playWhenReady) } ?: super.handleSetPlayWhenReady(playWhenReady)

    override fun handlePrepare() = remoteAction {} ?: super.handlePrepare()

    override fun handleStop(): ListenableFuture<*> {
        remote?.interrupted("")
        return super.handleStop()
    }

    override fun handleSeek(
        mediaItemIndex: Int,
        positionMs: Long,
        seekCommand: Int,
    ): ListenableFuture<*> =
        remoteAction {
            if (mediaItemIndex !in 0 until decoder.mediaItemCount) return@remoteAction
            if (mediaItemIndex == decoder.currentMediaItemIndex)
                it.seek(if (positionMs == C.TIME_UNSET) 0 else positionMs.coerceAtLeast(0))
            else decoder.seekTo(mediaItemIndex, positionMs)
        } ?: super.handleSeek(mediaItemIndex, positionMs, seekCommand)

    override fun handleSetPlaybackParameters(
        playbackParameters: PlaybackParameters
    ): ListenableFuture<*> {
        remote?.rate(playbackParameters.speed)
        return super.handleSetPlaybackParameters(playbackParameters)
    }

    override fun handleSetDeviceVolume(volume: Int, flags: Int) =
        remoteAction { it.volume(volume) } ?: super.handleSetDeviceVolume(volume, flags)

    override fun handleIncreaseDeviceVolume(flags: Int) =
        remoteAction { it.volume(deviceVolume + 5) } ?: super.handleIncreaseDeviceVolume(flags)

    override fun handleDecreaseDeviceVolume(flags: Int) =
        remoteAction { it.volume(deviceVolume - 5) } ?: super.handleDecreaseDeviceVolume(flags)

    override fun handleSetDeviceMuted(muted: Boolean, flags: Int) =
        remoteAction { it.mute(muted) } ?: super.handleSetDeviceMuted(muted, flags)
}
