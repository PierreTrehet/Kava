package com.kava.mobile

import androidx.core.net.toUri
import androidx.room.withTransaction

// Storage provider identity survives Room row changes and Android's change of URI
// between MediaStore publication and a later document-tree import.
private fun LibraryLocation.reference(): ArchivedFile? {
    val (authority, doc) =
        if (imported) documentIdentity(uri.toUri()) ?: return null
        else PublishedLocation(kind, folder, fileName).asDocument()
    return ArchivedFile("$authority|$doc", size)
}

private suspend fun Catalog.listsForArchive(): List<ArchivedList> {
    val locations = locations(false)
    val files = locations.associate { it.id to it.reference() }
    val numbers =
        locations.associate { row ->
            files[row.id]?.key to trackNumber(row.trackNumber, row.title, row.fileName)
        }
    val present = allMembers().groupBy { it.playlistId }
    val waiting = waitingMembers().groupBy { it.playlistId }
    return allPlaylists().map { list ->
        // Keep the gaps of partial source selections, e.g. adding #2 after restoring #1 and #3.
        fun position(rank: Long) =
            if (list.sourceKey.isNotEmpty() && !list.manualOrder && rank in 1L..Int.MAX_VALUE)
                rank.toInt()
            else 0
        val order =
            present[list.id].orEmpty().mapNotNull { member ->
                files[member.mediaId]?.let {
                    member.rank to
                        it.copy(
                            downloadKey = member.downloadKey,
                            sourcePosition = position(member.rank),
                        )
                }
            } +
                waiting[list.id].orEmpty().map {
                    it.rank to ArchivedFile(it.location, it.size, it.downloadKey, position(it.rank))
                }
        val ordered =
            orderedTracks(
                order.sortedBy { it.first }.map { it.second }.distinctBy { it.key },
                list.manualOrder,
            ) {
                numbers[it.key]
            }
        ArchivedList(
            list.name,
            ordered,
            list.sourceKey,
            list.manualOrder,
            list.pinned,
            list.modifiedAt,
        )
    }
}

internal suspend fun KavaDatabase.captureArchive(
    folder: String,
    folders: List<ArchivedFolder>,
): LibraryArchive = withTransaction {
    val waiting = catalog().waitingFolders().map { ArchivedFolder(it.uri, it.name) }
    val published = catalog().publishedKinds().map(::kavaArchiveFolder)
    LibraryArchive(
        folder,
        (folders + waiting + published).distinctBy { it.uri }.sortedBy { it.uri },
        catalog().listsForArchive(),
    )
}

private suspend fun Catalog.resolveWaiting(grants: Set<String>) {
    waitingFolders().filter { it.uri in grants }.forEach { forgetFolder(it.uri) }
    val waiting = waitingMembers()
    if (waiting.isEmpty()) return
    val available =
        locations(true)
            .mapNotNull { file -> file.reference()?.let { it.key to (file.id to it.size) } }
            .groupBy({ it.first }, { it.second })
    val found = mutableListOf<WaitingMember>()
    val rows = mutableListOf<Member>()
    for (slot in waiting) {
        val id = ArchivedFile(slot.location, slot.size).resolveIn(available) ?: continue
        found.add(slot)
        rows.add(Member(slot.playlistId, id, slot.rank, slot.downloadKey))
    }
    if (rows.isNotEmpty()) {
        // Relinking a folder must not make all restored lists look newly edited.
        insertMembers(rows)
        clearWaiting(found)
    }
}

internal suspend fun KavaDatabase.attachWaiting(grants: Set<String>) = withTransaction {
    catalog().resolveWaiting(grants)
}

internal suspend fun KavaDatabase.restoreArchive(
    archive: LibraryArchive,
    grants: Set<String>,
): Int = withTransaction {
    val dao = catalog()
    val names = dao.listsForArchive().associate { it.name to it.files }.toMutableMap()
    val sources = dao.allPlaylists().mapTo(hashSetOf()) { it.sourceKey }
    var count = 0
    for (list in archive.playlists) {
        val name = archivedListName(list, names) ?: continue
        val fresh =
            Playlist(
                name = name,
                sourceKey = list.sourceKey.takeIf { sources.add(it) }.orEmpty(),
                manualOrder = list.manualOrder,
                pinned = list.pinned,
                modifiedAt = list.modifiedAt,
            )
        dao.create(fresh)
        val fromSource =
            fresh.sourceKey.isNotEmpty() &&
                !fresh.manualOrder &&
                list.files.all { it.sourcePosition > 0 }
        dao.putWaiting(
            list.files.mapIndexed { index, file ->
                val rank = if (fromSource) file.sourcePosition.toLong() else index.toLong()
                WaitingMember(fresh.id, file.key, file.size, rank, file.downloadKey)
            }
        )
        names[name] = list.files
        count++
    }
    dao.putFolders(
        archive.folders.filterNot { it.uri in grants }.map { WaitingFolder(it.uri, it.name) }
    )
    dao.resolveWaiting(grants)
    count
}
