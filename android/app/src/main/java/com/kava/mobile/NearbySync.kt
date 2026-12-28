package com.kava.mobile

import androidx.room.withTransaction
import java.util.PriorityQueue
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject

internal fun nearbyChangedRanks(pc: List<String>, phone: List<String>) =
    (0 until maxOf(pc.size, phone.size)).filter { pc.getOrNull(it) != phone.getOrNull(it) }

// Keep common members in the order chosen on the one side that changed them.
// Insertions constrain only their neighbours. Opposing constraints or two distinct
// reorders are real conflicts, never a cue to discard the other library's order.
internal fun nearbyMergeOrder(old: List<String>, pc: List<String>, phone: List<String>): List<String>? {
    if (listOf(old, pc, phone).any { it.distinct().size != it.size }) return null
    val original = old.toSet()
    val retained = original.intersect(pc.toSet()).intersect(phone.toSet())
    if (retained.size < original.size) {
        // Removing a track on one side and moving that same track on the
        // other cannot be merged without discarding an intentional order.
        val ranks = old.withIndex().associate { it.value to it.index }
        fun movedRemoved(order: List<String>): Boolean {
            var highest = -1
            var highestRemoved = -1
            for (id in order) {
                val rank = ranks[id] ?: continue
                if (rank < highestRemoved) return true
                if (id !in retained) {
                    if (rank < highest) return true
                    highestRemoved = maxOf(highestRemoved, rank)
                }
                highest = maxOf(highest, rank)
            }
            return false
        }
        if (movedRemoved(pc) || movedRemoved(phone)) return null
    }
    val baseline = old.filter { it in retained }
    val first = pc.filter { it in retained }
    val second = phone.filter { it in retained }
    val skeleton = when {
        first == second || baseline == second -> first
        baseline == first -> second
        else -> return null
    }
    val added = (pc + phone).filter { it !in original }
    val nodes = (skeleton + added).distinct()
    val rank = nodes.withIndex().associate { it.value to it.index }
    val edges = nodes.associateWith { linkedSetOf<String>() }
    val incoming = nodes.associateWith { 0 }.toMutableMap()
    fun edge(a: String, b: String) {
        if (edges.getValue(a).add(b)) incoming[b] = incoming.getValue(b) + 1
    }
    skeleton.zipWithNext(::edge)
    for (order in listOf(pc, phone)) {
        order.filter { it in rank }.zipWithNext { a, b ->
            if (a !in original || b !in original) edge(a, b)
        }
    }
    val ready = PriorityQueue<String>(compareBy { rank.getValue(it) })
    nodes.filterTo(ready) { incoming[it] == 0 }
    val result = ArrayList<String>(nodes.size)
    while (ready.isNotEmpty()) {
        val key = ready.remove()
        result.add(key)
        for (after in edges.getValue(key)) {
            incoming[after] = incoming.getValue(after) - 1
            if (incoming[after] == 0) ready.add(after)
        }
    }
    return result.takeIf { it.size == nodes.size }
}

internal fun List<String>.areSharedTags() =
    distinctBy { it.lowercase() }.size == size && all { it.isNotEmpty() && it.nearbyPublicText(80) == it }

internal data class NearbyDifference(
    val id: String, val field: String, val version: String, val title: String,
    val base: String?, val pc: String, val phone: String, val writable: Boolean,
    val localId: String = "", val pcTime: Long = 0, val phoneTime: Long = 0,
    val conflict: String = "",
    // Kept on this phone only. A track removed on the PC may no longer
    // have a visible remote card when applying the updated order.
    val localMembers: List<String> = emptyList(),
) {
    val key: String get() = "$id|$version|${this.field}"
    val direction: NearbyChange get() = nearbyChange(base, pc, phone)
    val propose: Boolean get() = this.field == "position" || direction == NearbyChange.CONFLICT ||
        direction == NearbyChange.PHONE && !writable || conflict.isNotEmpty()
    val label: String get() = when (this.field) {
        "order" -> "Ordre de la playlist"
        "name" -> "Nom de la playlist"
        "favorite" -> "Favori"
        "position" -> "Reprise"
        "title" -> "Titre"
        "artist" -> "Artiste"
        "tags" -> "Étiquettes"
        else -> this.field
    }

    fun canSend(value: String): Boolean = when (field) {
        "title" -> value.nearbyPublicText(512) == value
        "artist" -> value.nearbyPublicText(256) == value
        "name" -> value.isNotBlank() && value.nearbyPublicText(80) == value
        "tags" -> runCatching {
            JSONArray(value).nearbyStrings(64).areSharedTags()
        }.getOrDefault(false)
        "order" -> runCatching { JSONArray(value).nearbyStrings().all(nearbyId::matches) }.getOrDefault(false)
        "position" -> value.toLongOrNull()?.let { it >= 0 } == true
        "favorite" -> value.toBooleanStrictOrNull() != null
        else -> false
    }

    fun patch(value: String, preserve: Boolean = false): JSONObject {
        require(canSend(value))
        return JSONObject().put("field", field).put("id", id).put("version", version)
            .put("before", pc).put("value", value).put("preserve", preserve)
    }
}

