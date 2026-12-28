package com.kava.mobile

import java.io.File
import org.json.JSONArray
import org.json.JSONObject

enum class Kind(val label: String) {
    VIDEO("Vidéo"),
    AUDIO("Audio"),
}

enum class Quality(val label: String, val height: Int, val bitrate: Int) {
    LOW("Éco", 480, 96),
    MEDIUM("Standard", 720, 160),
    HIGH("Haute", 0, 256),
}

enum class StoryAudioIssue(val label: String) {
    MUSIC("Musique ajoutée sur Instagram"),
    MISSING("Piste audio indisponible"),
}

data class Candidate(
    val url: String,
    val title: String,
    val creator: String = "",
    val thumbnail: String = "",
    val seconds: Long = 0,
    val index: Int = 0,
    val playlistIndex: Int = 0,
    val audioIssue: StoryAudioIssue? = null,
    val sourcePart: String = "",
    val estimatedBytes: Long = 0L,
    val sourceHeight: Int = 0,
    val sourceBitrate: Int = 0,
    val sourceSound: Int = -1,
)

data class Track(
    val id: String,
    val ext: String,
    val video: Boolean,
    val audio: Boolean,
    val height: Int,
    val bitrate: Int,
    val bytes: Long,
    val codec: String,
    val language: String,
    val stream: StreamEndpoint? = null,
    val totalBitrate: Int = bitrate,
) {
    val label: String
        get() =
            listOfNotNull(
                    if (height > 0) "${height}p" else if (bitrate > 0) "$bitrate kb/s" else null,
                    ext.uppercase().ifBlank { id },
                    codec.substringBefore('.').takeIf { it.isNotEmpty() },
                    language.takeIf { it.isNotEmpty() },
                    if (video && audio) "avec son" else null,
                    if (bytes > 0) fileSize(bytes) else null,
                )
                .joinToString(" · ")
}

data class Preview(
    val title: String,
    val items: List<Candidate>,
    val tracks: List<Track> = emptyList(),
    val playlist: Boolean = false,
    val hasMore: Boolean = false,
    val skipped: Int = 0,
    val sourceKey: String = "",
    val sourceUrl: String = "",
) {
    val allowsVideo
        get() = tracks.isEmpty() || tracks.any { it.video }

    val allowsAudio
        get() = tracks.isEmpty() || tracks.any { it.audio }

    val selectable
        get() = items.filter { it.audioIssue == null }

    fun defaultKind(url: String, preferred: Kind) = when {
        !allowsVideo -> Kind.AUDIO
        !allowsAudio || Links.instagramStory(url) || Links.instagramCollection(url) -> Kind.VIDEO
        else -> preferred
    }
}

internal const val STORY_NO_SOUND =
    "Aucune piste audio utilisable pour cette story. Kava ne l’enregistrera pas sans son."
internal const val STORY_MUSIC =
    "Cette story contient une musique ajoutée sur Instagram. Kava ne peut pas enregistrer cette bande-son avec la vidéo."

class KavaError(message: String, val verificationRequired: Boolean = false) : Exception(message)

private fun JSONObject.text(key: String) = if (isNull(key)) "" else optString(key).trim()

private fun JSONArray?.objects(): List<JSONObject> =
    if (this == null) emptyList() else (0 until length()).mapNotNull { optJSONObject(it) }

fun JSONObject.toCandidate(url: String, index: Int = 0, playlistIndex: Int = 0): Candidate {
    val thumb =
        text("thumbnail").ifBlank {
            optJSONArray("thumbnails").objects().lastOrNull()?.text("url").orEmpty()
        }
    return Candidate(
        url,
        text("title").ifBlank { Links.source(url) }.take(400),
        text("uploader").ifBlank { text("channel") }.ifBlank { text("artist") }.take(200),
        Links.normalize(thumb)?.takeIf { it.startsWith("https://") }.orEmpty(),
        optLong("duration", 0).coerceAtLeast(0),
        index,
        playlistIndex,
        sourceHeight = optInt("height").coerceIn(0, 100_000),
        sourceBitrate = optInt("abr").coerceIn(0, 10_000_000),
        sourceSound = when (text("acodec").lowercase()) {
            "", "unknown", "na" -> -1
            "none" -> 0
            else -> 1
        },
    )
}

