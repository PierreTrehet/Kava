package com.kava.mobile

private val western by lazy { charset("windows-1252") }

// MediaMetadataRetriever can return a UTF-8 ID3 value interpreted as Windows-1252.
// Correct only a lossless round trip. Mixed encodings and genuine Unicode stay intact.
private fun String.readableTag(): String {
    if (none { it in "ÂÃÄÅâð" }) return this
    val decoded = toByteArray(western).toString(Charsets.UTF_8)
    if (decoded.any { it == '\uFFFD' || it.isISOControl() }) return this
    return if (decoded.toByteArray(Charsets.UTF_8).toString(western) == this) decoded else this
}

// Interpret both new and already imported tags without changing the stored file identity.
internal fun Media.withReadableTags(): Media {
    if (!imported && customTitle.isEmpty() && customArtist.isEmpty()) return this
    val label = customTitle.ifBlank {
        if (imported) title.readableTag().takeUnless { it != title && title == fileName.substringBeforeLast('.') } ?: title
        else title
    }
    val uploader = if (imported) creator.readableTag() else creator
    val performer = customArtist.ifBlank { if (imported) artist.readableTag() else artist }
    return if (label == title && uploader == creator && performer == artist) this
    else copy(title = label, creator = uploader, artist = performer)
}

internal enum class Order(val label: String) {
    NEW("Ajouts récents"),
    LAST("Dernières lectures"),
    TITLE("Titre"),
    ARTIST("Artiste"),
    SIZE("Taille");

    val alphabetical
        get() = this == TITLE || this == ARTIST
}

internal data class LibraryFilter(
    val order: Order,
    val kind: Kind? = null,
    val favorites: Boolean = false,
    val query: String = "",
    val folder: String = "",
    val source: String = "",
    val format: String = "",
    val playlist: Set<String>? = null,
    val labels: Set<String> = emptySet(),
    val mode: Availability = Availability.ANY,
    val minimumSeconds: Long = 0,
    val started: Boolean = false,
    val unclassified: Boolean = false,
    val classifiedIds: Set<String> = emptySet(),
) {
    val filtered
        get() =
            query.isNotBlank() ||
                source.isNotEmpty() ||
                folder.isNotEmpty() ||
                format.isNotEmpty() ||
                playlist != null || labels.isNotEmpty() || mode != Availability.ANY ||
                minimumSeconds > 0 || started || unclassified ||
                favorites ||
                kind != null

    fun applyTo(media: List<Media>): LibraryIndex {
        val words = query.searchKey().trim().split(Regex("\\s+")).filter { it.isNotEmpty() }
        val matches =
            media.filter { m ->
                (kind == null || kind == m.kind) &&
                    (!favorites || m.favorite) &&
                    (playlist == null || m.id in playlist) &&
                    (labels.isEmpty() || m.labels.containsAll(labels)) &&
                    mode.accepts(m) && (minimumSeconds <= 0 || m.seconds > minimumSeconds) &&
                    (!started || m.position > 0 && !m.finished) &&
                    (!unclassified || m.id !in classifiedIds) &&
                    (source.isEmpty() || m.source == source) &&
                    (folder.isEmpty() || m.folder == folder) &&
                    (format.isEmpty() || m.format == format) &&
                    (words.isEmpty() ||
                        run {
                            val key =
                                m.searchableText()
                            words.all(key::contains)
                        })
            }
        return when (order) {
            Order.NEW -> LibraryIndex(matches)
            Order.LAST -> LibraryIndex(matches.sortedByDescending { it.lastPlayed })
            Order.TITLE,
            Order.ARTIST -> alphabetize(matches, byArtist = order == Order.ARTIST)
            Order.SIZE -> LibraryIndex(matches.sortedByDescending { it.size })
        }
    }
}

/** Every section starts on its own full-width grid line, including in mosaic view. */
internal data class LetterSection(
    val letter: Char,
    val first: Int,
    val count: Int,
    val header: Int,
)

internal data class LibraryIndex(
    val items: List<Media>,
    val sections: List<LetterSection> = emptyList(),
)

private class Entry(val media: Media, byArtist: Boolean) {
    private val names = media.orderKeys()
    val primary = if (byArtist) names.second else names.first
    val secondary = if (byArtist) names.first else names.second
    val letter = primary.firstOrNull()?.takeIf { it in 'a'..'z' }?.uppercaseChar() ?: '#'
}

/** Normalize each field once, then index only the rows that survived search and filters. */
internal fun alphabetize(matches: List<Media>, byArtist: Boolean): LibraryIndex {
    val entries =
        matches
            .map { Entry(it, byArtist) }
            .sortedWith(
                compareBy<Entry> { it.letter == '#' }.thenBy { it.primary }.thenBy { it.secondary }
            )
    val sections = mutableListOf<LetterSection>()
    var start = 0
    while (start < entries.size) {
        val letter = entries[start].letter
        var end = start + 1
        while (end < entries.size && entries[end].letter == letter) end++
        sections += LetterSection(letter, start, end - start, start + sections.size)
        start = end
    }
    return LibraryIndex(entries.map { it.media }, sections)
}

internal fun List<LetterSection>.atGridItem(index: Int): LetterSection =
    lastOrNull { it.header <= index } ?: first()

internal fun letterAt(y: Float, height: Int, count: Int): Int =
    (y * count / height.coerceAtLeast(1)).toInt().coerceIn(0, count - 1)
