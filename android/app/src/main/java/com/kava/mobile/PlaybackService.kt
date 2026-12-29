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
import androidx.media3.session.MediaLibraryService
import androidx.media3.session.MediaLibraryService.MediaLibrarySession
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.distinctUntilChangedBy
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

const val SHOW_PLAYER = "com.kava.mobile.OPEN_PLAYER"

@OptIn(UnstableApi::class)
class PlaybackService : MediaLibraryService(), Player.Listener {
    private val app
        get() = application as Kava

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private lateinit var session: MediaLibrarySession
    private val carLibrary by lazy { CarSession(app, scope) }
    private lateinit var decoder: ExoPlayer
    private lateinit var player: CastPlayer
    private lateinit var automation: PlaybackAutomation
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
        decoder =
            ExoPlayer.Builder(this)
                .setMediaSourceFactory(StreamSources(app))
                .setAudioAttributes(AudioAttributes.DEFAULT, true)
                .setHandleAudioBecomingNoisy(true)
                .setWakeMode(C.WAKE_MODE_LOCAL)
                .setSeekBackIncrementMs(10_000)
                .setSeekForwardIncrementMs(10_000)
                .build()
        player = CastPlayer(app, decoder, scope)
        player.addListener(this)
        automation = PlaybackAutomation(app, player, decoder, scope)
        val sessionPlayer = PrivateSessionPlayer(player, app.memory.pausedPosition) { !app.cast.active.value }
        scope.launch {
            app.discreet.collect { active ->
                if (active) app.memory.protect(player)
                sessionPlayer.discreet = active
            }
        }
        network.registerDefaultNetworkCallback(monitor)
        val open =
            Intent(this, MainActivity::class.java)
                .setAction(SHOW_PLAYER)
                .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
        session =
            MediaLibrarySession.Builder(this, sessionPlayer, carLibrary)
                .setSessionActivity(
                    PendingIntent.getActivity(
                        this,
                        12,
                        open,
                        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
                    )
                )
                .build()
        carLibrary.observe(session)
        scope.launch {
            // A paired PC can disconnect or withdraw just one track. Discard the unavailable
            // ranges, including buffered tracks, without rebuilding or restarting local playback.
            app.nearby.ui.distinctUntilChangedBy { if (it.hasLiveCatalog) it.catalog else null }
                .collect { screen -> removeExpiredStreams(screen) }
        }
        scope.launch {
            while (true) {
                delay(5000)
                if (player.isPlaying) {
                    saveCurrent()
                    app.nearby.checkPlayback(player)
                }
            }
        }
    }

    private fun removeExpiredStreams(screen: NearbyUi) {
        var end = player.mediaItemCount
        val current = player.currentMediaItem
        if (current?.localConfiguration?.uri?.scheme == NEARBY_SCHEME && !screen.canPlayPc(current.mediaId)) {
            player.pause()
            saveCurrent()
            app.nearby.ui.update {
                if (it.notice.isNotEmpty() || it.error.isNotEmpty()) it
                else it.copy(notice = "Lecture interrompue. Ce titre n’est plus accessible depuis le PC.")
            }
        }
        for (i in end - 1 downTo 0) {
            val item = player.getMediaItemAt(i)
            if (item.localConfiguration?.uri?.scheme == NEARBY_SCHEME && !screen.canPlayPc(item.mediaId))
                continue
            if (i + 1 < end) player.removeMediaItems(i + 1, end)
            end = i
        }
        if (end > 0) player.removeMediaItems(0, end)
        app.nearby.media.update { tracks -> tracks.filter { screen.canPlayPc(it.id) } }
    }

    override fun onGetSession(controllerInfo: MediaSession.ControllerInfo): MediaLibrarySession? {
        // Media3 binds a platform MediaBrowser with a synthetic, unidentified controller.
        // Only select the binder here. CarSession.onConnect checks the actual caller, and
        // the catalog additionally requires a trusted car host or our own process.
        val legacyBinding =
            controllerInfo.uid == -1 &&
                controllerInfo.packageName == MediaSession.ControllerInfo.LEGACY_CONTROLLER_PACKAGE_NAME &&
                controllerInfo.controllerVersion == MediaSession.ControllerInfo.LEGACY_CONTROLLER_VERSION
        return if (legacyBinding || carLibrary.accepts(controllerInfo)) session else null
    }

    override fun onMediaItemTransition(mediaItem: MediaItem?, reason: Int) {
        // The foreground session owns playback even when the Activity loses its video surface.
        // Media3 acquires the locks only while playing/buffering and releases them on pause.
        val streaming = mediaItem?.localConfiguration?.uri?.scheme in setOf(STREAM_SCHEME, NEARBY_SCHEME)
        if (player.isPlaying && mediaItem?.localConfiguration?.uri?.scheme == NEARBY_SCHEME)
            app.nearby.checkPlayback(player)
        if (player.isPlaying && mediaItem != null) app.memory.heard(player, mediaItem.mediaId)
        decoder.setWakeMode(if (streaming) C.WAKE_MODE_NETWORK else C.WAKE_MODE_LOCAL)
    }

    override fun onTimelineChanged(timeline: Timeline, reason: Int) {
        app.memory.save(player, timelineChanged = true, edited = reason == Player.TIMELINE_CHANGE_REASON_PLAYLIST_CHANGED)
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
        if (id.isNullOrEmpty() || !app.memory.visible(id) || app.nearby.remember(id, position, ended)) return
        val saveArchive = ended || !player.isPlaying
        val time = System.currentTimeMillis()
        app.scope.launch {
            val media = app.catalog.get(id) ?: return@launch
            if (!app.memory.visible(id)) return@launch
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
            if (ended) app.catalog.finished(id, true)
            if (saveArchive) app.backups.changed()
        }
    }

    private fun saveCurrent() {
        app.memory.save(player)
        save(
            player.currentMediaItem?.mediaId,
            app.memory.position(player),
            player.playbackState == Player.STATE_ENDED,
        )

    }

    override fun onRepeatModeChanged(repeatMode: Int) = app.memory.save(player)
    override fun onShuffleModeEnabledChanged(shuffleModeEnabled: Boolean) = app.memory.save(player)

    override fun onIsPlayingChanged(isPlaying: Boolean) {
        if (!isPlaying) saveCurrent()
        else player.currentMediaItem?.mediaId?.let { id ->
            // Revalidate a buffered PC stream immediately on resume.
            if (id.startsWith("pc-")) app.nearby.checkPlayback(player)
            app.memory.heard(player, id)
        }
    }

    override fun onPlaybackStateChanged(playbackState: Int) {
        if (playbackState == Player.STATE_ENDED) saveCurrent()
    }

    override fun onPositionDiscontinuity(
        oldPosition: Player.PositionInfo,
        newPosition: Player.PositionInfo,
        reason: Int,
    ) {
        val previous = app.memory.pausedPosition.sample(oldPosition.mediaItem?.mediaId, oldPosition.positionMs,
            !app.cast.active.value && !player.playWhenReady && player.playbackState == Player.STATE_READY)
        if (reason == Player.DISCONTINUITY_REASON_SEEK || reason == Player.DISCONTINUITY_REASON_SEEK_ADJUSTMENT)
            app.memory.position(player, seek = true)
        app.memory.save(player)
        if (oldPosition.mediaItem?.mediaId != newPosition.mediaItem?.mediaId) {
            save(
                oldPosition.mediaItem?.mediaId,
                previous,
                reason == Player.DISCONTINUITY_REASON_AUTO_TRANSITION,
            )
        } else if (!player.isPlaying) saveCurrent()
    }

    override fun onDestroy() {
        saveCurrent()
        player.detachCast()
        scope.cancel()
        automation.release()
        runCatching { network.unregisterNetworkCallback(monitor) }
        player.removeListener(this)
        session.release()
        decoder.release()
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