private val trackId = Regex("""[a-zA-Z0-9_.:-]{1,120}""")

private fun JSONObject.toTrack(): Track? {
    val id = text("format_id")
    val v = text("vcodec")
    val a = text("acodec")
    if (
        !trackId.matches(id) ||
            optBoolean("has_drm") ||
            (v == "none" && a == "none") ||
            text("protocol") == "mhtml" ||
            text("ext") in listOf("mhtml", "jpg", "webp")
    )
        return null
    val audioFile = text("ext") in listOf("m4a", "aac", "mp3", "flac", "opus", "ogg", "wav", "weba")
    val video = v != "none" && (v.isNotEmpty() || !audioFile)
    return Track(
        id,
        text("ext"),
        video,
        a != "none",
        optInt("height", 0),
        optInt("abr", optInt("tbr", 0)),
        optLong("filesize", optLong("filesize_approx", 0)),
        (if (video) v else a).takeUnless { it == "none" }.orEmpty(),
        text("language"),
        streamEndpoint(),
        optInt("tbr", optInt("abr", 0)),
    )
}

const val PAGE = 100

fun parsePreview(url: String, value: JSONObject, start: Int = 1): Preview {
    if (value.optBoolean("is_live"))
        throw KavaError(
            "Ce direct n’est pas terminé. Réessaie quand la rediffusion sera disponible."
        )
    val entries = value.optJSONArray("entries")
    val highlight = Links.highlightItem(url)
    if (highlight != null && value.text("id") != highlight)
        throw KavaError("La story choisie n’est plus disponible dans cette collection.")
    val singleStory = highlight != null || Links.instagramStory(url)
    if (singleStory && entries != null)
        throw KavaError("Instagram n’a pas identifié la story partagée. Vérifie le lien.")
    val stories = !singleStory && Links.instagramCollection(url)
    if (stories && entries == null) throw KavaError("Aucune story vidéo disponible.")
    if (entries != null) {
        val count = if (stories) entries.length() else minOf(entries.length(), PAGE)
        val positions = hashSetOf<Int>()
        val players = if (stories) emptyMap() else value.html5Players(start)
        val items =
            (0 until count).mapNotNull { offset ->
                val item = entries.optJSONObject(offset) ?: return@mapNotNull null
                if (
                    item.optBoolean("is_live") ||
                        item.optBoolean("has_drm") ||
                        item.text("availability") in
                            setOf("private", "premium_only", "subscriber_only")
                )
                    return@mapNotNull null
                val number =
                    item.optInt("playlist_index", start + offset).takeIf { it > 0 }
                        ?: (start + offset)
                if (!positions.add(number)) return@mapNotNull null
                if (stories) {
                    val story = Links.storyLink(url, item.text("id")) ?: return@mapNotNull null
                    val track = item.toCandidate(story, number)
                    return@mapNotNull track.copy(
                        title = "$number · ${track.title}",
                        audioIssue = when (item.text("kava_audio_issue")) {
                            "music" -> StoryAudioIssue.MUSIC
                            "missing" -> StoryAudioIssue.MISSING
                            else -> null
                        },
                    )
                }
                if (offset in players) {
                    val key = players[offset] ?: return@mapNotNull null
                    return@mapNotNull item.toCandidate(url, number, number)
                        .copy(estimatedBytes = item.optLong("filesize", 0).coerceAtLeast(0))
                        .asPlayer(key, number)
                }
                // Only use an independent webpage for a flat URL entry. For expanded
                // entries, "url" may be a short-lived CDN stream, not a stable link.
                val link =
                    Links.normalize(item.text("webpage_url"))
                        ?: if (item.text("_type") in listOf("url", "url_transparent"))
                            Links.normalize(item.text("url"))
                        else null
                val ownLink = link?.let(Links::stable)?.takeIf { it != url && !it.contains("/playlist?") }
                val part = if (ownLink == null) item.text("id").takeIf { trackId.matches(it) }.orEmpty() else ""
                item.toCandidate(ownLink ?: url, number, if (ownLink == null) number else 0)
                    .copy(sourcePart = part, estimatedBytes = item.optLong("filesize", 0).coerceAtLeast(0))
            }
        if (stories && items.isEmpty()) throw KavaError("Aucune story vidéo accessible pour ce compte.")
        if (items.isEmpty() && players.isNotEmpty() && entries.length() <= PAGE)
            throw KavaError(PLAYER_UNCLEAR)
        if (items.isEmpty() && start == 1 && entries.length() <= PAGE)
            throw KavaError("Aucun titre accessible dans cette playlist.")
        return Preview(
            if (Links.instagramHighlight(url)) value.text("title").ifEmpty { "Stories à la une" }
            else if (stories) "Stories · @${url.trimEnd('/').substringAfterLast('/')}"
            else if (players.isNotEmpty()) value.text("title").archiveText(400).ifBlank { "Playlist" }
            else value.text("title").ifEmpty { "Playlist" },
            items,
            playlist = true,
            sourceKey = playlistSourceKey(url),
            sourceUrl = Links.stable(url).orEmpty(),
            hasMore = !stories && entries.length() > PAGE,
            skipped = count - items.size,
        )
    }
    if (value.optBoolean("has_drm")) throw KavaError("Ce contenu est protégé.")
    val rawTracks =
        if (value.isHtml5Player()) value.playerFormats().ifEmpty { throw KavaError(PLAYER_UNCLEAR) }
        else value.optJSONArray("formats").objects().ifEmpty {
            if (value.has("format_id") && value.has("url")) listOf(value) else emptyList()
        }
    val tracks =
        rawTracks
            .mapNotNull { it.toTrack() }
            .sortedWith(compareByDescending<Track> { it.height }.thenByDescending { it.bitrate })
    if (tracks.isEmpty() && rawTracks.isNotEmpty() && rawTracks.all { it.optBoolean("has_drm") })
        throw KavaError("Aucune piste non protégée n’est disponible.")
    if (singleStory && tracks.none { it.video })
        throw KavaError("Aucune vidéo dans cette story. Elle peut avoir expiré ou contenir une photo.")
    if (singleStory && tracks.none { it.audio }) throw KavaError(STORY_NO_SOUND)
    val item = value.toCandidate(url).copy(estimatedBytes = value.optLong("filesize", 0).coerceAtLeast(0))
    val selected = if (value.isHtml5Player()) {
        val number = value.optInt("playlist_index").coerceAtLeast(1)
        item.asPlayer(value.html5Key() ?: throw KavaError(PLAYER_UNCLEAR), number)
    } else item
    return Preview(selected.title, listOf(selected), tracks)
}

