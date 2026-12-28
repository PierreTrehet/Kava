package com.kava.mobile

import java.security.MessageDigest
import java.util.Base64

internal data class CarRow(val id: String, val title: String, val media: Media? = null)

internal data class CarQueue(
    val items: List<Media>,
    val index: Int,
    val position: Long,
    val playlist: String?,
)

internal fun List<CarRow>.carPage(page: Int, size: Int): List<CarRow> {
    if (page < 0 || size <= 0) return emptyList()
    val offset = page.toLong() * size
    if (offset >= this.size) return emptyList()
    return subList(offset.toInt(), (offset + size).coerceAtMost(this.size.toLong()).toInt())
}

/**
 * A short, audio-only reading list. No source address, path, remote ticket or transfer is exposed.
 */
internal class CarCatalog(items: List<Media>, lists: List<Playlist>, members: List<Member>) {
    companion object {
        const val ROOT = "kava-root"
        const val FAVORITES = "kava-favorites"
        const val PLAYLISTS = "kava-playlists"
        const val RESUME = "kava-resume"
        const val LIMIT = 60
        private val spaces = Regex("\\s+")
    }

    private val roots =
        listOf(
            CarRow(FAVORITES, "Favoris"),
            CarRow(PLAYLISTS, "Playlists"),
            CarRow(RESUME, "Reprendre"),
        )
    private val groups = linkedMapOf<String, List<CarRow>>()
    private val playlistIds = mutableMapOf<String, String>()
    private val playable = mutableMapOf<String, CarRow>()

    init {
        val audio =
            items
                .asSequence()
                .filter {
                    it.kind == Kind.AUDIO &&
                        it.availableLocally &&
                        it.uri?.startsWith("content://") == true
                }
                .map { it.withReadableTags() }
                .toList()
        val byId = audio.associateBy { it.id }
        val digest = MessageDigest.getInstance("SHA-256")
        val encoder = Base64.getUrlEncoder().withoutPadding()
        fun key(id: String) = encoder.encodeToString(digest.digest(id.encodeToByteArray()))
        fun tracks(group: String, media: List<Media>) {
            groups[group] =
                media.take(LIMIT).map {
                    val row = CarRow(group + "/" + key(it.id), it.title, it)
                    playable[row.id] = row
                    row
                }
        }
        groups[ROOT] = roots
        tracks(FAVORITES, audio.filter { it.favorite }.sortedByDescending { it.lastPlayed })
        tracks(
            RESUME,
            audio
                .filter {
                    !it.finished &&
                        !it.resumeHidden &&
                        it.position > 0 &&
                        it.playbackCategory in
                            setOf(PlaybackCategory.SPOKEN, PlaybackCategory.COURSE)
                }
                .sortedByDescending { it.lastPlayed },
        )
        val rows = members.groupBy { it.playlistId }
        val ordered =
            lists.sortedWith(
                compareByDescending<Playlist> { it.pinned }.thenByDescending { it.modifiedAt }
            )
        val playlists = mutableListOf<CarRow>()
        for (list in ordered) {
            val entries =
                if (list.rule.isBlank()) playlistEntries(list, rows[list.id].orEmpty(), byId)
                else viewTracks(list.rule, audio, members)
            if (entries.isEmpty()) continue
            val id = "kava-list-" + key(list.id)
            playlists += CarRow(id, list.name)
            playlistIds[id] = list.id
            tracks(id, entries)
            if (playlists.size == LIMIT) break
        }
        groups[PLAYLISTS] = playlists
    }

    fun children(id: String): List<CarRow> = groups[id].orEmpty()

    fun item(id: String): CarRow? =
        when (id) {
            ROOT -> CarRow(ROOT, "Kava")
            else ->
                playable[id]
                    ?: roots.find { it.id == id }
                    ?: groups[PLAYLISTS]?.find { it.id == id }
        }

    fun queue(id: String): CarQueue? {
        val item = playable[id]?.media ?: return null
        val group = id.substringBefore('/')
        val entries = children(group)
        val index = entries.indexOfFirst { it.id == id }
        if (index == -1) return null
        val resume =
            if (
                item.finished ||
                    item.resumeHidden ||
                    item.playbackCategory == PlaybackCategory.MUSIC
            )
                0L
            else item.position.coerceAtLeast(0)
        return CarQueue(entries.mapNotNull { it.media }, index, resume, playlistIds[group])
    }

    fun search(text: String): List<CarRow> {
        val words = text.take(160).searchKey().trim().split(spaces).filter { it.isNotEmpty() }
        if (words.isEmpty()) return children(RESUME).ifEmpty { children(FAVORITES) }
        val names = groups[PLAYLISTS].orEmpty().associate { it.id to it.title }
        return groups
            .asSequence()
            .flatMap { (folder, rows) ->
                val playlist = names[folder].orEmpty()
                rows.asSequence().filter { row ->
                    val media = row.media ?: return@filter false
                    val label =
                        (playlist + " " + row.title + " " + media.performer + " " + media.album)
                            .searchKey()
                    words.all(label::contains)
                }
            }
            .distinctBy { it.media?.id }
            .take(LIMIT)
            .toList()
    }
}