internal data class NearbySyncResult(
    val issues: List<NearbyDifference>,
    val applied: Int,
    val pendingLists: Int,
    val blocked: Set<String>,
)

private fun Media.nearbyField(field: String): String = when (field) {
    "title" -> customTitle
    "artist" -> customArtist
    "tags" -> runCatching { JSONArray(JSONArray(tags).nearbyStrings(64).sorted()).toString() }
        .getOrDefault(tags)
    "favorite" -> favorite.toString()
    "position" -> position.toString()
    else -> throw IllegalArgumentException()
}

// Receiving identical bytes twice should save disk space, but does not
// establish which desktop item owns edits to the single Android row.
internal class NearbyBindings(catalog: NearbyCatalog, media: Map<String, Media>) {
    val reverse: Map<String, String?> = media.entries
        .filter { catalog.items[it.key]?.shared == true }
        .groupBy({ it.value.id }, { it.key }).mapValues { it.value.singleOrNull() }
    val blocked = catalog.shared.mapNotNullTo(mutableSetOf()) { card ->
        val row = media[card.id] ?: return@mapNotNullTo null
        card.id.takeIf { reverse[row.id] == null }
    }

    // When one of two conflicting grants is removed, values changed during
    // the ambiguity must be compared again rather than pushed automatically.
    fun discardStaleBases(bases: MutableMap<String, String>) {
        if (blocked.isEmpty()) return
        bases.keys.removeAll { key -> key.substringBefore('|') in blocked && "||" !in key }
    }
}

private data class NearbyComparison(
    val differences: List<NearbyDifference>,
    val waiting: Int,
    val bindings: NearbyBindings,
)

internal fun NearbyCatalog.sharedFields(
    media: Map<String, Media>,
    known: NearbyLocal,
    bindings: NearbyBindings = NearbyBindings(this, media),
): List<NearbyDifference> {
    val prefs = known.prefs
    val writable = prefs.writable && policy.writable
    val differences = mutableListOf<NearbyDifference>()
    for (item in shared) {
        if (item.id in bindings.blocked) continue
        val row = media[item.id]
        fun field(name: String, pc: String, phone: String, phoneTime: Long = 0) {
            val key = "${item.id}|${item.version}|$name"
            differences.add(NearbyDifference(
                item.id, name, item.version, item.title, known.bases[key],
                pc, phone, writable, row?.id ?: item.playbackId,
                if (name == "position") item.lastPlayed else 0,
                phoneTime,
            ))
        }
        if (prefs.positions && policy.positions && (item.kind == Kind.VIDEO || item.seconds >= 600)) {
            item.phoneBookmark(known, row)?.let {
                field("position", item.position.toString(), it.millis.toString(), it.updatedAt)
            }
        }
        if (row == null) continue
        if (prefs.favorites && policy.favorites && item.favorite != null)
            field("favorite", item.favorite.toString(), row.favorite.toString())
        if (prefs.metadata && policy.metadata) {
            item.customTitle?.let { field("title", it, row.nearbyField("title")) }
            item.customArtist?.let { field("artist", it, row.nearbyField("artist")) }
            item.sharedTags?.let {
                field("tags", JSONArray(it.sorted()).toString(), row.nearbyField("tags"))
            }
        }
    }
    return differences
}

