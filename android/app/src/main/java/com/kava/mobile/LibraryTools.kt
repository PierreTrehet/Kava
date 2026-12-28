package com.kava.mobile

import androidx.room.withTransaction
import org.json.JSONArray
import org.json.JSONObject

internal val Media.performer: String
    get() = artist.ifBlank { creator }
internal val Media.labels: Set<String>
    get() = decodeLabels(tags)

internal fun decodeLabels(tags: String): Set<String> {
    if (tags == "[]" || tags.isEmpty()) return emptySet()
    return runCatching {
            val values = JSONArray(tags)
            (0 until values.length())
                .map { values.getString(it).playlistName(60) }
                .filter(String::isNotEmpty)
                .toSortedSet()
        }
        .getOrDefault(emptySet())
}

internal enum class Availability(val label: String) {
    ANY("Tous"),
    LOCAL("Sur ce téléphone"),
    LINK("En ligne"),
    MISSING("À relier");

    fun accepts(media: Media) =
        when (this) {
            ANY -> true
            LOCAL -> media.availableLocally
            LINK -> media.onlineOnly
            MISSING -> media.missing
        }
}

/** A saved view stores filter intent only. Playback receives a new list of immutable items. */
internal fun LibraryFilter.encodeRule(playlistId: String?): String =
    JSONObject()
        .put("version", 1)
        .put("order", order.name)
        .put("kind", kind?.name.orEmpty())
        .put("favorites", favorites)
        .put("query", query.take(500))
        .put("folder", folder)
        .put("source", source)
        .put("format", format)
        .put("playlistId", playlistId.orEmpty())
        .put("labels", JSONArray(labels))
        .put("mode", mode.name)
        .put("minimumSeconds", minimumSeconds)
        .put("started", started)
        .put("unclassified", unclassified)
        .toString()

internal fun decodeRule(
    text: String,
    members: List<Member> = emptyList(),
): Pair<LibraryFilter, String?> {
    val rule = JSONObject(text)
    require(rule.getInt("version") == 1)
    val playlistId = rule.optString("playlistId").ifBlank { null }
    val unclassified = rule.optBoolean("unclassified")
    return LibraryFilter(
        order = Order.valueOf(rule.getString("order")),
        kind = rule.optString("kind").takeIf { it.isNotEmpty() }?.let { Kind.valueOf(it) },
        favorites = rule.optBoolean("favorites"),
        query = rule.optString("query").take(500),
        folder = rule.optString("folder").take(512),
        source = rule.optString("source").take(255),
        format = rule.optString("format").take(32),
        playlist =
            playlistId?.let { id ->
                members.filter { it.playlistId == id }.mapTo(hashSetOf()) { it.mediaId }
            },
        labels = decodeLabels(rule.optJSONArray("labels")?.toString().orEmpty()),
        mode = Availability.valueOf(rule.optString("mode", "ANY")),
        minimumSeconds = rule.optLong("minimumSeconds", 0).coerceAtLeast(0),
        started = rule.optBoolean("started"),
        unclassified = unclassified,
        classifiedIds = if (unclassified) members.mapTo(hashSetOf()) { it.mediaId } else emptySet(),
    ) to playlistId
}

internal fun viewTracks(rule: String, library: List<Media>, members: List<Member>): List<Media> =
    runCatching {
            val filter = decodeRule(rule, members).first
            filter
                .applyTo(
                    library
                        .filter { it.inLibrary }
                        .map { it.withReadableTags() }
                        .sortedByDescending { it.completed }
                )
                .items
        }
        .getOrDefault(emptyList())

internal fun mergePlaylists(
    first: List<Media>,
    second: List<Media>,
    alternate: Boolean,
): List<Media> {
    if (!alternate) return (first + second).distinctBy { it.id }
    val items = ArrayList<Media>(first.size + second.size)
    for (i in 0 until maxOf(first.size, second.size)) {
        first.getOrNull(i)?.let(items::add)
        second.getOrNull(i)?.let(items::add)
    }
    return items.distinctBy { it.id }
}

internal data class TimeMix(val items: List<Media>, val left: Long, val unknown: Int)

