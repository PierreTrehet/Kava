package com.kava.mobile

import org.json.JSONArray
import org.json.JSONObject

internal data class ArchivedGroup(
    val name: String,
    val description: String = "",
    val color: Int = 0,
)

internal data class ArchivedMark(val name: String, val start: Long, val end: Long, val note: String)

internal data class ArchivedState(
    val file: ArchivedFile,
    val favorite: Boolean,
    val position: Long,
    val lastPlayed: Long,
    val finished: Boolean,
    val resumeHidden: Boolean,
    val tags: List<String>,
    val title: String,
    val artist: String,
    val category: String,
    val marks: List<ArchivedMark>,
) {
    fun encode(): JSONObject =
        JSONObject().apply {
            put("key", file.key.archivedLocation())
            put("size", file.size)
            if (favorite) put("favorite", true)
            if (position > 0) put("position", position)
            if (lastPlayed > 0) put("lastPlayed", lastPlayed)
            if (finished) put("finished", true)
            if (resumeHidden) put("resumeHidden", true)
            if (tags.isNotEmpty()) put("tags", JSONArray(tags.map { it.archiveText(60) }.distinct()))
            if (title.isNotEmpty()) put("title", title.archiveText(240))
            if (artist.isNotEmpty()) put("artist", artist.archiveText(240))
            if (category.isNotEmpty()) put("category", category.archiveText(80))
            if (marks.isNotEmpty())
                put(
                    "marks",
                    JSONArray().apply {
                        marks.forEach { mark ->
                            put(
                                JSONObject()
                                    .put("name", mark.name.archiveText(160))
                                    .put("start", mark.start)
                                    .put("end", mark.end)
                                    .put("note", mark.note.archiveText(4000))
                            )
                        }
                    },
                )
        }
}

private val hiddenAddress = Regex("""(?i)(?:\b|(?<=_))(?:[a-z][\w+.-]*://|www\.|kava1\|)\S*""")
private val hiddenCredential =
    Regex(
        """(?i)(?:\b|(?<=_))(?:set-cookie|cookie|password|(?:access[_ -]?)?token|session(?:[_ -]?id)?|authorization|(?:access|api)[_ -]?key|secret|signature)\s*[=:][^\r\n]*"""
    )
private val hiddenPath =
    Regex(
        """(?i)(?:\b[A-Z]:[\\/]|/(?:storage|data|sdcard|home|users|mnt)/|\\\\[^\\\r\n]+\\)[^\r\n]*"""
    )

private val encodedOctet = Regex("""%[0-9A-Fa-f]{2}""")
private val malformedPercent = Regex("""%(?![0-9A-Fa-f]{2})""")
private val bearerCredential = Regex("""(?i)(?:\b|(?<=_))bearer\s+\S+""")

// Decode a copy for inspection only. A label is not form data ('+' is literal).
internal fun String.decodedLabel(): String? {
    if ('%' !in this || !encodedOctet.containsMatchIn(this)) return null
    return java.net.URLDecoder.decode(replace("+", "%2B").replace(malformedPercent, "%25"), "UTF-8")
}

// A local path must keep its exact spelling to remain useful. Inspect its contents,
// without applying the blanket path masking used for notes and other free text.
internal fun String.privateLocation(): Boolean {
    var probe = this
    repeat(4) {
        val words = probe.replace('_', ' ')
        if (hiddenCredential.containsMatchIn(words) || bearerCredential.containsMatchIn(words) ||
            hiddenAddress.containsMatchIn(words)) return true
        probe = probe.decodedLabel() ?: return false
    }
    return true
}

private fun String.redacted(): String =
    replace(hiddenCredential, "[identifiant masqué]")
        .replace(bearerCredential, "[identifiant masqué]")
        .replace(hiddenAddress, "[adresse masquée]")
        .replace(hiddenPath, "[chemin masqué]")

/** Inspect encoding without changing ordinary titles such as "100%". */
private fun String.publicText(): String {
    var result = redacted()
    var decoded = result
    repeat(3) {
        decoded = decoded.decodedLabel() ?: return result
        val safe = decoded.redacted()
        if (safe != decoded) result = safe
        decoded = safe
    }
    return if (encodedOctet.containsMatchIn(decoded)) "[identifiant masqué]" else result
}

/** Do not propagate an address pasted into a marker or a free-text field to a shared backup. */
internal fun String.archiveText(limit: Int): String =
    publicText()
        .map { if (it.isISOControl()) ' ' else it }
        .joinToString("")
        .take(limit)
        .trimEnd { it.isHighSurrogate() }

