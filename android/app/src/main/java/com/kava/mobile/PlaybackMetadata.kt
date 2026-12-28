package com.kava.mobile

import java.util.Locale
import kotlin.math.log10
import kotlin.math.roundToLong
import org.json.JSONArray
import org.json.JSONObject

internal data class Chapter(val title: String, val start: Long, val end: Long)

internal data class PlaybackMetadata(val chapters: List<Chapter>, val level: PlaybackLevel)

internal fun List<Chapter>.chapterAt(time: Long): Chapter? = lastOrNull {
    time >= it.start && time < it.end
}

internal fun parsePlaybackMetadata(content: String): PlaybackMetadata {
    val data = JSONObject(content)
    fun JSONObject.time(field: String): Long? =
        optString(field)
            .toDoubleOrNull()
            ?.takeIf { it in 0.0..31_536_000.0 }
            ?.times(1000)
            ?.roundToLong()
    val chapters = data.optJSONArray("chapters") ?: JSONArray()
    val records =
        (0 until minOf(chapters.length(), 10_000))
            .mapNotNull { i ->
                val row = chapters.getJSONObject(i)
                val start = row.time("start_time") ?: return@mapNotNull null
                val end = row.time("end_time")?.takeIf { it > start } ?: return@mapNotNull null
                val title =
                    row.optJSONObject("tags")
                        ?.optString("title")
                        .orEmpty()
                        .playlistName(160)
                        .ifBlank { "Chapitre " + (i + 1) }
                Chapter(title, start, end)
            }
            .sortedBy { it.start }
    val fields = mutableMapOf<String, String>()
    fun tags(input: JSONObject?) {
        if (input == null) return
        for (key in input.keys()) {
            val field = key.lowercase(Locale.ROOT)
            if (field.startsWith("replaygain_")) fields.putIfAbsent(field, input.optString(key))
        }
    }
    tags(data.optJSONObject("format")?.optJSONObject("tags"))
    val streams = data.optJSONArray("streams")
    if (streams != null)
        for (i in 0 until streams.length()) tags(streams.optJSONObject(i)?.optJSONObject("tags"))
    fun number(field: String) =
        fields["replaygain_$field"]
            ?.trim()
            ?.substringBefore(' ')
            ?.replace(',', '.')
            ?.toDoubleOrNull()
            ?.takeIf { it.isFinite() }
    fun peak(field: String) = number(field)?.takeIf { it > 0 }?.let { 20 * log10(it) }
    return PlaybackMetadata(
        records,
        PlaybackLevel(
            peak = peak("track_peak"),
            trackGain = number("track_gain"),
            albumGain = number("album_gain"),
            albumPeak = peak("album_peak"),
        ),
    )
}

private val volumeLine = Regex("""(mean|max)_volume:\s*(-?\d+(?:\.\d+)?)\s*dB""")

internal fun parseVolume(lines: List<String>): PlaybackLevel {
    val values =
        lines
            .mapNotNull { line ->
                val match = volumeLine.find(line) ?: return@mapNotNull null
                val value =
                    match.groupValues[2].toDoubleOrNull()?.takeIf { it in -150.0..0.0 }
                        ?: return@mapNotNull null
                match.groupValues[1] to value
            }
            .toMap()
    return PlaybackLevel(mean = values["mean"], peak = values["max"])
}

// Common ISO 639-2 bibliographic aliases, plus the terminology codes supplied by Android.
private val captionLanguages by lazy {
    buildMap {
        for (code in java.util.Locale.getISOLanguages()) {
            put(code, code)
            runCatching { java.util.Locale.forLanguageTag(code).isO3Language }
                .getOrNull()
                ?.takeIf { it.isNotBlank() }
                ?.let { put(it, code) }
        }
        putAll(
            mapOf(
                "fre" to "fr",
                "ger" to "de",
                "dut" to "nl",
                "rum" to "ro",
                "chi" to "zh",
                "gre" to "el",
                "per" to "fa",
                "cze" to "cs",
                "wel" to "cy",
                "slo" to "sk",
            )
        )
    }
}

private fun languageTag(code: String): String? {
    val normalized = code.replace('_', '-')
    val locale = java.util.Locale.forLanguageTag(normalized)
    val language = captionLanguages[locale.language] ?: return null
    val suffix = listOf(locale.script, locale.country).filter { it.isNotBlank() }
    return (listOf(language) + suffix).joinToString("-")
}

internal fun sidecarLanguage(name: String): String =
    name
        .substringBeforeLast('.')
        .split('.')
        .drop(1)
        .asReversed()
        .firstNotNullOfOrNull(::languageTag)
        .orEmpty()

internal fun languageMatches(wanted: String, actual: String?): Boolean {
    if (actual.isNullOrBlank()) return false
    val a = languageTag(wanted) ?: return wanted.equals(actual, true)
    val b = languageTag(actual) ?: return false
    return a.substringBefore('-') == b.substringBefore('-')
}

internal fun captionExcerpt(text: String, query: String): String {
    val line = text.playlistName(4000)
    if (line.length <= 240) return line
    val normalized = line.searchKey()
    val index =
        Regex("""[\p{L}\p{N}]+""")
            .findAll(query.searchKey())
            .take(10)
            .map { normalized.indexOf(it.value) }
            .filter { it >= 0 }
            .minOrNull() ?: 0
    val start = (index - 72).coerceIn(0, line.length - 238)
    val end = start + 238
    val excerpt = line.substring(start, end).trim { it.isSurrogate() || it.isWhitespace() }
    return (if (start > 0) "…" else "") + excerpt + if (end < line.length) "…" else ""
}

