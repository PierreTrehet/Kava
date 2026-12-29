package com.kava.mobile

import java.net.URI
import java.util.Locale
import org.json.JSONArray
import org.json.JSONObject

internal val Media.phoneFormat: String
    get() = fileName.substringAfterLast('.', "").lowercase(Locale.ROOT)

private val Media.phoneFile: Boolean
    get() = availableLocally && uri?.startsWith("content://") == true &&
        size in 0..NEARBY_MAX_BYTES && nearbyMime(kind, phoneFormat) != null

private val phonePlayerId = Regex("[A-Za-z0-9_.-]{1,120}")

internal data class NearbyPhonePage(val url: String, val part: Int?, val videoId: String?) {
    fun wire(): JSONObject = JSONObject().put("url", url).put("part", part).put("videoId", videoId)
    fun edition(row: Media) = "$url\u0000$part\u0000$videoId\u0000${row.kind}\u0000${row.seconds}"
}

// saveOnline hides a bookmark from the download history. Only a completed,
// explicitly saved page can be shared, never a transfer, failed file or PC row.
private val Media.phoneBookmark: Boolean
    get() = ready && savedLink && onlineOnly && !missing && !progressive && !fromPc && !id.startsWith("pc-") &&
        size == 0L && fileDigest.isEmpty() && fileName.isEmpty()

internal val Media.phonePage: NearbyPhonePage?
    get() {
        if (!phoneBookmark) return null
        val page = Links.streamPage(url) ?: return null
        if (playlistIndex !in 0..1_000_000) return null
        val player = sourcePart.isHtml5Key
        if (sourcePart.startsWith("kava-html5-") && !player) return null
        val part = if (player) playlistIndex.coerceAtLeast(1) else playlistIndex
        if (part > 0 && !phonePlayerId.matches(sourcePart) || part == 0 && sourcePart.isNotEmpty()) return null
        if (part == 0 && Links.source(page) == "YouTube" && URI(page).path.trimEnd('/') == "/playlist") return null
        if (Links.instagramCollection(page) && (Links.highlightItem(page) == null || part > 0)) return null
        return NearbyPhonePage(page, part.takeIf { it > 0 }, sourcePart.ifEmpty { null })
    }

internal val Media.phoneStreamable: Boolean get() = phoneFile || phonePage != null

// Compare the exact public locator against a previously validated row. A
// position-only Room update must not reparse an entire library of links.
internal fun Media.samePhoneSourceAs(before: Media): Boolean =
    if (uri != null) phoneFile && sameFileAs(before)
    else phoneBookmark && before.uri == null && id == before.id && kind == before.kind &&
        seconds == before.seconds && url == before.url && playlistIndex == before.playlistIndex &&
        sourcePart == before.sourcePart