/** Redacting two different playlist names must not collapse their references on restore. */
internal fun archiveNames(entries: List<Pair<String, String>>): Map<String, String> {
    val taken = mutableSetOf<String>()
    val counters = mutableMapOf<String, Int>()
    val names = entries.map { (id, raw) -> Triple(id, raw, raw.archiveText(80)) }
    return names.sortedWith(compareBy({ it.second != it.third }, { it.second })).associate {
        (id, _, name) ->
        var candidate = name
        var index = counters[name] ?: 2
        while (!taken.add(candidate)) {
            val suffix = " (" + index++ + ")"
            candidate = name.playlistName(80 - suffix.length) + suffix
        }
        counters[name] = index
        id to candidate
    }
}

private fun JSONObject.freeText(key: String, limit: Int): String =
    if (has(key)) text(key, limit, empty = true).archiveText(limit) else ""

private fun JSONObject.flag(key: String): Boolean = if (has(key)) get(key) as Boolean else false

private fun JSONObject.nonNegative(key: String): Long {
    if (!has(key)) return 0
    val n = get(key)
    require(n is Long || n is Int)
    return (n as Number).toLong().also { require(it >= 0) }
}

internal fun readArchivedState(row: JSONObject): ArchivedState {
    val file = ArchivedFile(checkedArchiveKey(row.text("key", 8192)), row.nonNegative("size"))
    val tags = if (row.has("tags")) row.getJSONArray("tags") else JSONArray()
    require(tags.length() <= 256)
    val labels =
        List(tags.length()) {
                (tags.get(it) as String).also { require(it.length in 1..60) }.archiveText(60)
            }
            .distinct()
    val marks = if (row.has("marks")) row.getJSONArray("marks") else JSONArray()
    val points =
        marks.objects(10000).map { mark ->
            val start = mark.nonNegative("start")
            val end = mark.nonNegative("end")
            require(mark.has("start") && (end == 0L || end > start))
            ArchivedMark(
                mark.text("name", 160).archiveText(160),
                start,
                end,
                mark.freeText("note", 4000),
            )
        }
    return ArchivedState(
        file,
        row.flag("favorite"),
        row.nonNegative("position"),
        row.nonNegative("lastPlayed"),
        row.flag("finished"),
        row.flag("resumeHidden"),
        labels,
        row.freeText("title", 240),
        row.freeText("artist", 240),
        row.freeText("category", 80),
        points,
    )
}

internal fun Media.toState(file: ArchivedFile, marks: List<Bookmark>): ArchivedState? {
    if (
        !favorite &&
            position <= 0 &&
            lastPlayed <= 0 &&
            !finished &&
            !resumeHidden &&
            tags == "[]" &&
            customTitle.isBlank() &&
            customArtist.isBlank() &&
            category.isBlank() &&
            marks.isEmpty()
    )
        return null
    return ArchivedState(
        file,
        favorite,
        position.coerceAtLeast(0),
        lastPlayed.coerceAtLeast(0),
        finished,
        resumeHidden,
        labels.map { it.archiveText(60) }.distinct(),
        customTitle.archiveText(240),
        customArtist.archiveText(240),
        category.archiveText(80),
        marks.map {
            ArchivedMark(it.name.archiveText(160), it.start, it.end, it.note.archiveText(4000))
        },
    )
}

/**
 * A restore fills gaps without replacing an explicit rename, local tags or a more recent listen.
 */
internal fun Media.mergeSavedState(saved: ArchivedState): Media {
    val newer = lastPlayed < saved.lastPlayed || lastPlayed == 0L
    val merged = labels + saved.tags
    return copy(
        favorite = favorite || saved.favorite,
        position = if (newer) saved.position else position,
        lastPlayed = maxOf(lastPlayed, saved.lastPlayed),
        finished = if (newer) saved.finished else finished,
        resumeHidden = if (newer) saved.resumeHidden else resumeHidden,
        tags = JSONArray(merged.sorted()).toString(),
        customTitle = customTitle.ifBlank { saved.title },
        customArtist = customArtist.ifBlank { saved.artist },
        category = category.ifBlank { saved.category },
    )
}

// Rules refer to the list name in the portable document and to a Room id at runtime.
internal fun portableRule(rule: String, names: Map<String, String>): String {
    if (rule.isBlank()) return ""
    val (filter, id) = decodeRule(rule)
    return filter
        .copy(
            query = filter.query.archiveText(500),
            folder = filter.folder.archiveText(512),
            source = filter.source.archiveText(255),
            format = filter.format.archiveText(32),
            labels = filter.labels.mapTo(sortedSetOf()) { it.archiveText(60) },
        )
        .encodeRule(id?.let { names[it] ?: "—" })
}
