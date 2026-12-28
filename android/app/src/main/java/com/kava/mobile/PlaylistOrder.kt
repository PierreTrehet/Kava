package com.kava.mobile

import androidx.room.withTransaction

// A year, an ordinal such as "7ème", or a number buried in a title is not a track.
private val trackPrefix =
    Regex(
        """^\s*(?:#\s*|(?:piste|track)\s+)?(?:\[([0-9]{1,3})]|\(([0-9]{1,3})\)|([0-9]{1,3})(?=$|[\s._\-–—:]))""",
        RegexOption.IGNORE_CASE,
    )

internal fun taggedTrackNumber(value: String?): Int =
    value?.substringBefore('/')?.trim()?.toIntOrNull()?.takeIf { it in 1..9999 } ?: 0

internal fun trackNumber(tag: Int, title: String, fileName: String): Int? {
    if (tag > 0) return tag
    fun prefix(value: String) =
        trackPrefix
            .find(value)
            ?.groupValues
            ?.drop(1)
            ?.firstOrNull { it.isNotEmpty() }
            ?.toIntOrNull()
            ?.takeIf { it > 0 }
    return prefix(title) ?: prefix(fileName.substringBeforeLast('.'))
}

/** Stable numeric ordering of the numbered slots only. */
internal fun <T> orderedTracks(rows: List<T>, manual: Boolean, number: (T) -> Int?): List<T> {
    if (manual || rows.size < 2) return rows
    val indexed = rows.mapIndexedNotNull { i, item -> number(item)?.let { i to it } }
    if (
        indexed.size < 2 ||
            indexed.indices.drop(1).all { indexed[it - 1].second <= indexed[it].second }
    )
        return rows
    val result = rows.toMutableList()
    indexed
        .sortedBy { it.second }
        .forEachIndexed { i, pair -> result[indexed[i].first] = rows[pair.first] }
    return result
}

internal fun playlistEntries(
    list: Playlist,
    rows: List<Member>,
    media: Map<String, Media>,
): List<Media> =
    orderedTracks(rows.mapNotNull { media[it.mediaId] }, list.manualOrder) {
        trackNumber(it.trackNumber, it.title, it.fileName)?.let { number ->
            val disc = it.discNumber.coerceIn(1, 9999)
            (disc - 1) * 10000 + number
        }
    }

/** The dragged order is the one displayed, which may already be sorted by track number. */
internal suspend fun KavaDatabase.setPlaylistOrder(playlistId: String, ids: List<String>) =
    withTransaction {
        val dao = catalog()
        val current = dao.members(playlistId)
        if (current.size != ids.size || current.mapTo(hashSetOf()) { it.mediaId } != ids.toSet())
            throw KavaError("La playlist a changé. Réessaie le déplacement.")
        // Keep the exact gaps occupied by files that await access after a reinstall.
        val reserved =
            dao.waitingMembers()
                .filter { it.playlistId == playlistId }
                .mapTo(hashSetOf()) { it.rank }
        val previous = current.associate { it.mediaId to it.rank }
        var rank = 0L
        for (id in ids) {
            while (rank in reserved) rank++
            if (previous[id] != rank) dao.setRank(playlistId, id, rank)
            rank++
        }
        dao.setManualOrder(playlistId, true)
    }