// Only these local keys are stored in the private, per-PC profile. A selection
// is never an instruction to publish on reconnect or after process recreation.
internal data class NearbyPhoneSelection(
    val ids: Set<String> = emptySet(),
    val playlistIds: Set<String> = emptySet(),
    val excludedIds: Set<String> = emptySet(),
    val wholeLibrary: Boolean = false,
    val libraryExcludedIds: Set<String> = emptySet(),
) {
    fun toJson(): JSONObject = JSONObject().put("ids", JSONArray(ids)).put("playlistIds", JSONArray(playlistIds))
        .put("excludedIds", JSONArray(excludedIds))
        .put("wholeLibrary", wholeLibrary).put("libraryExcludedIds", JSONArray(libraryExcludedIds))

    fun includes(id: String, inPlaylist: Boolean) = if (wholeLibrary) id !in libraryExcludedIds
        else id in ids || inPlaylist && id !in excludedIds

    fun toggleTitle(id: String, inPlaylist: Boolean): NearbyPhoneSelection = when {
        wholeLibrary -> copy(libraryExcludedIds =
            if (id in libraryExcludedIds) libraryExcludedIds - id else libraryExcludedIds + id)
        !inPlaylist -> copy(ids = if (id in ids) ids - id else ids + id, excludedIds = excludedIds - id)
        includes(id, true) -> copy(ids = ids - id, excludedIds = excludedIds + id)
        else -> copy(excludedIds = excludedIds - id)
    }

    fun togglePlaylist(id: String): NearbyPhoneSelection {
        val lists = if (id in playlistIds) playlistIds - id else playlistIds + id
        return copy(playlistIds = lists, excludedIds = if (lists.isEmpty()) emptySet() else excludedIds)
    }

    fun resolve(
        rows: List<Media>, lists: List<Playlist>, members: List<Member>, webStreaming: Boolean = true,
        grantedPages: Map<String, NearbyPhoneFile> = emptyMap(),
    ): List<Media> {
        fun eligible(row: Media) = row.phoneFile || webStreaming &&
            (grantedPages[row.id]?.unchanged(row, null) == true || row.phonePage != null)
        if (wholeLibrary) return rows.filter { it.id !in libraryExcludedIds && eligible(it) }
        val library = rows.filter(::eligible).associateBy { it.id }
        val chosen = ids.mapNotNullTo(mutableListOf(), library::get)
        val groups = members.filter { it.playlistId in playlistIds }.groupBy { it.playlistId }
        for (list in lists) {
            if (list.id !in playlistIds) continue
            if (list.rule.isEmpty()) chosen += playlistEntries(list, groups[list.id].orEmpty(), library)
            else viewTracks(list.rule, rows, members).mapNotNullTo(chosen) { library[it.id] }
        }
        return chosen.distinctBy { it.id }.filter { includes(it.id, inPlaylist = true) }
    }

    companion object {
        // A fresh PC proposes the full library. An existing selection from
        // 0.5.2, even an explicitly empty one, keeps its original scope.
        val initial = NearbyPhoneSelection(wholeLibrary = true)

        fun parse(row: JSONObject?): NearbyPhoneSelection {
            if (row == null) return initial
            return NearbyPhoneSelection(
                row.optJSONArray("ids")?.nearbyStrings()?.toSet().orEmpty(),
                row.optJSONArray("playlistIds")?.nearbyStrings()?.toSet().orEmpty(),
                row.optJSONArray("excludedIds")?.nearbyStrings()?.toSet().orEmpty(),
                row.opt("wholeLibrary") == true,
                row.optJSONArray("libraryExcludedIds")?.nearbyStrings()?.toSet().orEmpty(),
            )
        }
    }
}

// A completed one-off transfer disappears from the PC catalogue. Keep only
// the opaque reference from this pairing. inspect() rechecks the file digest
// before publication and Windows rechecks the current original before hiding it.
internal data class NearbyPhoneOrigin(val id: String, val version: String)

internal fun nearbyPhoneCopies(
    rows: List<Media>, state: NearbyLocal, catalog: NearbyCatalog,
): Map<String, NearbyPhoneOrigin> {
    val selected = rows.associateBy { it.id }
    return state.refs.mapNotNull { (id, ref) ->
        val media = selected[ref.local] ?: return@mapNotNull null
        if (!media.phoneFile || !nearbyId.matches(id) || !nearbyDigest.matches(ref.version) ||
            !nearbyDigest.matches(ref.digest) || ref.digest != media.fileDigest) return@mapNotNull null
        val card = catalog.items[id]
        if (card != null && (!card.file || !card.verifiedCopy(ref, media))) return@mapNotNull null
        media.id to NearbyPhoneOrigin(id, ref.version)
    }.groupBy({ it.first }, { it.second }).mapNotNull { (id, origins) ->
        origins.singleOrNull()?.let { id to it }
    }.toMap()
}

internal data class NearbyPhoneStamp(
    val device: Long, val inode: Long, val size: Long, val modified: Long, val changed: Long,
)

// A second, older bookmark can coexist with a downloaded copy. Compare only
// files which passed inspection in this grant, so an excluded or unreadable
// file cannot hide the selected page. Never send the file's own URL.
internal fun Map<String, NearbyPhoneFile>.visiblePhoneTitles(): Map<String, NearbyPhoneFile> {
    if (values.none { it.page != null } || values.none { it.page == null && it.media.url.isNotEmpty() }) return this
    val copies = values.asSequence().filter { it.page == null && !it.media.imported }
        .mapNotNull { file -> file.media.identity?.let { it to file.media.seconds } }
        .groupBy({ it.first }, { it.second })
    if (copies.isEmpty()) return this
    return filterValues { entry ->
        val row = entry.media
        entry.page == null || copies[row.identity].orEmpty().none { seconds ->
            seconds <= 0 || row.seconds <= 0 || kotlin.math.abs(seconds - row.seconds) <= 2
        }
    }
}

