package com.kava.mobile

import androidx.core.net.toUri
import androidx.room.withTransaction
import org.json.JSONObject

// SAF and MediaStore can expose the same file using different URIs after reinstallation.
internal fun Media.reference(): ArchivedFile? {
    if (!inLibrary) return null
    if (onlineOnly) return linkReference()
    if (!ready || uri == null) return null
    val (authority, doc) =
        if (imported) documentIdentity(uri.toUri()) ?: return null
        else PublishedLocation(kind, folder, fileName).asDocument()
    return ArchivedFile("$authority|$doc".archivedLocation(), size)
}

// No source URL leaves the app. A saved link can be found when the same page is added again.
private fun Media.linkReference(): ArchivedFile? {
    val key = identity ?: return null
    // Repeated extractor IDs in a single post still denote distinct media. For HTML5 the
    // key already follows the content and its position remains zero across DOM reordering.
    val value = listOf(key.page, key.part, key.kind.name).joinToString("\u0000") +
        if (key.position > 0) "\u0000" + key.position else ""
    return ArchivedFile("online|" + value.encodeToByteArray().sha256(), 0)
}

private suspend fun KavaDatabase.listsForArchive(
    media: List<Media>,
    files: Map<String, ArchivedFile?>,
    universes: Map<String, String>,
): List<ArchivedList> {
    val dao = catalog()
    val numbers = media.associate { row ->
        files[row.id]?.key to trackNumber(row.trackNumber, row.title, row.fileName)
    }
    val present = dao.allMembers().groupBy { it.playlistId }
    val waiting = dao.waitingMembers().groupBy { it.playlistId }
    val lists = dao.allPlaylists()
    val names = archiveNames(lists.map { it.id to it.name })
    return lists.map { list ->
        // Keep the gaps of partial source selections, e.g. adding #2 after restoring #1 and #3.
        fun position(rank: Long) =
            if (list.sourceKey.isNotEmpty() && !list.manualOrder && rank in 1L..Int.MAX_VALUE)
                rank.toInt()
            else 0
        val order =
            present[list.id].orEmpty().mapNotNull { member ->
                files[member.mediaId]?.let {
                    member.rank to it.copy(
                        downloadKey = archiveSource(member.downloadKey), sourcePosition = position(member.rank),
                    )
                }
            } + waiting[list.id].orEmpty().map {
                it.rank to ArchivedFile(it.location.archivedLocation(), it.size,
                    archiveSource(it.downloadKey), position(it.rank))
            }
        val ordered = orderedTracks(
            order.sortedBy { it.first }.map { it.second }.distinctBy { it.key }, list.manualOrder,
        ) { numbers[it.key] }
        ArchivedList(names.getValue(list.id), ordered, archiveSource(list.sourceKey), list.manualOrder,
            list.pinned, list.modifiedAt, portableRule(list.rule, names), universes[list.groupId].orEmpty())
    }
}

internal suspend fun KavaDatabase.captureArchive(
    folder: String, folders: List<ArchivedFolder>,
): LibraryArchive = withTransaction {
    val waiting = catalog().waitingFolders().map { ArchivedFolder(it.uri, it.name) }
    val published = catalog().publishedKinds().map(::kavaArchiveFolder)
    val media = catalog().allMedia().filter { it.inLibrary }
    val files = media.associate { it.id to it.reference() }
    val marks = extras().allMarks().groupBy { it.mediaId }
    val states = media.mapNotNull { row ->
        files[row.id]?.let { row.toState(it, marks[row.id].orEmpty()) }
    } + extras().waitingStates().map { readArchivedState(JSONObject(it.json)) }
    val groups = extras().groups()
    val universes = archiveNames(groups.map { it.id to it.name })
    LibraryArchive(
        folder,
        (folders + waiting + published).distinctBy { it.uri }.sortedBy { it.uri },
        listsForArchive(media, files, universes),
        states.distinctBy { it.file.key }.sortedBy { it.file.key },
        groups.map { ArchivedGroup(universes.getValue(it.id), it.description.archiveText(500), it.color) },
    ).withSafeLocations()
}

