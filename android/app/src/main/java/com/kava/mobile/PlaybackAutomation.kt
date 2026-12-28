@file:androidx.annotation.OptIn(androidx.media3.common.util.UnstableApi::class)

package com.kava.mobile

import android.media.audiofx.LoudnessEnhancer
import android.os.SystemClock
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.Player
import androidx.media3.common.Timeline
import androidx.media3.common.Tracks
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.extractor.metadata.id3.ChapterFrame
import androidx.media3.extractor.metadata.id3.TextInformationFrame
import androidx.media3.extractor.metadata.vorbis.VorbisComment
import java.util.Locale
import kotlin.math.abs
import kotlin.math.pow
import kotlin.math.roundToInt
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*
import org.json.JSONObject

/** No decoder, second queue or UI timer. All decisions run on the existing ExoPlayer thread. */
internal class PlaybackAutomation(
    private val app: Kava,
    private val player: Player,
    private val decoder: ExoPlayer,
    private val scope: CoroutineScope,
) : Player.Listener {
    private val controls = app.listening
    private val active = MutableStateFlow<MediaItem?>(null)
    private var pausedAt = 0L
    private var fadeFromPrevious = false
    private var fadeToNext = false
    private var baseVolume = 1f
    private var gain = 0.0
    private var enhancer: LoudnessEnhancer? = null
    private var pulse: Job? = null
    private var released = false
    private val localAudio =
        object : Player.Listener {
            override fun onAudioSessionIdChanged(audioSessionId: Int) {
                if (gain > 0.0) setGain(gain)
            }
        }

    init {
        player.addListener(this)
        decoder.addListener(localAudio)
        scope.launch { controls.profiles.collect { applyProfile() } }
        scope.launch {
            combine(controls.timer, controls.loop, controls.fade, app.cast.active) { _, _, _, _ ->
                    Unit
                }
                .collect { reschedule() }
        }
        scope.launch {
            combine(active, controls.balance) { item, mode -> item to mode }
                .collectLatest { (item, mode) ->
                    setGain(0.0)
                    if (mode == Balance.OFF || item == null) return@collectLatest
                    val dao = app.database.playback()
                    val id = item.mediaId
                    dao.observeMetadata(id).collect { data ->
                        val row = app.catalog.get(id)
                        if (
                            data == null ||
                                row == null ||
                                !row.availableLocally ||
                                data.bytes != row.size
                        ) {
                            setGain(0.0)
                            controls.gainStatus.value = "Aucun niveau enregistré pour cette piste."
                        } else {
                            val album = mode == Balance.ALBUM && row.album.isNotBlank()
                            val level =
                                if (album)
                                    data
                                        .level()
                                        .withAlbum(
                                            dao.album(row.album).map {
                                                it.profile.level() to it.seconds
                                            }
                                        )
                                else data.level()
                            setGain(level.gain(album))
                            if (!level.available && level.albumMean == null)
                                controls.gainStatus.value =
                                    "Aucun niveau enregistré pour cette piste."
                        }
                    }
                }
        }
    }

    private fun profile() =
        controls.profiles.value[active.value?.listeningCategory] ?: PlaybackProfile()

    private fun applyProfile() {
        if (active.value != null && !released && player.playbackParameters.speed != profile().speed)
            player.setPlaybackSpeed(profile().speed)
    }

    private fun setGain(db: Double) {
        gain = db
        disableEnhancer()
        baseVolume = if (db < 0) 10.0.pow(db / 20.0).toFloat().coerceIn(0f, 1f) else 1f
        controls.gainStatus.value = String.format(Locale.FRENCH, "Correction · %+.1f dB", db)
        if (db > 0 && decoder.audioSessionId > 0) {
            try {
                val effect = LoudnessEnhancer(decoder.audioSessionId)
                enhancer = effect
                effect.setTargetGain((db * 100).roundToInt())
                effect.enabled = true
                check(effect.enabled)
            } catch (_: Exception) {
                disableEnhancer()
                controls.gainStatus.value =
                    "Amplification indisponible sur cette sortie. Les pistes fortes restent atténuées."
            }
        }
        adjustVolume()
    }

    private fun disableEnhancer() {
        val effect = enhancer ?: return
        enhancer = null
        runCatching { effect.enabled = false }
        runCatching { effect.release() }
    }

    private fun adjustVolume() {
        if (released || app.cast.active.value) return
        val fade = if (controls.loop.value != null) 0L else controls.fade.value * 1000L
        val volume =
            baseVolume *
                fadeVolume(
                    player.currentPosition,
                    player.duration,
                    fade,
                    fadeFromPrevious,
                    fadeToNext,
                )
        if (
            abs(decoder.volume - volume) > .002f || volume == baseVolume && decoder.volume != volume
        )
            decoder.volume = volume
    }

    private fun music(item: MediaItem) =
        Media(
            id = item.mediaId,
            title = "",
            url = "",
            kind =
                if (item.mediaMetadata.mediaType == MediaMetadata.MEDIA_TYPE_VIDEO) Kind.VIDEO
                else Kind.AUDIO,
            album = item.mediaMetadata.albumTitle?.toString().orEmpty(),
            category = item.listeningCategory.label,
        )

    private fun checkNext() {
        val current = player.currentMediaItem
        val next = player.nextMediaItemIndex
        fadeToNext =
            current != null &&
                next in 0 until player.mediaItemCount &&
                player.repeatMode != Player.REPEAT_MODE_ONE &&
                shouldFade(music(current), music(player.getMediaItemAt(next)))
    }

    private fun reschedule() {
        if (released) return
        pulse?.cancel()
        val stop = controls.timer.value
        val loop = controls.loop.value
        decoder.pauseAtEndOfMediaItems = stop?.media != null || loop != null
        checkNext()
        adjustVolume()
        val fading =
            !app.cast.active.value && controls.fade.value > 0 && (fadeFromPrevious || fadeToNext)
        if (stop == null && loop == null && !fading) return
        pulse =
            scope.launch {
                while (isActive && !released) {
                    val id = player.currentMediaItem?.mediaId
                    val time = player.currentPosition.coerceAtLeast(0)
                    val elapsed = SystemClock.elapsedRealtime()
                    if (stop?.due(elapsed, id, time) == true) {
                        controls.timer.value = null
                        player.pause()
                        return@launch
                    }
                    if (player.isPlaying) {
                        loop?.jump(id, time)?.let { player.seekTo(it) }
                        if (fading) adjustVolume()
                    } else if (stop == null || stop.deadline == 0L) return@launch
                    val nearFade =
                        fading &&
                            (time < controls.fade.value * 1000L + 500 ||
                                player.duration in 1..(time + controls.fade.value * 1000L + 500))
                    delay(
                        when {
                            loop != null && time + 500 >= loop.end -> 35L
                            nearFade -> 50L
                            loop != null || stop?.chapter == true -> 150L
                            stop?.deadline != null && stop.deadline > 0L ->
                                (stop.deadline - elapsed).coerceIn(20L, 750L)
                            else -> 400L
                        }
                    )
                }
            }
    }

    override fun onMediaItemTransition(mediaItem: MediaItem?, reason: Int) {
        val previous = active.value
        active.value = mediaItem
        controls.changeTrack(mediaItem?.mediaId)
        pausedAt = 0
        fadeFromPrevious =
            reason == Player.MEDIA_ITEM_TRANSITION_REASON_AUTO &&
                previous != null &&
                mediaItem != null &&
                shouldFade(music(previous), music(mediaItem))
        if (mediaItem != null) {
            val key = mediaItem.mediaMetadata.extras?.getString(SERIES_KEY) ?: "default"
            val language = controls.languages(key)
            player.trackSelectionParameters =
                player.trackSelectionParameters
                    .buildUpon()
                    .clearOverridesOfType(C.TRACK_TYPE_AUDIO)
                    .clearOverridesOfType(C.TRACK_TYPE_TEXT)
                    .setPreferredAudioLanguage(language.audio)
                    .setPreferredTextLanguage(language.text)
                    .setTrackTypeDisabled(C.TRACK_TYPE_TEXT, language.off)
                    .build()
            applyProfile()
        }
        reschedule()
    }

    override fun onIsPlayingChanged(isPlaying: Boolean) = reschedule()

    override fun onShuffleModeEnabledChanged(shuffleModeEnabled: Boolean) = reschedule()

    override fun onRepeatModeChanged(repeatMode: Int) = reschedule()

    override fun onTimelineChanged(timeline: Timeline, reason: Int) = reschedule()

    override fun onPlayWhenReadyChanged(playWhenReady: Boolean, reason: Int) {
        if (reason == Player.PLAY_WHEN_READY_CHANGE_REASON_END_OF_MEDIA_ITEM && !playWhenReady) {
            if (controls.timer.value?.media != null) controls.timer.value = null
            else
                controls.loop.value
                    ?.takeIf { it.media == active.value?.mediaId }
                    ?.let {
                        player.seekTo(it.start)
                        player.play()
                    }
            return
        }
        if (!playWhenReady) pausedAt = SystemClock.elapsedRealtime()
        else if (pausedAt > 0) {
            val elapsed = SystemClock.elapsedRealtime() - pausedAt
            pausedAt = 0L
            val original = player.currentPosition
            val resume =
                resumeAfterPause(original, elapsed, profile().rewind && controls.loop.value == null)
            if (resume != original && player.isCurrentMediaItemSeekable) player.seekTo(resume)
        }
    }

    override fun onPositionDiscontinuity(
        oldPosition: Player.PositionInfo,
        newPosition: Player.PositionInfo,
        reason: Int,
    ) {
        if (reason == Player.DISCONTINUITY_REASON_SEEK) {
            pausedAt = 0L
            fadeFromPrevious = false
            adjustVolume()
        }
    }

    override fun onTracksChanged(tracks: Tracks) {
        val item = player.currentMediaItem ?: return
        if (item.localConfiguration?.uri?.scheme != "content") return
        val tags = JSONObject()
        val chapters = mutableListOf<Chapter>()
        for (group in tracks.groups) for (i in 0 until group.length) {
            if (!group.isTrackSelected(i)) continue
            val metadata = group.getTrackFormat(i).metadata ?: continue
            for (j in 0 until metadata.length()) {
                val entry = metadata[j]
                when (entry) {
                    is VorbisComment ->
                        if (entry.key.startsWith("replaygain_", ignoreCase = true))
                            tags.put(entry.key, entry.value)
                    is TextInformationFrame ->
                        if (entry.description?.startsWith("replaygain_", true) == true)
                            tags.put(entry.description.orEmpty(), entry.values.firstOrNull())
                    is ChapterFrame ->
                        if (entry.startTimeMs >= 0 && entry.endTimeMs > entry.startTimeMs) {
                            val name =
                                (0 until entry.subFrameCount)
                                    .asSequence()
                                    .map { entry.getSubFrame(it) }
                                    .filterIsInstance<TextInformationFrame>()
                                    .firstOrNull { it.id == "TIT2" }
                                    ?.values
                                    ?.firstOrNull()
                                    ?.playlistName(160)
                                    .orEmpty()
                                    .ifBlank { "Chapitre " + (chapters.size + 1) }
                            chapters.add(
                                Chapter(name, entry.startTimeMs.toLong(), entry.endTimeMs.toLong())
                            )
                        }
                }
            }
        }
        if (chapters.isEmpty() && tags.length() == 0) return
        scope.launch {
            val row = app.catalog.get(item.mediaId) ?: return@launch
            if (!row.availableLocally || row.uri != item.localConfiguration?.uri?.toString())
                return@launch
            val dao = app.database.playback()
            val before =
                dao.metadata(row.id)?.takeIf { it.bytes == row.size }
                    ?: RecordingMetadata(row.id, row.size)
            val level =
                parsePlaybackMetadata(
                        JSONObject().put("format", JSONObject().put("tags", tags)).toString()
                    )
                    .level
            val sections = chapters.ifEmpty { before.sections() }.distinct().sortedBy { it.start }
            val adjusted = before.enrich(sections, level)
            if (adjusted != before) dao.store(adjusted)
        }
    }

    fun release() {
        released = true
        controls.changeTrack(null)
        player.removeListener(this)
        decoder.removeListener(localAudio)
        disableEnhancer()
        pulse?.cancel()
    }
}
