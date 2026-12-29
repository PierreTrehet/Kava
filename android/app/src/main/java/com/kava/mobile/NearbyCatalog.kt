package com.kava.mobile

import java.util.Locale
import org.json.JSONArray
import org.json.JSONObject

private val privateMarkers = listOf(
    "cookie", "authorization", "token", "sessionid", "session", "secret", "password", "signature",
    "apikey", "accesskey",
).flatMap { listOf("$it:", "$it=") }
private val privatePath = Regex("""(?:^|\s)/\S""")

private fun String.privateLabel(): Boolean {
    val lower = lowercase(Locale.ROOT)
    if (":/" in this || '\\' in this || "../" in this || privatePath.containsMatchIn(this) ||
        "bearer " in lower || "www." in lower || "data:" in lower || "file:" in lower ||
        "content:" in lower || "kava1|" in lower ||
        any { it.isISOControl() || it in '\u202a'..'\u202e' || it in '\u2066'..'\u2069' }) return true
    if (':' !in this && '=' !in this) return false
    val tight = lower.filterNot { it == ' ' || it == '-' || it == '_' }
    return privateMarkers.any(tight::contains)
}

// Apply the same filter before data leaves Android and when receiving a
// catalog. Extractors sometimes report a URL or a path in the title field.
internal fun String.nearbyPublicText(limit: Int): String {
    val text = trim()
    if (text.isEmpty()) return ""
    var probe = text
    repeat(4) {
        if (probe.privateLabel()) return ""
        probe = probe.decodedLabel() ?: return text.take(limit).dropLastWhile { it.isHighSurrogate() }
    }
    return ""
}

internal fun JSONObject.nearbyText(key: String, limit: Int = 256): String =
    if (!has(key) || isNull(key)) "" else optString(key).nearbyPublicText(limit)

internal fun JSONObject.nearbyLong(key: String): Long? =
    if (!has(key) || isNull(key)) null else getLong(key).takeIf { it >= 0 }

internal fun JSONArray.nearbyStrings(max: Int = NEARBY_MAX_ITEMS): List<String> {
    require(length() <= max)
    return List(length()) { getString(it) }
}

internal fun <T> JSONArray.nearbyEntries(parse: (JSONObject) -> T): List<T> {
    require(length() <= NEARBY_MAX_ITEMS)
    return List(length()) { parse(getJSONObject(it)) }
}

private fun JSONObject.nearbyKey() = getString("id").also { require(nearbyId.matches(it)) }

private fun JSONObject.nearbyIds(): List<String> =
    getJSONArray("ids").nearbyStrings().also { ids -> require(ids.all(nearbyId::matches)) }

internal fun nearbyMime(kind: Kind, ext: String): String? = when (kind) {
    Kind.AUDIO -> when (ext) {
        "mp3" -> "audio/mpeg"
        "m4a", "m4b" -> "audio/mp4"
        "wav" -> "audio/wav"
        "flac" -> "audio/flac"
        "aac" -> "audio/aac"
        "ogg", "oga", "opus" -> "audio/ogg"
        else -> null
    }
    Kind.VIDEO -> when (ext) {
        "mp4", "m4v" -> "video/mp4"
        "mov" -> "video/quicktime"
        "webm" -> "video/webm"
        "mkv" -> "video/x-matroska"
        "avi" -> "video/x-msvideo"
        "ts" -> "video/mp2t"
        "3gp" -> "video/3gpp"
        else -> null
    }
}

// Missing or filtered values mean "do not sync this field". Only an explicit
// empty value means that the user cleared their correction.
private fun JSONObject.sharedCorrection(key: String, limit: Int): String? =
    (opt(key) as? String)?.takeIf { it.nearbyPublicText(limit) == it }

