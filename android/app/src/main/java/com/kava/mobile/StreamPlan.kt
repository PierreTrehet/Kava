package com.kava.mobile

import java.net.URI
import org.json.JSONObject

/** Short-lived CDN details stay in memory, never in Room, logs or the media session. */
enum class StreamType(val label: String) {
    DIRECT("Fichier direct"),
    HLS("HLS à la demande"),
    DASH("DASH à la demande"),
}

class StreamEndpoint(val url: String, val headers: Map<String, String>, val type: StreamType = StreamType.DIRECT)

internal fun JSONObject.streamEndpoint(): StreamEndpoint? {
    if (optBoolean("has_drm") || optBoolean("is_live")) return null
    val raw = Links.normalize(optString("url")) ?: return null
    val protocol = optString("protocol", URI(raw).scheme)
    val path = URI(raw).path.lowercase()
    val type = when {
        protocol in setOf("m3u8_native", "m3u8") || path.endsWith(".m3u8") -> StreamType.HLS
        protocol in setOf("dash", "http_dash_segments") || path.endsWith(".mpd") -> StreamType.DASH
        protocol in setOf("http", "https") && (!has("fragments") || isNull("fragments")) -> StreamType.DIRECT
        else -> return null
    }
    // Do not infer that an incomplete preview has a playable adaptive audio representation.
    if (type != StreamType.DIRECT && isNull("vcodec") && isNull("acodec")) return null
    val url = if (type == StreamType.DASH)
        Links.normalize(optString("manifest_url")) ?: raw.takeIf { path.endsWith(".mpd") } ?: return null
    else raw
    val uri = URI(url)
    if (uri.scheme != "https" && uri.host != "127.0.0.1") return null
    val headers = optJSONObject("http_headers")
    val allow = setOf("user-agent", "referer", "origin", "accept", "accept-language")
    val safe = buildMap {
        headers?.keys()?.forEach { key ->
            val value = headers.optString(key)
            if (key.lowercase() in allow && value.isNotEmpty() && value.all { it.code in 32..126 })
                put(key, value)
        }
    }
    return StreamEndpoint(url, safe, type)
}

data class StreamPlan(val primary: Track, val sound: Track? = null) {
    val tracks = listOfNotNull(primary, sound)
    val adaptive = tracks.any { it.stream?.type != StreamType.DIRECT }
    val extension =
        when {
            sound == null -> primary.ext
            primary.ext == "mp4" && sound.ext in setOf("mp4", "m4a") -> "mp4"
            primary.ext == "webm" && sound.ext == "webm" -> "webm"
            else -> "mkv"
        }

    fun exact(choice: DownloadChoice) =
        if (choice.kind == Kind.AUDIO) choice.copy(videoTrack = "", audioTrack = primary.id)
        else choice.copy(videoTrack = primary.id, audioTrack = sound?.id.orEmpty())
}

/** Select a progressive representation. Never silently drop audio or change an expert selection. */
fun Preview.streamPlan(choice: DownloadChoice): StreamPlan? {
    if (playlist || items.size != 1) return null
    val direct =
        tracks.filter {
            it.stream != null &&
                it.ext in
                    setOf(
                        "mp4",
                        "webm",
                        "m4a",
                        "m4v",
                        "mov",
                        "mkv",
                        "mp3",
                        "wav",
                        "aac",
                        "flac",
                        "ogg",
                        "opus",
                        "weba",
                    )
        }
    return chooseTracks(choice, direct)
}

/** A transferable format can be unavailable for immediate playback. Never infer the reverse. */
internal fun Preview.downloadPlan(choice: DownloadChoice, strict: Boolean = false): StreamPlan? {
    if (playlist || items.size != 1) return null
    val eligible = when {
        !strict -> tracks
        choice.kind == Kind.AUDIO -> tracks.filter { it.audio && it.bitrate >= choice.quality.bitrate }
        choice.quality.height > 0 -> tracks.filter { !it.video || it.height == choice.quality.height }
        else -> tracks.filter { !it.video || it.height > 0 }
    }
    return chooseTracks(choice, eligible)
}

private fun Preview.chooseTracks(choice: DownloadChoice, direct: List<Track>): StreamPlan? {
    val audio = direct.filter { it.audio && !it.video }
    val videos = direct.filter { it.video }
    if (choice.kind == Kind.AUDIO) {
        val candidates = audio.ifEmpty { videos.filter(Track::audio) }
        val track =
            when {
                choice.audioTrack.isNotEmpty() ->
                    direct.find { it.id == choice.audioTrack && it.audio }
                audio.isEmpty() -> candidates.minByOrNull { it.height }
                else ->
                    candidates.firstOrNull {
                        choice.quality == Quality.HIGH || it.bitrate <= choice.quality.bitrate
                    } ?: candidates.minByOrNull { it.bitrate }
            }
        return track?.let { StreamPlan(it) }
    }
    if (choice.videoTrack.isNotEmpty()) {
        val video = videos.find { it.id == choice.videoTrack } ?: return null
        if (choice.audioTrack.isNotEmpty()) {
            if (video.audio) return null
            return StreamPlan(video, audio.find { it.id == choice.audioTrack } ?: return null)
        }
        return if (video.audio || !allowsAudio) StreamPlan(video) else null
    }
    val candidates = videos.filter { it.audio || audio.isNotEmpty() || !allowsAudio }
    val limit = choice.quality.height
    val within = candidates.filter { limit == 0 || it.height <= limit }
    val eligible =
        within.ifEmpty {
            val lowest = candidates.minOfOrNull(Track::height)
            candidates.filter { it.height == lowest }
        }
    val video =
        eligible.maxWithOrNull(
            compareBy<Track> { it.height }
                .thenBy { it.codec.startsWith("avc") }
                .thenBy { it.audio }
                .thenBy { it.ext == "mp4" }
                .thenBy { it.bitrate }
        ) ?: return null
    if (video.audio || !allowsAudio) return StreamPlan(video)
    val preferred = if (video.ext == "webm") "webm" else "m4a"
    val sound = audio.firstOrNull { it.ext == preferred } ?: audio.firstOrNull() ?: return null
    return StreamPlan(video, sound)
}