internal class NearbySync(
    private val app: Kava,
    private val profile: NearbyProfile,
    private val api: NearbyTransport,
    private val catalog: NearbyCatalog,
    private val active: () -> String?,
) {
    private val dao get() = app.catalog

    private fun matches(rows: List<Media>) = nearbyMatched(rows, profile.local.value, catalog)

    // Following an additional playlist does not require another transfer when
    // every edition is already on the phone. Never recreate a previously
    // mapped list which the user has since removed from their library.
    private suspend fun followExisting() {
        val local = profile.local.value
        val unlinked = catalog.lists.filter { it.id in local.prefs.following && it.id !in local.lists }
        if (unlinked.isEmpty()) return
        val matched = matches(dao.allMedia())
        val blocked = NearbyBindings(catalog, matched).blocked
        val created = mutableMapOf<String, String>()
        for (list in unlinked) {
            if (list.ids.any { it in blocked }) continue
            val members = list.ids.mapNotNull { matched[it]?.id }
            if (members.distinct().size != list.ids.size) continue
            created[list.id] = app.receiveList(list, members, null)
        }
        if (created.isNotEmpty()) {
            profile.update { it.copy(lists = it.lists + created).logged(
                nearbyCount(created.size, "playlist suivie", "playlists suivies") + " avec les titres déjà présents"
            ) }
            app.backups.changed()
        }
    }

    private suspend fun compare(): NearbyComparison {
        val known = profile.local.value
        val prefs = known.prefs
        val policy = catalog.policy
        val writable = prefs.writable && policy.writable
        val rows = dao.allMedia()
        val media = matches(rows)
        val bindings = NearbyBindings(catalog, media)
        val differences = catalog.sharedFields(media, known, bindings).toMutableList()
        val lookup = bindings.reverse
        val localLists = dao.allPlaylists().associateBy { it.id }
        val allRows = rows.associateBy { it.id }
        val unresolved = dao.waitingMembers().map { it.playlistId }.toSet()
        var waiting = 0
        for (group in catalog.lists.filter { it.id in prefs.following }) {
            val local = localLists[known.lists[group.id]]
            if (local == null || local.id in unresolved ||
                group.ids.any { it !in media || it in bindings.blocked }
            ) {
                waiting++
                continue
            }
            val members = dao.members(local.id)
            val base = known.bases["${group.id}||order"]
            val previous = base?.let { JSONArray(it).nearbyStrings() }.orEmpty()
            // An ID absent from the current grant may only participate in
            // a local withdrawal for this *previously synchronized* playlist.
            // Never upload its old ID or drop an unrelated local addition.
            val withdrawn = previous.asSequence().filter { catalog.items[it]?.shared != true }
                .mapNotNull { key -> known.refs[key]?.local?.let { it to key } }
                .groupBy({ it.first }, { it.second }).mapValues { it.value.singleOrNull() }
            val localOrder = playlistEntries(local, members, allRows).map { it.id }
            val order = localOrder.mapNotNull { id ->
                if (id in lookup) lookup[id] else withdrawn[id]
            }
            if (order.size != members.size || order.distinct().size != order.size) {
                waiting++
                continue
            }
            if (local.name == group.name || known.bases["${group.id}||name"] != null) {
                differences += NearbyDifference(
                    group.id, "name", "", group.name, known.bases["${group.id}||name"],
                    group.name, local.name, writable, local.id
                )
            }
            differences += NearbyDifference(
                group.id, "order", "", group.name, base,
                JSONArray(group.ids).toString(), JSONArray(order).toString(),
                writable && order.all { catalog.items[it]?.shared == true }, local.id,
                localMembers = localOrder,
            )
        }
        return NearbyComparison(differences, waiting, bindings)
    }

    private suspend fun applyList(change: NearbyDifference, value: String, preserve: Boolean) {
        val before = JSONArray(change.phone).nearbyStrings()
        val after = JSONArray(value).nearbyStrings()
        val rows = dao.allMedia()
        val matched = matches(rows)
        val target = after.map { matched[it]?.id ?: throw NearbyHttp(409) }
        if (target.distinct().size != target.size) throw NearbyHttp(409)
        val current = change.localMembers
        if (current.size != before.size) throw NearbyHttp(409)
        app.database.withTransaction {
            val all = dao.allPlaylists()
            val list = all.firstOrNull { it.id == change.localId } ?: throw NearbyHttp(409)
            val members = dao.members(list.id)
            val previous = playlistEntries(list, members, rows.associateBy { it.id }).map { it.id }
            if (previous != current || members.size != current.size ||
                dao.waitingMembers().any { it.playlistId == list.id }) throw NearbyHttp(409)
            if (preserve) {
                val copy = Playlist(
                    name = nearbyListName("${list.name.playlistName(52)} · Ordre Android conservé", all),
                    manualOrder = true
                )
                dao.create(copy)
                dao.addMembers(current.mapIndexed { i, id -> Member(copy.id, id, i.toLong()) })
            }
            val keep = target.toSet()
            for (member in members) if (member.mediaId !in keep) dao.deleteMember(list.id, member.mediaId)
            dao.addMembers(target.mapIndexed { i, id -> Member(list.id, id, i.toLong()) })
            app.database.setPlaylistOrder(list.id, target)
        }
        app.backups.changed()
    }

    private suspend fun guardPlayback(change: NearbyDifference) {
        if (change.field != "position") return
        val playing = withContext(Dispatchers.Main.immediate) { active() } ?: return
        if (playing == change.localId || playing == catalog.items[change.id]?.playbackId)
            throw NearbyHttp(423)
    }

    private suspend fun applyPosition(change: NearbyDifference, value: Long) {
        guardPlayback(change)
        val item = catalog.items[change.id] ?: throw NearbyHttp(409)
        val seen = NearbyBookmark(change.phone.toLong(), change.phoneTime)
        val time = System.currentTimeMillis()
        if (change.localId == item.playbackId) {
            profile.update { local ->
                if (item.phoneBookmark(local, null) != seen) throw NearbyHttp(409)
                local.withPlayback(item.playbackId, value, time)
            }
        } else app.database.withTransaction {
            val row = dao.get(change.localId) ?: throw NearbyHttp(409)
            val local = profile.local.value
            if (item.file && row.availableLocally &&
                local.refs[item.id]?.let { item.verifiedCopy(it, row) } != true
            ) throw NearbyHttp(409)
            if (item.phoneBookmark(local, row) != seen) throw NearbyHttp(409)
            // Use the same update as ordinary playback so a positive resume
            // clears the completed flag, without touching unrelated edits.
            dao.remember(row.id, value, time)
        }
    }

    private suspend fun applyLocal(change: NearbyDifference, value: String, preserve: Boolean = false) {
        if (change.field == "order") return applyList(change, value, preserve)
        if (change.field == "position") return applyPosition(change, value.toLong())
        app.database.withTransaction {
            if (change.field == "name") {
                val lists = dao.allPlaylists()
                val current = lists.firstOrNull { it.id == change.localId } ?: throw NearbyHttp(409)
                if (current.name != change.phone || value.isBlank() || value != value.playlistName(80) ||
                    lists.any { it.id != current.id && it.name == value })
                    throw NearbyHttp(409)
                dao.rename(current.id, value)
                return@withTransaction
            }
            val row = dao.get(change.localId) ?: throw NearbyHttp(409)
            if (row.nearbyField(change.field) != change.phone) throw NearbyHttp(409)
            val result = when (change.field) {
                "favorite" -> row.copy(favorite = value.toBooleanStrict())
                "title" -> row.copy(customTitle = value)
                "artist" -> row.copy(customArtist = value)
                "tags" -> row.copy(tags = JSONArray(value).toString())
                else -> throw NearbyHttp(400)
            }
            dao.updateNearby(result)
        }
    }

    private fun patches(changes: List<Pair<NearbyDifference, String>>, preserve: Boolean = false): List<Int> {
        val results = api.post("sync", JSONArray(changes.map { (field, value) ->
            field.patch(value, preserve)
        })).getJSONArray("results")
        require(results.length() == changes.size)
        return changes.indices.map { results.getInt(it) }
    }

    suspend fun resolve(change: NearbyDifference, keepPc: Boolean) {
        guardPlayback(change)
        // A choice only applies to the pair of values the user saw. Both
        // libraries can change while the phone is showing the comparison.
        val current = compare().differences.firstOrNull { it.key == change.key }
        // The title is a presentation label. A different field (for instance
        // the title of the same video) may have just merged independently.
        if (current == null || current != change.copy(title = current.title, conflict = ""))
            throw NearbyHttp(409)
        val value = if (keepPc) change.pc else change.phone
        if (keepPc) applyLocal(change, value, preserve = change.field == "order")
        else {
            if (!change.writable) throw NearbyHttp(403)
            val result = patches(listOf(change to value), preserve = change.field == "order").single()
            if (result != 200) throw NearbyHttp(result)
        }
        profile.update {
            it.copy(bases = it.bases + (change.key to value), lastSync = System.currentTimeMillis())
                .logged("${change.label} · Choix ${if (keepPc) "du PC" else "du téléphone"}")
        }
    }

    suspend fun run(): NearbySyncResult {
        followExisting()
        val (differences, waiting, bindings) = compare()
        val bases = profile.local.value.bases.toMutableMap()
        bindings.discardStaleBases(bases)
        val issues = mutableListOf<NearbyDifference>()
        val updates = mutableListOf<Pair<NearbyDifference, String>>()
        var count = 0
        for (change in differences) {
            when {
                !change.canSend(change.phone) -> issues += change.copy(
                    conflict = "Ce champ contient des informations privées ou incompatibles. Modifie-le sur le téléphone."
                )
                change.direction == NearbyChange.SAME -> bases[change.key] = change.pc
                change.field == "order" && change.direction == NearbyChange.CONFLICT &&
                    change.base != null && change.writable -> {
                    val merged = nearbyMergeOrder(
                        JSONArray(change.base).nearbyStrings(), JSONArray(change.pc).nearbyStrings(),
                        JSONArray(change.phone).nearbyStrings()
                    )
                    if (merged == null) issues += change
                    else updates += change to JSONArray(merged).toString()
                }
                change.propose -> issues += change
                change.direction == NearbyChange.PHONE -> updates += change to change.phone
                else -> try {
                    applyLocal(change, change.pc)
                    bases[change.key] = change.pc
                    count++
                } catch (error: CancellationException) { throw error }
                catch (_: Exception) { issues += change.copy(conflict = "Le téléphone a changé.") }
            }
        }
        for (batch in updates.chunked(64)) {
            val status = patches(batch)
            batch.forEachIndexed { i, (change, value) ->
                try {
                    if (status[i] != 200) throw NearbyHttp(status[i])
                    if (value != change.phone) applyLocal(change, value)
                    bases[change.key] = value
                    count++
                } catch (error: CancellationException) { throw error }
                catch (_: Exception) { issues += change.copy(conflict = "À comparer à nouveau.") }
            }
        }
        profile.update {
            val next = it.copy(bases = bases, lastSync = System.currentTimeMillis())
            if (count == 0) next else next.logged(nearbyCount(
                count, "modification synchronisée", "modifications synchronisées"
            ))
        }
        return NearbySyncResult(issues, count, waiting, bindings.blocked)
    }
}