internal data class NearbyItem(
    val id: String,
    val title: String,
    val creator: String,
    val kind: Kind,
    val seconds: Long,
    val format: String,
    val size: Long,
    val version: String,
    val shared: Boolean,
    val stream: Boolean,
    val artwork: Boolean,
    val link: String,
    val part: Int,
    val videoId: String,
    val customArtist: String?,
    val customTitle: String?,
    val sharedTags: List<String>?,
    val favorite: Boolean?,
    val position: Long,
    val lastPlayed: Long,
    val streaming: Boolean = false,
    val artworkKey: String? = null,
    val webStream: NearbyPhonePage? = null,
) {
    val artist: String get() = customArtist.orEmpty()
    val tags: List<String> get() = sharedTags.orEmpty()
    val file: Boolean get() = size > 0 && nearbyMime(kind, format) != null
    val castableFromPc: Boolean get() = shared && stream && file && kind == Kind.VIDEO &&
        (format == "mp4" || format == "m4v" || format == "webm")
    val playbackId: String get() = "pc-$id-$version"

    // The same public URL may be edited or reused. Tolerate only the rounding
    // of a duration reported in whole seconds when a digest is unavailable.
    fun matchesDuration(row: Media) = seconds <= 0 || row.seconds <= 0 ||
        kotlin.math.abs(seconds - row.seconds) <= 2

    val candidate: Candidate? get() = toCandidate(link, part, videoId)
    val webCandidate: Candidate? = webStream?.takeIf {
        streaming && !stream && size == 0L && format.isEmpty()
    }?.let { toCandidate(it.url, it.part ?: 0, it.videoId.orEmpty()) }
    val playableFromPc: Boolean get() = stream && file || webCandidate != null

    private fun toCandidate(link: String, part: Int, videoId: String): Candidate? {
        if (link.isEmpty()) return null
        if (Links.instagramCollection(link)) {
            // Chrome sends the collection, the displayed rank and a stable
            // shortcode. Expiring stories can change rank before receipt.
            val pinned = Links.highlightItem(link)
            if (pinned != null && videoId.isNotEmpty() && videoId != pinned) return null
            val code = pinned ?: videoId.takeIf { part > 0 } ?: return null
            val story = Links.storyLink(link, code) ?: return null
            return Candidate(story, title, creator, seconds = seconds)
        }
        if (part > 0 && videoId.isEmpty()) return null
        // A single HTML5 player has a stable key but no playlist index on Windows.
        // Mirror Android analysis so reordering the page cannot change the selection.
        val index = if (videoId.isHtml5Key) part.coerceAtLeast(1) else part
        return Candidate(
            link, title, creator, seconds = seconds, playlistIndex = index,
            sourcePart = if (index > 0) videoId else "",
        )
    }

    fun asMedia(resume: Long, playedAt: Long = 0L) = Media(
        id = playbackId, url = webCandidate?.url.orEmpty(), title = title, creator = creator,
        seconds = seconds, kind = kind, phase = Phase.READY, hidden = true,
        uri = if (webCandidate == null) "$NEARBY_SCHEME://media/$id/$version" else null,
        fileName = if (webCandidate == null) "Kava.$format" else "",
        size = size, position = resume, artist = artist,
        tags = if (tags.isEmpty()) "[]" else JSONArray(tags).toString(),
        imported = webCandidate == null, savedLink = webCandidate != null,
        playlistIndex = webCandidate?.playlistIndex ?: 0, sourcePart = webCandidate?.sourcePart.orEmpty(),
        created = 0L, lastPlayed = playedAt,
    )

    companion object {
        fun parse(row: JSONObject): NearbyItem {
            val id = row.nearbyKey()
            val kind = Kind.valueOf(row.getString("kind").uppercase(Locale.ROOT))
            val size = row.getLong("size")
            val version = row.getString("version")
            val seconds = row.getLong("seconds")
            require(size in 0..NEARBY_MAX_BYTES && seconds in 0..1_000_000_000)
            require(nearbyDigest.matches(version))
            val format = row.nearbyText("format", 10).lowercase(Locale.ROOT)
            val position = row.optJSONObject("position")
            val link = if (row.isNull("link")) "" else Links.stable(row.optString("link")).orEmpty()
            val videoId = row.nearbyText("videoId", 120)
                .takeIf { Regex("[A-Za-z0-9_.-]{1,120}").matches(it) }.orEmpty()
            val part = row.optInt("part", 0)
            require(part in 0..1_000_000)
            return NearbyItem(
                id, row.nearbyText("title", 512).ifEmpty { "Sans titre" }, row.nearbyText("creator"),
                kind, seconds, format, size, version, row.optBoolean("shared"),
                row.optBoolean("stream"), row.optBoolean("artwork"),
                link, part, videoId, row.sharedCorrection("artist", 256),
                row.sharedCorrection("customTitle", 512),
                row.optJSONArray("tags")?.nearbyStrings(64)?.takeIf { labels ->
                    labels.areSharedTags()
                },
                if (row.isNull("favorite")) null else row.getBoolean("favorite"),
                position?.nearbyLong("millis")?.coerceAtMost(1_000_000_000_000L) ?: 0,
                position?.nearbyLong("updatedAt") ?: 0,
                row.optBoolean("streaming"),
                (row.opt("artworkKey") as? String)?.takeIf(nearbyDigest::matches),
                row.playablePage(size, format),
            )
        }
    }
}