/** Whole tracks only. A bounded subset search favours older plays and exact fits. */
internal fun composeForTime(candidates: List<Media>, seconds: Long): TimeMix {
    val rows = candidates.filter { it.availableLocally }.distinctBy { it.id }
    val unknown = rows.count { it.seconds <= 0 }
    val sorted = rows.filter { it.seconds in 1..seconds }.sortedBy { it.lastPlayed }
    val budget = seconds.coerceIn(0, 24 * 3600).toInt()
    val choices = IntArray(budget + 1) { -1 }
    choices[0] = -2
    for ((index, media) in sorted.take(256).withIndex()) {
        if (media.seconds > budget) continue
        val length = media.seconds.toInt()
        for (time in budget downTo length) {
            if (choices[time] == -1 && choices[time - length] != -1) choices[time] = index
        }
        if (choices[budget] >= 0) break
    }
    val output = mutableListOf<Media>()
    var total = choices.indexOfLast { it != -1 }
    var left = seconds - total
    while (total > 0) {
        val row = sorted[choices[total]]
        output.add(row)
        total -= row.seconds.toInt()
    }
    output.reverse()
    for (row in sorted.drop(256)) if (row.seconds <= left) {
        output.add(row)
        left -= row.seconds
    }
    return TimeMix(output, left, unknown)
}

internal enum class Relation(val label: String) {
    IDENTICAL("Copies identiques"),
    VERSION("Versions de la même source"),
    TITLE("Titres similaires"),
    NONE("Différents"),
}

// A video and its audio track share an origin. Their download identities remain distinct.
internal val Media.origin: Triple<String, String, Int>?
    get() = identity?.let { Triple(it.page, it.part, it.position) }

internal fun compareMedia(a: Media, b: Media): Relation =
    when {
        a.availableLocally && b.availableLocally && a.fileDigest.isNotBlank() &&
            a.fileDigest == b.fileDigest -> Relation.IDENTICAL
        a.origin != null && a.origin == b.origin -> Relation.VERSION
        a.title.searchKey().trim() == b.title.searchKey().trim() -> Relation.TITLE
        else -> Relation.NONE
    }

internal data class Comparison(val first: Media, val other: Media, val relation: Relation)

/**
 * One representative per key keeps comparison linear even in a library full of identically named
 * files.
 */
internal fun compareLibrary(rows: List<Media>): List<Comparison> {
    val keys = mutableMapOf<String, Media>()
    val result = mutableListOf<Comparison>()
    for (row in rows) {
        val identity = row.origin
        val group =
            listOfNotNull(
                row.fileDigest.takeIf { row.availableLocally && it.isNotBlank() }?.let { "digest:$it" },
                identity?.let { "page:$it" },
                "title:" + row.title.searchKey().trim(),
            )
        val first = group.mapNotNull { keys.putIfAbsent(it, row) }.firstOrNull() ?: continue
        result += Comparison(first, row, compareMedia(first, row))
    }
    return result.sortedBy { it.relation.ordinal }
}

internal suspend fun KavaDatabase.staticPlaylist(name: String, entries: List<Media>): Playlist =
    withTransaction {
        val list = Playlist(name = name.playlistName(), manualOrder = true)
        require(list.name.isNotBlank())
        val dao = catalog()
        val known = dao.allMedia().mapTo(hashSetOf()) { it.id }
        dao.create(list)
        dao.addMembers(
            entries
                .distinctBy { it.id }
                .filter { it.id in known }
                .mapIndexed { i, row -> Member(list.id, row.id, i.toLong()) }
        )
        list
    }

internal suspend fun KavaDatabase.reassign(firstId: String, secondId: String) = withTransaction {
    val dao = catalog()
    val kept = dao.get(firstId) ?: throw KavaError("Titre introuvable.")
    val source = dao.get(secondId) ?: throw KavaError("Titre introuvable.")
    require(firstId != secondId)
    val members = dao.allMembers().filter { it.mediaId == source.id }
    dao.addMembers(members.map { it.copy(mediaId = kept.id) })
    members.forEach { dao.removeMember(it.playlistId, source.id) }
    if (source.favorite && !kept.favorite) dao.toggleFavorite(kept.id)
}
