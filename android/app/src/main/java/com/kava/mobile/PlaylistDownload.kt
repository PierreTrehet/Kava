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
    return Playlist(name = title.playlistName().ifBlank { "Playlist" }, sourceKey = sourceKey, sourceUrl = sourceUrl)
        .destination(lists)
}

/** A renamed list keeps its identity. An unrelated homonym must stay untouched. */
internal fun Playlist.destination(lists: List<Playlist>): Playlist {
    require(sourceKey.isNotEmpty())
    lists
        .firstOrNull { it.sourceKey == sourceKey }
        ?.let {
            return if (it.sourceUrl.isEmpty() && sourceUrl.isNotEmpty()) it.copy(sourceUrl = sourceUrl) else it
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

internal data class CollectionReview(
    val present: Set<Int>, val additions: Set<Int>, val absent: List<Media>, val complete: Boolean,
)

/** Only a finished overview can say a previously selected part was absent from the response. */
internal fun Preview.collectionReview(
    list: Playlist,
    kind: Kind,
    rows: List<Media>,
    members: List<Member>,
): CollectionReview {
    val membership = members.asSequence().filter { it.playlistId == list.id }.associateBy { it.mediaId }
    val retained = rows.filter { it.kind == kind && it.id in membership }
    val known = retained.mapNotNull { row -> row.identity?.let { it to row } }
        .toMap().toMutableMap().apply { matchReorderedParts(selectable, kind) }
    val present = mutableSetOf<Int>()
    val additions = mutableSetOf<Int>()
    val seen = hashSetOf<MediaIdentity>()
    for (candidate in selectable) {
        val id = candidate.identity(kind)
        val row = id?.let { known[it] }
        if (row != null) {
            row.identity?.let(seen::add)
            present += candidate.index
        } else additions += candidate.index
    }
    val absent = if (hasMore) emptyList() else retained.filter { row ->
        !membership[row.id]?.downloadKey.isNullOrBlank() && row.identity?.let { it !in seen } == true
    }
    return CollectionReview(present, additions, absent, !hasMore)
}

internal fun Media.queueKey(): String {
    val source = identity
    val link = source?.page ?: if (playlistIndex > 0) Links.collectionKey(url) else Links.key(url)
    val entry = when {
        source == null -> sourcePart.ifBlank { playlistIndex.toString() }
        source.position > 0 -> source.part + "/" + source.position
        else -> source.part.ifBlank { "0" }
    }
    return listOf(link, entry, kind, quality, audioExt, videoTrack, audioTrack)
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
    newEdition: Boolean = false,
    freeBytes: Long = -1L,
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
    val all = dao.allMedia()
    val known = all.filter { !it.ready }.associateBy { it.queueKey() }.toMutableMap()
    val library = reusableCopies(all.filter { it.ready }).apply { matchReorderedParts(items, choice.kind) }
    val inProgress = all.asSequence().filterNot { it.ready }.mapNotNull { row ->
        row.identity?.let { it to row }
    }.toMap().toMutableMap()
    val required = mutableListOf<Candidate>()
    var promoted = 0
    val now = System.currentTimeMillis()
    val subfolder = safeName(folder, 80)
    val pending = mutableListOf<Media>()
    val additions = mutableListOf<Member>()
    for ((offset, item) in items.withIndex()) {
        require(Links.normalize(item.url) != null)
        val prepared = stream ?: Media.queued(item, choice, subfolder, now)
        val incoming = if (item.sourcePart.isHtml5Key) {
            val page = Links.stable(item.url) ?: throw KavaError(TEMPORARY_LINK)
            prepared.copy(url = page)
        } else prepared
        val key = incoming.queueKey()
        val fingerprint = if (automatic) key.encodeToByteArray().sha256() else ""
        val identity = incoming.identity
        val copy = if (newEdition || identity == null) null else library[identity]?.let { stored ->
            if (stored.identity == identity && (!item.sourcePart.isHtml5Key || stored.playlistIndex == item.playlistIndex)) stored
            else {
                // A content-bound player or a verified permutation of distinct extractor IDs
                // retains the original card. Refresh its position before promotion.
                val moved = stored.copy(playlistIndex = item.playlistIndex)
                if (moved.identity != identity) throw KavaError("La collection a changé. Réessaie.")
                dao.update(moved)
                library[identity] = moved
                moved
            }
        }
        val link = copy?.takeIf { it.savedLink && it.onlineOnly }
        if (automatic && !present.add(fingerprint) && link == null && !newEdition) continue
        val media = link?.forDownload(incoming) ?: incoming
        val underway = if (newEdition || identity == null) null else inProgress[identity]
        val existing = copy?.takeIf { it.availableLocally } ?: underway ?: known.putIfAbsent(key, media)
        if (existing == null) {
            if (identity != null) inProgress[identity] = media
            required += item
        }
        when {
            existing != null -> if (target == null) continue
            link != null -> {
                dao.update(media)
                library.remove(identity)
                promoted++
            }
            else -> pending.add(media)
        }
        if (target != null) {
            val rank =
                if (automatic && !target.manualOrder && item.index > 0) item.index.toLong()
                else now + offset
            additions.add(Member(target.id, (existing ?: media).id, rank, fingerprint))
        }
    }
    if (estimateTransfer(required).insufficient(freeBytes))
        throw KavaError("Espace insuffisant. Réduis la qualité ou la sélection.")
    if (pending.isEmpty() && promoted == 0 && !automatic && additions.isEmpty())
        throw KavaError("Ces titres sont déjà dans la file ou la bibliothèque.")
    if (target != null && (create || automatic && lists.none { it.id == target.id }))
        dao.create(target)
    else if (target != null && automatic && target.sourceUrl.isNotBlank())
        dao.linkPlaylist(target.id, target.sourceUrl)
    if (pending.isNotEmpty()) dao.insert(pending)
    if (additions.isNotEmpty()) dao.addMembers(additions)
    pending.size + promoted
}