internal data class NearbyList(val id: String, val name: String, val ids: List<String>) {
    companion object {
        fun parse(obj: JSONObject) = NearbyList(
            obj.nearbyKey(), obj.nearbyText("name", 160).playlistName(80).ifEmpty { "Playlist du PC" }, obj.nearbyIds()
        )
    }
}

internal data class NearbyBatch(
    val id: String, val title: String, val origin: String,
    val ids: List<String>, val lists: List<NearbyList>, val queuePosition: Long?,
    val status: String, val created: Long,
) {
    companion object {
        fun parse(obj: JSONObject) = NearbyBatch(
            obj.nearbyKey(), obj.nearbyText("title"), obj.nearbyText("origin"), obj.nearbyIds(),
            obj.getJSONArray("lists").nearbyEntries(NearbyList::parse),
            obj.nearbyLong("queuePosition"), obj.nearbyText("status"), obj.getLong("created")
        )
    }
}

internal data class NearbyPolicy(
    val stream: Boolean = false,
    val links: Boolean = false,
    val positions: Boolean = false,
    val favorites: Boolean = false,
    val metadata: Boolean = false,
    val writable: Boolean = false,
) {
    companion object {
        fun parse(obj: JSONObject) = NearbyPolicy(
            obj.optBoolean("stream"), obj.optBoolean("links"), obj.optBoolean("positions"),
            obj.optBoolean("favorites"), obj.optBoolean("metadata"), obj.optBoolean("writable")
        )
    }
}

internal data class NearbyCatalog(
    val updated: Long = 0,
    val policy: NearbyPolicy = NearbyPolicy(),
    val items: Map<String, NearbyItem> = emptyMap(),
    val lists: List<NearbyList> = emptyList(),
    val batches: List<NearbyBatch> = emptyList(),
) {
    // A streaming grant adds visibility, never copy, synchronization or editing rights.
    val browsable = items.values.filter { it.shared || it.streaming }.sortedBy { it.title.lowercase(Locale.ROOT) }
    val shared = browsable.filter { it.shared }

    companion object {
        fun parse(obj: JSONObject): NearbyCatalog {
            require(obj.getInt("version") == 1)
            val cards = obj.getJSONArray("items").nearbyEntries(NearbyItem::parse)
            val index = cards.associateBy { it.id }
            require(index.size == cards.size)
            return NearbyCatalog(
                obj.getLong("updated"), NearbyPolicy.parse(obj.getJSONObject("policy")), index,
                obj.getJSONArray("lists").nearbyEntries(NearbyList::parse),
                obj.getJSONArray("batches").nearbyEntries(NearbyBatch::parse)
            )
        }
    }
}

internal data class NearbyPrefs(
    val favorites: Boolean = false,
    val positions: Boolean = false,
    val metadata: Boolean = false,
    val links: Boolean = false,
    val writable: Boolean = false,
    val reconnect: Boolean = false,
    val following: Set<String> = emptySet(),
    val offline: Set<String> = emptySet(),
    val limitMiB: Int = 1024,
) {
    fun toJson(): JSONObject = JSONObject()
        .put("favorites", favorites).put("positions", positions).put("metadata", metadata)
        .put("links", links).put("writable", writable).put("reconnect", reconnect)
        .put("following", JSONArray(following)).put("offline", JSONArray(offline))
        .put("limitMiB", limitMiB)

    companion object {
        fun parse(obj: JSONObject?) = if (obj == null) NearbyPrefs() else NearbyPrefs(
            obj.optBoolean("favorites"), obj.optBoolean("positions"), obj.optBoolean("metadata"),
            obj.optBoolean("links"), obj.optBoolean("writable"), obj.optBoolean("reconnect"),
            obj.optJSONArray("following")?.nearbyStrings()?.toSet().orEmpty(),
            obj.optJSONArray("offline")?.nearbyStrings()?.toSet().orEmpty(),
            obj.optInt("limitMiB", 1024).coerceIn(1, 1_048_576)
        )
    }
}