data class DownloadChoice(
    val kind: Kind = Kind.VIDEO,
    val quality: Quality = Quality.MEDIUM,
    val audioExt: String = "mp3",
    val videoTrack: String = "",
    val audioTrack: String = "",
) {
    fun selector(): String {
        require(listOf(videoTrack, audioTrack).all { it.isEmpty() || trackId.matches(it) })
        if (kind == Kind.AUDIO) {
            if (audioTrack.isNotEmpty()) return audioTrack
            return when (quality) {
                Quality.LOW -> "ba[abr<=96]/wa/ba/b"
                Quality.MEDIUM -> "ba[abr<=160]/ba/b"
                Quality.HIGH -> "ba/b"
            }
        }
        if (videoTrack.isNotEmpty())
            return listOf(videoTrack, audioTrack).filter { it.isNotEmpty() }.joinToString("+")
        val limit = if (quality.height == 0) "" else "[height<=${quality.height}]"
        val compatible = "bv$limit[ext=mp4][vcodec^=avc]+ba[ext=m4a]/b$limit[ext=mp4][vcodec^=avc]"
        return "$compatible/bv$limit[ext=mp4]+ba[ext=m4a]/b$limit[ext=mp4]/bv$limit+ba/b$limit/bv$limit" +
            if (limit.isEmpty()) "" else "/wv+ba/w/wv"
    }

    fun arguments(directory: File, playlistIndex: Int, highlightId: String? = null, sourcePart: String = ""): List<String> = buildList {
        require(playlistIndex >= 0 && audioExt in setOf("m4a", "mp3"))
        val filter = if (highlightId != null) {
            require(playlistIndex == 0 && Regex("[A-Za-z0-9_-]{1,11}").matches(highlightId))
            add("--yes-playlist")
            "!is_live & id~=^${highlightId}$"
        } else {
            if (playlistIndex == 0) add("--no-playlist")
            else addAll(listOf("--yes-playlist", "--playlist-items", playlistIndex.toString()))
            // Old positional cards have no content-bound key. Reject an unverified HTML5
            // player before requesting any bytes, even when a stored index still exists.
            val guard = if (playlistIndex > 0) "!is_live & extractor!=html5" else "!is_live"
            if (sourcePart.isNotEmpty()) {
                require(trackId.matches(sourcePart))
                "$guard & id~=^" + sourcePart.replace(".", "[.]") + "$"
            } else guard
        }
        addAll(
            listOf(
                "--no-simulate",
                "--continue",
                "--no-overwrites",
                "--no-mtime",
                "--no-write-playlist-metafiles",
                "--match-filters",
                filter,
                "--newline",
                "--progress",
                "--progress-delta",
                "0.4",
                "--progress-template",
                "download:KAVA_PROGRESS:%(progress.downloaded_bytes)s|%(progress.total_bytes)s|%(progress.total_bytes_estimate)s|%(progress.speed)s|%(progress.eta)s",
                "--print",
                "before_dl:KAVA_INFO:%(.{id,title,uploader,artist,channel,thumbnail,duration,height,abr,acodec,extractor,extractor_key,playlist_id,playlist_index})j",
                "--print",
                "after_move:KAVA_DONE:%(filepath)s",
                "-f",
                selector(),
                "-o",
                File(directory, "media.%(ext)s").path,
            )
        )
        if (kind == Kind.AUDIO) {
            addAll(
                listOf(
                    "-x",
                    "--audio-format",
                    audioExt,
                    "--audio-quality",
                    "${quality.bitrate}K",
                    "--embed-metadata",
                )
            )
        } else {
            addAll(listOf("--merge-output-format", "mp4/webm/mkv"))
        }
    }
}