// Only an explicit, verified association or the exact public page, rendition
// and part can link an Android row. The title is never used for matching.
internal fun nearbyMatched(rows: List<Media>, local: NearbyLocal, catalog: NearbyCatalog): Map<String, Media> {
    val indexed = rows.filter { it.inLibrary && !it.missing }.associateBy { it.id }

    val online by lazy(LazyThreadSafetyMode.NONE) {
        indexed.values.mapNotNull { row -> row.identity?.let { it to row } }
            .groupBy({ it.first }, { it.second })
    }
    val result = mutableMapOf<String, Media>()
    for ((id, item) in catalog.items) {
        val known = local.refs[id]
        val exact = known?.takeIf { it.version == item.version }?.let { ref ->
            indexed[ref.local]?.takeIf { row ->
                if (row.kind != item.kind) false
                else if (ref.digest.isNotEmpty()) item.verifiedCopy(ref, row)
                else (!item.file || !row.availableLocally) && item.matchesDuration(row) && row.identity != null &&
                    row.identity == item.candidate?.identity(item.kind)
            }
        }
        val link = if (!item.file) item.candidate?.identity(item.kind)?.let {
            online[it]?.singleOrNull()?.takeIf(item::matchesDuration)
        } else null
        (exact ?: link)?.let { result[id] = it }
    }
    return result
}
