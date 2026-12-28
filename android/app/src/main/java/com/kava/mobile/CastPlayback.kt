package com.kava.mobile

import java.net.InetAddress
import java.net.URI

/** IpPrefix(InetAddress, Int) is available only from API 33. */
internal fun sameCastNetwork(phone: InetAddress, receiver: InetAddress, prefix: Int): Boolean {
    val local = phone.address
    val peer = receiver.address
    if (phone == receiver || local.size != peer.size || prefix !in 1..local.size * 8) return false
    for (bit in 0 until prefix) {
        val mask = 0x80 ushr (bit % 8)
        if ((local[bit / 8].toInt() xor peer[bit / 8].toInt()) and mask != 0) return false
    }
    return true
}

internal enum class CastPhase {
    LOADING,
    BUFFERING,
    PLAYING,
    PAUSED,
    ENDED,
    RETURNING,
}

internal sealed interface CastFinish {
    data object Pause : CastFinish

    data object End : CastFinish

    data object Next : CastFinish

    data class Replay(val position: Long) : CastFinish
}

internal fun castFinish(
    id: String,
    repeatOne: Boolean,
    advance: Boolean,
    timer: StopPlan?,
    loop: Segment?,
    elapsed: Long,
): CastFinish =
    when {
        timer?.media == id || timer?.due(elapsed, id, Long.MAX_VALUE) == true -> CastFinish.Pause
        loop?.media == id -> CastFinish.Replay(loop.start)
        repeatOne -> CastFinish.Replay(0)
        advance -> CastFinish.Next
        else -> CastFinish.End
    }

internal data class CastTicket(val id: String, val revision: Long)

internal data class CastResume(val id: String, val position: Long, val play: Boolean)

internal data class CastPlayback(
    val ticket: CastTicket,
    val phase: CastPhase,
    val position: Long,
    val playWhenReady: Boolean,
    val duration: Long = 0,
) {
    fun clamp(time: Long) = time.coerceIn(0L, duration.takeIf { it > 0 } ?: Long.MAX_VALUE)
}

/**
 * The local decoder retains the queue but goes silent before the first Cast LOAD. A delayed
 * response for the previous item, even the same item on repeat, is ignored. Only a successful STOP
 * issued by "Lire sur ce téléphone" may start local audio.
 */
internal class CastHandoff(private val silence: () -> Unit) {
    private var revision = 0L
    var current: CastPlayback? = null
        private set

    fun begin(id: String, position: Long, play: Boolean): CastTicket {
        silence()
        val ticket = CastTicket(id, ++revision)
        current = CastPlayback(ticket, CastPhase.LOADING, position.coerceAtLeast(0), play)
        return ticket
    }

    fun owns(ticket: CastTicket) =
        current?.ticket == ticket && current?.phase != CastPhase.RETURNING

    fun status(ticket: CastTicket, phase: CastPhase, position: Long, duration: Long): Boolean {
        val before = current ?: return false
        if (!owns(ticket) || before.phase == CastPhase.ENDED) return false
        val play =
            when (phase) {
                CastPhase.PLAYING -> true
                CastPhase.PAUSED,
                CastPhase.ENDED -> false
                else -> before.playWhenReady
            }
        val after =
            before.copy(
                phase = phase,
                playWhenReady = play,
                duration = duration.takeIf { it > 0 } ?: before.duration,
            )
        current = after.copy(position = after.clamp(position.takeIf { it >= 0 } ?: before.position))
        return true
    }

    fun play(value: Boolean) {
        val before = current ?: return
        if (before.phase != CastPhase.RETURNING) current = before.copy(playWhenReady = value)
    }

    fun seek(position: Long) {
        val before = current ?: return
        if (before.phase != CastPhase.RETURNING)
            current = before.copy(position = before.clamp(position))
    }

    fun returnToPhone(): Boolean {
        val before = current ?: return false
        if (before.phase == CastPhase.RETURNING) return false
        current = before.copy(phase = CastPhase.RETURNING)
        return true
    }

    fun release(confirmed: Boolean): CastResume? {
        val before = current ?: return null
        current = null
        return CastResume(
            before.ticket.id,
            before.position,
            confirmed && before.phase == CastPhase.RETURNING && before.playWhenReady,
        )
    }
}

internal fun castMime(extension: String, video: Boolean): String? =
    when (extension.lowercase()) {
        "m3u8" -> "application/x-mpegURL"
        "mpd" -> "application/dash+xml"
        "mp4" -> if (video) "video/mp4" else "audio/mp4"
        "webm" -> if (video) "video/webm" else "audio/webm"
        "m4v" -> if (video) "video/mp4" else null
        else ->
            if (video) null
            else
                when (extension.lowercase()) {
                    "mp3" -> "audio/mpeg"
                    "m4a" -> "audio/mp4"
                    "flac" -> "audio/flac"
                    "wav" -> "audio/wav"
                    "ogg",
                    "opus" -> "audio/ogg"
                    "weba" -> "audio/webm"
                    "aac" -> "audio/aac"
                    else -> null
                }
    }

/** Never give the receiver an extractor URL, a credential, a private endpoint or a web page. */
internal fun castPublicUrl(value: String): String? {
    val stable = Links.stable(value) ?: return null
    val uri = URI(stable)
    if (uri.rawFragment != null) return null
    val extension = uri.path.substringAfterLast('/').substringAfterLast('.', "")
    return stable.takeIf { castMime(extension, true) != null || castMime(extension, false) != null }
}

/** Rebuild plain WebVTT from parsed captions. Never serve the user's original file. */
internal fun castVtt(entries: List<Caption>, offset: Long): String = buildString {
    fun stamp(ms: Long) =
        (ms / 3_600_000).toString().padStart(2, '0') +
            ":" +
            (ms / 60_000 % 60).toString().padStart(2, '0') +
            ":" +
            (ms / 1_000 % 60).toString().padStart(2, '0') +
            "." +
            (ms % 1000).toString().padStart(3, '0')
    append("WEBVTT\n\n")
    for (cue in entries) {
        val start = (cue.start + offset).coerceAtLeast(0)
        val end = cue.end + offset
        if (end <= start) continue
        val text =
            cue.text
                .filter { !it.isISOControl() || it == '\n' }
                .replace("&", "&amp;")
                .replace("<", "&lt;")
                .replace(">", "&gt;")
        append(stamp(start)).append(" --> ").append(stamp(end)).append('\n')
        append(text).append("\n\n")
    }
}