// A stamp authorizes verified local bytes. Without one, the only valid
// source is a public page and the only possible peer read is its cover.
internal class NearbyPhoneFile(
    val media: Media, val stamp: NearbyPhoneStamp?, session: String, private val pc: NearbyPhoneOrigin? = null,
    previous: NearbyPhoneFile? = null, val artworkKey: String? = null,
) {
    val id: String
    val version: String
    val page = if (stamp == null) requireNotNull(media.phonePage) else null
    val size: Long get() = stamp?.size ?: 0L

    init {
        require(if (stamp == null) pc == null else media.phoneFile)
        if (previous != null && previous.unchanged(media, stamp)) {
            id = previous.id
            version = previous.version
        } else {
            id = nearbyHash("$session|${media.id}").take(32)
            version = if (page == null) nearbyHash("$session|$id|$stamp|${media.fileDigest}")
                else nearbyHash("$session|$id|${page.edition(media)}")
        }
    }

    fun unchanged(row: Media, now: NearbyPhoneStamp?) = now == stamp && row.samePhoneSourceAs(media)

    fun withArtwork(row: Media, key: String?): NearbyPhoneFile {
        require(unchanged(row, stamp))
        if (key == artworkKey && row.thumbnail == media.thumbnail && row.customCover == media.customCover)
            return this
        return NearbyPhoneFile(row, stamp, "", pc, this, key)
    }

    fun current(
        row: Media?, now: NearbyPhoneStamp?, selection: NearbyPhoneSelection, memberships: List<String>,
    ) = row != null && unchanged(row, now) &&
        selection.includes(row.id, memberships.any { it in selection.playlistIds })

    fun wire(): JSONObject {
        val label = media.withReadableTags()
        return JSONObject().put("id", id).put("version", version)
            .put("title", label.title.nearbyPublicText(256).ifEmpty { "Sans titre" })
            .put("creator", label.performer.nearbyPublicText(160))
            .put("kind", media.kind.name.lowercase(Locale.ROOT))
            .put("format", if (page == null) media.phoneFormat else "link")
            .put("size", size).put("seconds", media.seconds.coerceIn(0L, 1_000_000_000L))
            .put("webStream", page?.wire())
            .put("pcId", pc?.id).put("pcVersion", pc?.version)
    }

    inline fun wireForPc(cacheArtwork: Boolean, webStreaming: Boolean = false, artworkKey: () -> String): JSONObject {
        require(page == null || webStreaming)
        return wire().apply { if (cacheArtwork) put("artworkKey", artworkKey()) }
    }
}

internal const val PHONE_ART_BYTES = 512 * 1024

internal class NearbyPhoneRead private constructor(
    val request: String, val start: Long, val end: Long, val file: NearbyPhoneFile,
    val artwork: Boolean = false,
) {
    val length = (end - start + 1L).toInt()

    fun accepts(bytes: ByteArray) = if (artwork) {
        bytes.size in 4..PHONE_ART_BYTES && bytes[0] == 0xff.toByte() && bytes[1] == 0xd8.toByte() &&
            bytes[bytes.lastIndex - 1] == 0xff.toByte() && bytes.last() == 0xd9.toByte()
    } else bytes.size == length

    suspend fun checked(allowed: suspend () -> Boolean, read: suspend () -> ByteArray?): ByteArray? {
        if (!allowed()) throw NearbyHttp(410)
        val bytes = read()
        if (!allowed() || !(bytes?.let(::accepts) ?: artwork)) throw NearbyHttp(410)
        return bytes
    }

    companion object {
        fun parse(row: JSONObject, file: NearbyPhoneFile): NearbyPhoneRead {
            fun integer(key: String): Long = when (val value = row.opt(key)) {
                is Long -> value
                is Int -> value.toLong()
                else -> throw IllegalArgumentException()
            }
            val request = row.opt("request") as? String ?: throw IllegalArgumentException()
            require(nearbyId.matches(request) && row.opt("id") == file.id && row.opt("version") == file.version)
            if (row.opt("artwork") == true) {
                require(!row.has("start") && !row.has("end"))
                return NearbyPhoneRead(request, 0L, -1L, file, artwork = true)
            }
            require(file.stamp != null && (!row.has("artwork") || row.opt("artwork") == false))
            val start = integer("start")
            val end = integer("end")
            require(start in 0..end && end < file.size && end - start < NEARBY_CHUNK)
            return NearbyPhoneRead(request, start, end, file)
        }
    }
}