data class Progress(val received: Long, val total: Long, val speed: Long, val eta: Long) {
    val percent
        get() = if (total > 0) (received * 100.0 / total).toInt().coerceIn(0, 100) else -1

    companion object {
        fun parse(line: String): Progress? {
            if (!line.startsWith("KAVA_PROGRESS:")) return null
            val fields = line.substringAfter(':').split('|')
            fun number(i: Int) =
                fields.getOrNull(i)?.toDoubleOrNull()?.toLong()?.coerceAtLeast(0) ?: 0L
            return Progress(
                number(0),
                number(1).takeIf { it > 0 } ?: number(2),
                number(3),
                number(4),
            )
        }
    }
}

// A position can be reused when a post or playlist is edited. Check the extractor's
// selected item as well as the filter before accepting the completed file.
internal fun Candidate.checkExtractedId(received: String?) {
    val expected = Links.highlightItem(url) ?: sourcePart.takeIf { it.isNotEmpty() } ?: return
    if (received != expected)
        throw KavaError("Ce titre n’est plus à cette position. Répare le lien ou choisis de nouveau le titre.")
}

fun verifiedOutput(directory: File, path: String?, kind: Kind): File {
    val file =
        path?.let(::File) ?: throw KavaError("Le moteur n’a pas confirmé la fin du téléchargement.")
    val extensions =
        if (kind == Kind.AUDIO) setOf("m4a", "mp3")
        else
            setOf(
                "mp4",
                "m4v",
                "mov",
                "mkv",
                "webm",
                "3gp",
                "ts",
                "avi",
                "flv",
                "mpeg",
                "mpg",
                "ogv",
            )
    if (
        file.canonicalFile.parentFile != directory.canonicalFile ||
            file.nameWithoutExtension != "media" ||
            file.extension.lowercase() !in extensions ||
            !file.isFile ||
            file.length() == 0L
    )
        throw KavaError("Le fichier reçu est incomplet ou son format est incompatible.")
    return file
}
