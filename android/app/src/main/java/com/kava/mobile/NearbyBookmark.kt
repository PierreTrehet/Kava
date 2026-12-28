package com.kava.mobile

import androidx.room.withTransaction

internal data class NearbyBookmark(val millis: Long, val updatedAt: Long)

internal fun NearbyItem.verifiedCopy(ref: NearbyRef, row: Media): Boolean =
    ref.local == row.id && ref.version == version && row.kind == kind && !row.missing &&
        row.availableLocally && row.size == size && nearbyDigest.matches(ref.digest) &&
        row.fileDigest == ref.digest

private fun NearbyItem.streamBookmark(local: NearbyLocal): NearbyBookmark? {
    val millis = local.playback[playbackId]?.toLongOrNull()?.takeIf { it >= 0 } ?: return null
    return NearbyBookmark(millis, local.playback["${playbackId}|date"]?.toLongOrNull() ?: 0)
}

// The phone has one clock for its own streamed and downloaded editions.
// An intentional replay at 0 is just as meaningful as a forward seek.
internal fun NearbyItem.phoneBookmark(local: NearbyLocal, row: Media?): NearbyBookmark? {
    val stream = streamBookmark(local)
    if (row == null) return stream
    if (stream != null && stream.updatedAt > row.lastPlayed &&
        local.refs[id]?.let { verifiedCopy(it, row) } == true
    ) return stream
    return NearbyBookmark(row.position, row.lastPlayed)
}

// An offer can point at the same bytes as an ongoing shared edition. It
// must not overwrite that edition's position. Ignore obsolete references.
internal fun NearbyItem.bookmarkDestination(state: NearbyLocal, catalog: NearbyCatalog): NearbyRef? {
    val ref = state.refs[id]?.takeIf { it.version == version && it.digest.isNotEmpty() } ?: return null
    if (catalog.items[id]?.version != version) return null
    return ref.takeUnless {
        state.refs.any { (other, alias) ->
            other != id && alias.local == ref.local && alias.digest == ref.digest &&
                catalog.items[other]?.let { it.shared && it.version == alias.version } == true
        }
    }
}

private fun NearbyUi.separatePositions(card: NearbyItem): Boolean =
    card.id in ambiguousIds || !card.shared && card.bookmarkDestination(local, catalog) == null

internal fun NearbyUi.remoteBookmark(card: NearbyItem): NearbyBookmark? {
    val copy = matches[card.id]?.takeIf { it.availableLocally && !separatePositions(card) }
    return card.phoneBookmark(local, copy)
}

internal fun NearbyUi.localPlayback(card: NearbyItem): Media? {
    val copy = matches[card.id]?.takeIf { it.availableLocally } ?: return null
    if (separatePositions(card)) return copy
    return copy.copy(position = card.phoneBookmark(local, copy)?.millis ?: copy.position)
}

// Only the published, digest-checked MediaStore copy may inherit this bookmark.
// The profile can advance before or after publication. Both paths recheck Room
// in a transaction and keep the time of playback, never the time of the copy.
internal suspend fun KavaDatabase.adoptNearbyBookmark(
    item: NearbyItem, state: NearbyLocal, catalog: NearbyCatalog,
) {
    if (item.kind != Kind.VIDEO && item.seconds < 600) return
    val stream = item.streamBookmark(state) ?: return
    val ref = item.bookmarkDestination(state, catalog) ?: return
    withTransaction {
        val dao = catalog()
        val row = dao.get(ref.local) ?: return@withTransaction
        if (item.verifiedCopy(ref, row) && stream.updatedAt > row.lastPlayed)
            dao.remember(row.id, stream.millis, stream.updatedAt)
    }
}
