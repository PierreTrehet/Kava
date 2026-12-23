package com.kava.mobile

import android.app.PendingIntent
import android.content.Intent
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import androidx.annotation.OptIn
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.Player
import androidx.media3.common.Timeline
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.session.MediaSession
import androidx.media3.session.MediaSessionService
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

const val SHOW_PLAYER = "com.kava.mobile.OPEN_PLAYER"

@OptIn(UnstableApi::class)
class PlaybackService : MediaSessionService(), Player.Listener {
    private val app
        get() = application as Kava

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private lateinit var session: MediaSession
    private lateinit var player: ExoPlayer
    private var playingStreams = emptySet<String>()
    private val network by lazy { getSystemService(ConnectivityManager::class.java) }
    private val monitor =
        object : ConnectivityManager.NetworkCallback() {
            override fun onCapabilitiesChanged(network: Network, caps: NetworkCapabilities) {
                scope.launch { app.streams.checkNetwork() }
            }

            override fun onLost(network: Network) {
                scope.launch { app.streams.checkNetwork() }
            }
        }

    override fun onCreate() {
        super.onCreate()
        player =
            ExoPlayer.Builder(this)
                .setMediaSourceFactory(StreamSources(app))
                .setAudioAttributes(AudioAttributes.DEFAULT, true)
                .setHandleAudioBecomingNoisy(true)
                .setWakeMode(C.WAKE_MODE_LOCAL)
                .setSeekBackIncrementMs(10_000)
                .setSeekForwardIncrementMs(10_000)
                .build()
        player.addListener(this)
        network.registerDefaultNetworkCallback(monitor)
        val open =
            Intent(this, MainActivity::class.java)
                .setAction(SHOW_PLAYER)
                .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
        session =
            MediaSession.Builder(this, player)
                .setSessionActivity(
                    PendingIntent.getActivity(
                        this,
                        12,
                        open,
                        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
                    )
                )
                .build()
        scope.launch {
            while (true) {
                delay(5000)
                if (player.isPlaying) saveCurrent()
            }
        }
    }

    override fun onGetSession(controllerInfo: MediaSession.ControllerInfo): MediaSession? =
        if (controllerInfo.packageName == packageName || controllerInfo.isTrusted) session else null

    override fun onMediaItemTransition(mediaItem: MediaItem?, reason: Int) {
        // The foreground session owns playback even when the Activity loses its video surface.
        // Media3 acquires the locks only while playing/buffering and releases them on pause.
        val streaming = mediaItem?.localConfiguration?.uri?.scheme == STREAM_SCHEME
        player.setWakeMode(if (streaming) C.WAKE_MODE_NETWORK else C.WAKE_MODE_LOCAL)
    }

    override fun onTimelineChanged(timeline: Timeline, reason: Int) {
        if (playingStreams.isEmpty() && app.streams.sessions.isEmpty()) return
        val next =
            (0 until player.mediaItemCount)
                .mapNotNull { index ->
                    val item = player.getMediaItemAt(index)
                    item.mediaId.takeIf { item.localConfiguration?.uri?.scheme == STREAM_SCHEME }
                }
                .toSet()
        (playingStreams - next).forEach(app.streams::detached)
        playingStreams = next
    }

    private fun save(id: String?, position: Long, ended: Boolean) {
        if (id.isNullOrEmpty()) return
        val time = System.currentTimeMillis()
        app.scope.launch {
            val media = app.catalog.get(id) ?: return@launch
            val resume =
                if (
                    !ended &&
                        (media.kind == Kind.VIDEO || media.seconds >= 600) &&
                        position >= 1500 &&
                        (media.seconds == 0L || position < media.seconds * 1000 - 1500)
                )
                    position
                else 0L
            app.catalog.remember(id, resume, time)
        }
    }

    private fun saveCurrent() =
        save(
            player.currentMediaItem?.mediaId,
            player.currentPosition,
            player.playbackState == Player.STATE_ENDED,
        )

    override fun onIsPlayingChanged(isPlaying: Boolean) {
        if (!isPlaying) saveCurrent()
    }

    override fun onPlaybackStateChanged(playbackState: Int) {
        if (playbackState == Player.STATE_ENDED) saveCurrent()
    }

    override fun onPositionDiscontinuity(
        oldPosition: Player.PositionInfo,
        newPosition: Player.PositionInfo,
        reason: Int,
    ) {
        if (oldPosition.mediaItem?.mediaId != newPosition.mediaItem?.mediaId) {
            save(
                oldPosition.mediaItem?.mediaId,
                oldPosition.positionMs,
                reason == Player.DISCONTINUITY_REASON_AUTO_TRANSITION,
            )
        } else if (!player.isPlaying) saveCurrent()
    }

    override fun onDestroy() {
        saveCurrent()
        scope.cancel()
        runCatching { network.unregisterNetworkCallback(monitor) }
        player.removeListener(this)
        session.release()
        player.release()
        playingStreams.forEach(app.streams::detached)
        super.onDestroy()
    }
}

fun Player.togglePlayback() {
    if (isPlaying || playWhenReady && playbackState == Player.STATE_BUFFERING) pause()
    else {
        if (playbackState == Player.STATE_ENDED) seekToDefaultPosition(0)
        if (playbackState == Player.STATE_IDLE) prepare()
        play()
    }
}
