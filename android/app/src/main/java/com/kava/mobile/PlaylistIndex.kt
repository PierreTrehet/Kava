package com.kava.mobile

internal enum class PlaylistScope(val label: String) {
    ALL("Toutes"),
    AUDIO("Audio"),
    VIDEO("Vidéos"),
    MIXED("Mixtes"),
}

internal enum class PlaylistSort(val label: String, val short: String) {
    RECENT("Modifiées récemment", "Récentes"),
    NAME("Nom de A à Z", "Nom de A à Z"),
    SIZE("Nombre de titres", "Nb de titres"),
    DURATION("Durée totale", "Durée"),
}

private val spaces = Regex("\\s+")

private fun String.words() = searchKey().trim().split(spaces).filter { it.isNotEmpty() }

private fun Media.matches(words: List<String>): Boolean {
    if (words.isEmpty()) return true
    val key = "$title $creator $fileName".searchKey()
    return words.all(key::contains)
}

internal fun countLabel(count: Int, one: String, many: String = one + "s") =
    "$count " + if (count == 1) one else many

/** Display classification includes known transfers. Never guess the type of an unlinked file. */
internal class PlaylistSummary(val list: Playlist, val entries: List<Media>, val missing: Int) {
    val nameKey = list.name.trim().searchKey()
    val initial = nameKey.firstOrNull()?.takeIf { it in 'a'..'z' }?.uppercaseChar() ?: '#'
    val playable = entries.filter { it.ready && it.uri != null }
    val seconds = playable.sumOf { it.seconds.coerceAtLeast(0) }
    val size = entries.size + missing
    private val audio = entries.count { it.kind == Kind.AUDIO }
    private val video = entries.size - audio
    val mixed = audio > 0 && video > 0
    val scope =
        when {
            missing > 0 || size == 0 -> null
            mixed -> PlaylistScope.MIXED
            video > 0 -> PlaylistScope.VIDEO
            else -> PlaylistScope.AUDIO
        }

    val detail =
        when {
            missing > 0 -> countLabel(size, "titre") + " · $missing à retrouver"
            size == 0 -> "Vide"
            else -> {
                val kinds =
                    when {
                        mixed -> countLabel(audio, "audio") + " · " + countLabel(video, "vidéo")
                        video > 0 -> countLabel(video, "vidéo")
                        else -> countLabel(audio, "piste audio", "pistes audio")
                    }
                val pending = entries.size - playable.size
                kinds +
                    when {
                        pending > 0 -> " · $pending en attente"
                        seconds > 0 -> " · " + duration(seconds)
                        else -> ""
                    }
            }
        }
}

internal data class PlaylistHit(val summary: PlaylistSummary, val match: Media? = null)

internal data class PlaylistBrowse(
    val query: String = "",
    val scope: PlaylistScope = PlaylistScope.ALL,
    val sort: PlaylistSort = PlaylistSort.RECENT,
) {
    fun applyTo(lists: List<PlaylistSummary>): List<PlaylistHit> {
        val words = query.words()
        val byName =
            compareBy<PlaylistSummary> { it.initial == '#' }
                .thenBy { it.nameKey }
                .thenBy { it.list.name }
                .thenBy { it.list.id }
        val byValue =
            when (sort) {
                PlaylistSort.NAME -> byName
                PlaylistSort.RECENT ->
                    compareByDescending<PlaylistSummary> { it.list.modifiedAt }.then(byName)
                PlaylistSort.SIZE -> compareByDescending<PlaylistSummary> { it.size }.then(byName)
                PlaylistSort.DURATION ->
                    compareByDescending<PlaylistSummary> { it.seconds }.then(byName)
            }
        val order = compareByDescending<PlaylistSummary> { it.list.pinned }.then(byValue)
        return lists
            .mapNotNull { row ->
                if (scope != PlaylistScope.ALL && row.scope != scope) return@mapNotNull null
                val unmatched = words.filterNot(row.nameKey::contains)
                if (unmatched.isEmpty()) return@mapNotNull PlaylistHit(row)
                val track =
                    row.entries.firstOrNull { it.matches(unmatched) } ?: return@mapNotNull null
                PlaylistHit(row, track)
            }
            .sortedWith(compareBy(order) { it.summary })
    }
}

/** Pinned rows appear once above the alphabetical run. There are no letter header rows. */
internal fun playlistLetters(hits: List<PlaylistHit>): List<LetterSection> = buildList {
    var i = hits.indexOfFirst { !it.summary.list.pinned }
    while (i in hits.indices) {
        val first = i
        val letter = hits[i].summary.initial
        while (i < hits.size && hits[i].summary.initial == letter) i++
        add(LetterSection(letter, first, i - first, first))
    }
}

internal data class TrackFilter(val query: String = "", val kind: Kind? = null) {
    val active
        get() = kind != null || query.isNotBlank()

    fun applyTo(tracks: List<Media>): TrackResults {
        val words = query.words()
        val hits = if (words.isEmpty()) tracks else tracks.filter { it.matches(words) }
        val visible = if (kind == null) hits else hits.filter { it.kind == kind }
        return TrackResults(visible, hits.count { it.kind == Kind.AUDIO }, hits.size, !active)
    }
}

internal class TrackResults(
    val visible: List<Media>,
    val audio: Int,
    val total: Int,
    val canReorder: Boolean,
) {
    val playable = visible.filter { it.ready && it.uri != null }
    val seconds = playable.sumOf { it.seconds.coerceAtLeast(0) }
    val video
        get() = total - audio
}
