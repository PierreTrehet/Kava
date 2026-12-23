package com.kava.mobile

import androidx.room.withTransaction

/** Keep only an opaque identifier in the portable playlist, never a URL or a token. */
internal fun playlistSourceKey(url: String) = Links.collectionKey(url).encodeToByteArray().sha256()

internal fun String.playlistName(limit: Int = 80): String =
    replace(Regex("""[\p{Cc}\s]+"""), " ").trim().take(limit).trimEnd {
        it.isHighSurrogate() || it.isWhitespace()
    }

internal fun Preview.defaultPlaylist(lists: List<Playlist>): Playlist? {
    if (!playlist || sourceKey.isEmpty()) return null
    return Playlist(name = title.playlistName().ifBlank { "Playlist" }, sourceKey = sourceKey)
        .destination(lists)
}

/** A renamed list keeps its identity. An unrelated homonym must stay untouched. */
private fun Playlist.destination(lists: List<Playlist>): Playlist {
    require(sourceKey.isNotEmpty())
    lists
        .firstOrNull { it.sourceKey == sourceKey }
        ?.let {
            return it
        }
    val used = lists.mapTo(hashSetOf()) { it.name.lowercase() }
    var unique = name
    var n = 2
    while (unique.lowercase() in used) {
        val suffix = " (" + n++ + ")"
        unique = name.playlistName(80 - suffix.length) + suffix
    }
    return if (unique == name) this else copy(name = unique)
}

private fun Media.queueKey(): String {
    val link = if (playlistIndex > 0) Links.collectionKey(url) else Links.key(url)
    return listOf(link, playlistIndex, kind, quality, audioExt, videoTrack, audioTrack)
        .joinToString("\u0000")
}

/** Create the playlist, its ordered membership and queued transfers in a single transaction. */
internal suspend fun KavaDatabase.queueDownload(
    items: List<Candidate>,
    choice: DownloadChoice,
    folder: String = "",
    playlist: Playlist? = null,
    create: Boolean = false,
    stream: Media? = null,
    automatic: Boolean = false,
): Int = withTransaction {
    require(items.isNotEmpty())
    val dao = catalog()
    val lists = if (automatic) dao.allPlaylists() else emptyList()
    val target = if (automatic) requireNotNull(playlist).destination(lists) else playlist
    val current = if (automatic) dao.members(requireNotNull(target).id) else emptyList()
    val present = current.mapTo(hashSetOf()) { it.downloadKey }
    if (automatic)
        dao.waitingMembers()
            .filter { it.playlistId == target?.id }
            .mapTo(present) { it.downloadKey }
    val known = dao.pending().associateBy { it.queueKey() }.toMutableMap()
    val now = System.currentTimeMillis()
    val subfolder = safeName(folder, 80)
    val pending = mutableListOf<Media>()
    val additions = mutableListOf<Member>()
    for ((offset, item) in items.withIndex()) {
        require(Links.normalize(item.url) != null)
        val media = stream ?: Media.queued(item, choice, subfolder, now)
        val key = media.queueKey()
        val fingerprint = if (automatic) key.encodeToByteArray().sha256() else ""
        if (automatic && !present.add(fingerprint)) continue
        val existing = known.putIfAbsent(key, media)
        if (existing == null) pending.add(media) else if (!automatic) continue
        if (target != null) {
            val rank =
                if (automatic && !target.manualOrder && item.index > 0) item.index.toLong()
                else now + offset
            additions.add(Member(target.id, (existing ?: media).id, rank, fingerprint))
        }
    }
    if (pending.isEmpty() && !automatic) throw KavaError("Ces titres sont déjà dans la file.")
    if (target != null && (create || automatic && lists.none { it.id == target.id }))
        dao.create(target)
    if (pending.isNotEmpty()) dao.insert(pending)
    if (additions.isNotEmpty()) dao.addMembers(additions)
    pending.size
}
