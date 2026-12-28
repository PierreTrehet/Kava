package com.kava.mobile

import kotlin.math.log10
import kotlin.math.min
import kotlin.math.pow

internal enum class PlaybackCategory(val label: String) {
    MUSIC("Musique"),
    SPOKEN("Parole"),
    COURSE("Cours"),
    VIDEO("Vidéo"),
}

internal val Media.playbackCategory: PlaybackCategory
    get() =
        PlaybackCategory.entries.firstOrNull { it.label == category }
            ?: when {
                kind == Kind.VIDEO -> PlaybackCategory.VIDEO
                seconds >= 600 && album.isBlank() -> PlaybackCategory.SPOKEN
                else -> PlaybackCategory.MUSIC
            }

/**
 * Media3 can settle the decoder clock after acknowledging a pause. A queue edit must not turn that
 * delayed sample into a different resume point. Never issue a seek for an edit.
 */
internal class PausedPosition {
    private var media: String? = null
    private var position = 0L

    fun sample(id: String?, observed: Long, paused: Boolean, seek: Boolean = false): Long {
        if (!paused || id == null) {
            media = null
            return observed
        }
        if (seek || media != id) {
            media = id
            position = observed
        }
        return position
    }
}

internal data class PlaybackProfile(
    val speed: Float = 1f,
    val back: Int = 10,
    val forward: Int = 10,
    val rewind: Boolean = false,
)

internal fun boundedSeek(position: Long, duration: Long, seconds: Int): Long =
    (position + 1000L * seconds).coerceIn(0, duration.takeIf { it > 0 } ?: Long.MAX_VALUE)

internal fun resumeAfterPause(position: Long, elapsed: Long, enabled: Boolean): Long =
    if (enabled && elapsed >= 300_000L) (position - 5000).coerceAtLeast(0) else position

internal data class Segment(val media: String, val start: Long, val end: Long) {
    init {
        require(media.isNotBlank() && start >= 0 && end > start)
    }

    fun jump(id: String?, position: Long): Long? =
        if (media == id && position >= end) start else null
}

/** A deadline is monotonic elapsed time. Media/at are bound to one track and its media clock. */
internal data class StopPlan(
    val deadline: Long = 0,
    val media: String? = null,
    val at: Long = 0,
    val chapter: Boolean = false,
) {
    fun due(now: Long, id: String?, position: Long) =
        if (deadline > 0) now >= deadline else id == media && at > 0 && position >= at

    fun remaining(now: Long, position: Long, speed: Float): Long? =
        when {
            deadline > 0 -> (deadline - now).coerceAtLeast(0)
            at > 0 -> ((at - position).coerceAtLeast(0) / speed.coerceAtLeast(.1f)).toLong()
            else -> null
        }

    fun postpone(now: Long, position: Long, speed: Float) =
        StopPlan(deadline = now + (remaining(now, position, speed) ?: 0) + 900_000)
}

internal fun shouldFade(a: Media, b: Media) =
    a.id != b.id &&
        a.kind == Kind.AUDIO &&
        b.kind == Kind.AUDIO &&
        a.playbackCategory == PlaybackCategory.MUSIC &&
        b.playbackCategory == PlaybackCategory.MUSIC &&
        (a.album.isBlank() || !a.album.equals(b.album, ignoreCase = true))

/** One ExoPlayer clock. Fade on either side of a junction, without two competing sessions. */
internal fun fadeVolume(
    position: Long,
    duration: Long,
    fade: Long,
    incoming: Boolean,
    outgoing: Boolean,
): Float {
    if (duration <= 0 || fade <= 0) return 1f
    val ramp = min(fade, duration / 3).coerceAtLeast(1)
    val toEdge = min(if (incoming) position else ramp, if (outgoing) duration - position else ramp)
    return (toEdge.toFloat() / ramp).coerceIn(0f, 1f)
}

internal enum class Balance(val label: String) {
    OFF("Désactivé"),
    TRACK("Par piste"),
    ALBUM("Par album"),
}

internal data class PlaybackLevel(
    val mean: Double? = null,
    val peak: Double? = null,
    val trackGain: Double? = null,
    val albumGain: Double? = null,
    val albumPeak: Double? = null,
    val albumMean: Double? = null,
) {
    val available
        get() = trackGain != null || mean != null || albumGain != null

    /**
     * ReplayGain takes precedence. Use a bounded RMS adjustment otherwise. Reserve 1 dB below full
     * scale and never amplify a file whose peak is unknown.
     */
    fun gain(album: Boolean): Double {
        val useAlbum = album && (albumGain != null || albumMean != null)
        val level = if (useAlbum) albumMean else mean
        val target =
            (if (useAlbum) albumGain else trackGain)
                ?: level?.takeIf { it > -85.0 }?.let { -19.0 - it }
                ?: return 0.0
        val maximum = (if (useAlbum) albumPeak ?: peak else peak)?.let { -1.0 - it } ?: 0.0
        return min(target, maximum).coerceIn(-24.0, 6.0)
    }
}

internal fun PlaybackLevel.withAlbum(entries: List<Pair<PlaybackLevel, Long>>): PlaybackLevel {
    val usable =
        entries.filter { (level, _) -> (level.mean ?: -100.0) > -85.0 && level.peak != null }
    if (albumGain != null || usable.isEmpty()) return this
    val total = usable.sumOf { it.second.coerceAtLeast(1L).toDouble() }
    val energy =
        usable.sumOf { (level, time) ->
            10.0.pow(requireNotNull(level.mean) / 10) * time.coerceAtLeast(1)
        }
    return copy(
        albumMean = 10 * log10(energy / total),
        albumPeak = usable.maxOf { requireNotNull(it.first.peak) },
    )
}