internal data class Caption(val start: Long, val end: Long, val text: String)

private val cueStamp = Regex("""(?:(\d{1,3}):)?([0-5]\d):([0-5]\d)[.,](\d{3})""")
private val cueTags = Regex("""<[^>]{0,240}>""")

private fun timeCode(input: String): Long? {
    val parts = cueStamp.matchEntire(input)?.groupValues ?: return null
    return (parts[1].toLongOrNull() ?: 0L) * 3_600_000 +
        parts[2].toLong() * 60_000 +
        parts[3].toLong() * 1000 +
        parts[4].toLong()
}

/** Only plain text is retained. No styling, embedded files, scripts or external requests. */
internal fun parseCaptions(text: String): List<Caption> {
    require(text.length <= MAX_ARCHIVE_BYTES)
    val cues = mutableListOf<Caption>()
    val lines = text.removePrefix("\uFEFF").lineSequence().iterator()
    while (lines.hasNext()) {
        val line = lines.next().trim()
        if (line.startsWith("NOTE ") || line == "NOTE" || line == "STYLE" || line == "REGION") {
            while (lines.hasNext() && lines.next().isNotBlank()) {}
            continue
        }
        if ("-->" !in line) continue
        val start = timeCode(line.substringBefore("-->").trim()) ?: continue
        val end = timeCode(line.substringAfter("-->").trim().substringBefore(' ')) ?: continue
        if (start >= end) continue
        val content =
            buildString {
                    while (lines.hasNext()) {
                        val value = lines.next().trim()
                        if (value.isEmpty()) break
                        if (length < 4000) {
                            if (isNotEmpty()) append('\n')
                            append(value.take(4000 - length))
                        }
                    }
                }
                .replace(cueTags, "")
                .replace("&nbsp;", " ")
                .replace("&lt;", "<")
                .replace("&gt;", ">")
                .replace("&amp;", "&")
                .replace("&quot;", "\"")
                .trim()
        if (content.isNotBlank()) cues.add(Caption(start, end, content))
        require(cues.size <= 100_000)
    }
    if (cues.isEmpty())
        throw KavaError("Aucun sous-titre lisible. Choisis un fichier SRT ou VTT en UTF-8.")
    return cues.sortedBy { it.start }
}

internal fun List<Caption>.nearestCaption(time: Long, offset: Long): Int {
    val position = time - offset
    var left = 0
    var right = size
    while (left < right) {
        val mid = (left + right) ushr 1
        if (this[mid].start <= position) left = mid + 1 else right = mid
    }
    return (left - 1).coerceAtLeast(0)
}

internal fun List<Caption>.textAt(time: Long, offset: Long): String {
    val position = time - offset
    if (isEmpty() || position < first().start) return ""
    val left = nearestCaption(time, offset) + 1
    return (maxOf(0, left - 8) until left)
        .mapNotNull { i -> this[i].takeIf { position < it.end }?.text }
        .joinToString("\n")
}

internal fun formatPosition(ms: Long): String =
    duration(ms / 1000) + if (ms % 1000 == 0L) "" else "." + (ms % 1000).toString().padStart(3, '0')

internal fun parsePosition(text: String): Long? {
    val fields = text.trim().replace(',', '.').split(':')
    if (fields.size !in 1..3) return null
    val seconds =
        fields.last().toDoubleOrNull()?.takeIf {
            it.isFinite() && it >= 0 && (fields.size == 1 || it < 60)
        } ?: return null
    val minutes =
        if (fields.size > 1)
            fields[fields.size - 2].toLongOrNull()?.takeIf {
                it in 0..525_600 && (fields.size < 3 || it < 60)
            } ?: return null
        else 0L
    val hours =
        if (fields.size > 2) fields.first().toLongOrNull()?.takeIf { it in 0..8760 } ?: return null
        else 0L
    return ((hours * 3600L + minutes * 60L + seconds) * 1000)
        .takeIf { it <= 31_536_000_000.0 }
        ?.roundToLong()
}

internal val Media.shareablePage: String?
    get() =
        Links.stable(url)?.takeUnless {
            Links.instagramStory(it) ||
                Links.instagramCollection(it) ||
                playlistIndex > 0 ||
                it.contains("private", true)
        }

private fun String.noteText(): String = lineSequence().joinToString("\n") { it.archiveText(4000) }

internal fun viewingNotes(
    media: Media,
    rows: List<Bookmark>,
    markdown: Boolean,
    addLink: Boolean,
): String = buildString {
    if (markdown) append("# ")
    appendLine(media.title.noteText())
    if (media.performer.isNotBlank()) appendLine(media.performer.noteText())
    if (addLink) media.shareablePage?.let { appendLine("\nSource · $it") }
    for (row in rows.filter { it.mediaId == media.id }.sortedBy { it.start }) {
        appendLine()
        if (markdown) append("## ")
        append(formatPosition(row.start))
        if (row.end > row.start) append(" – " + formatPosition(row.end))
        appendLine(" · " + row.name.noteText())
        if (row.note.isNotBlank()) appendLine(row.note.noteText())
    }
}