private suspend fun KavaDatabase.resolveWaiting(grants: Set<String>) {
    val dao = catalog()
    dao.waitingFolders().filter { it.uri in grants }.forEach { dao.forgetFolder(it.uri) }
    val waiting = dao.waitingMembers()
    val states = extras().waitingStates()
    if (waiting.isEmpty() && states.isEmpty()) return
    val need = waiting.mapTo(hashSetOf()) { it.location.archivedLocation() } +
        states.map { it.location.archivedLocation() }
    val online = need.any { it.startsWith("online|") }
    val m3u = need.any { it.startsWith("m3u|") || it.startsWith("m3u-ref|") }
    val available = mutableMapOf<String, MutableList<Pair<String, Long>>>()
    val library = dao.allMedia().filter { it.inLibrary }
    for (media in library) {
        fun offer(key: String?, bytes: Long = media.size) {
            if (key != null && key in need)
                available.getOrPut(key, ::mutableListOf).add(media.id to bytes)
        }
        offer(media.reference()?.key)
        if (!media.onlineOnly && online) offer(media.linkReference()?.key, 0L)
        if (!media.availableLocally) continue
        if (media.fileDigest.isNotEmpty()) offer("sha256|" + media.fileDigest)
    }
    if (m3u) for ((path, media) in m3uLookup(library)) {
        if (media == null) continue
        val key = "m3u|$path".archivedLocation()
        if (key in need) available.getOrPut(key, ::mutableListOf).add(media.id to media.size)
    }
    val found = mutableListOf<WaitingMember>()
    val rows = mutableListOf<Member>()
    for (slot in waiting) {
        val id = ArchivedFile(slot.location.archivedLocation(), slot.size).resolveIn(available) ?: continue
        found.add(slot)
        rows.add(Member(slot.playlistId, id, slot.rank, slot.downloadKey))
    }
    if (rows.isNotEmpty()) {
        // Relinking a folder must not make all restored lists look newly edited.
        dao.insertMembers(rows)
        dao.clearWaiting(found)
    }
    val completed = mutableListOf<WaitingState>()
    for (slot in states) {
        val saved = readArchivedState(JSONObject(slot.json))
        val id = saved.file.resolveIn(available) ?: continue
        val media = dao.get(id) ?: continue
        dao.update(media.mergeSavedState(saved))
        extras().putMarks(saved.marks.map {
            Bookmark(mediaId = id, start = it.start, end = it.end, name = it.name, note = it.note)
        })
        completed.add(slot)
    }
    if (completed.isNotEmpty()) extras().clearStates(completed)
}

internal suspend fun KavaDatabase.attachWaiting(grants: Set<String>) = withTransaction {
    resolveWaiting(grants)
}

internal suspend fun KavaDatabase.restoreArchive(
    archive: LibraryArchive, grants: Set<String>,
): Int = withTransaction {
    val dao = catalog()
    val previous = dao.allPlaylists()
    val publicNames = archiveNames(previous.map { it.id to it.name })
    val previousByName = previous.associateBy { publicNames.getValue(it.id) }.toMutableMap()
    val groups = extras().groups().associateBy { it.name }.toMutableMap()
    for (entry in archive.groups) {
        if (entry.name in groups) continue
        val group = PlaylistGroup(name = entry.name, description = entry.description, color = entry.color)
        extras().createGroup(group)
        groups[entry.name] = group
    }
    val media = dao.allMedia()
    val existing = listsForArchive(media, media.associate { it.id to it.reference() },
        archiveNames(groups.values.map { it.id to it.name }))
    val names = existing.associate { it.name to it.files }.toMutableMap()
    val rules = existing.associate { it.name to it.rule }.toMutableMap()
    val sources = previous.mapTo(hashSetOf()) { it.sourceKey }
    val restored = mutableMapOf<String, String>()
    val dynamic = mutableListOf<Pair<Playlist, String>>()
    var count = 0
    for (list in archive.playlists) {
        val name = archivedListName(list, names, rules)
        if (name == null) {
            val matched = matchingListName(list, names, rules)
            previousByName[matched]?.let { restored[list.name] = it.id }
            continue
        }
        val fresh = Playlist(
            name = name, sourceKey = list.sourceKey.takeIf { sources.add(it) }.orEmpty(),
            manualOrder = list.manualOrder, pinned = list.pinned, modifiedAt = list.modifiedAt,
            groupId = groups[list.group]?.id.orEmpty(),
        )
        dao.create(fresh)
        if (list.rule.isNotBlank()) dynamic.add(fresh to list.rule)
        val fromSource = fresh.sourceKey.isNotEmpty() && !fresh.manualOrder &&
            list.files.all { it.sourcePosition > 0 }
        dao.putWaiting(list.files.mapIndexed { index, file ->
            val rank = if (fromSource) file.sourcePosition.toLong() else index.toLong()
            WaitingMember(fresh.id, file.key, file.size, rank, file.downloadKey)
        })
        restored[list.name] = fresh.id
        previousByName[name] = fresh
        names[name] = list.files
        rules[name] = list.rule
        count++
    }
    for ((list, rule) in dynamic) {
        dao.updatePlaylist(list.copy(rule = portableRule(rule, restored)))
    }
    dao.putFolders(archive.folders.filterNot { it.uri in grants }.map { WaitingFolder(it.uri, it.name) })
    extras().waitFor(archive.states.map { WaitingState(it.file.key, it.encode().toString()) })
    resolveWaiting(grants)
    count
}
