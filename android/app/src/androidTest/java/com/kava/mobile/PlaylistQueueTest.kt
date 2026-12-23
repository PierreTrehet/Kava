package com.kava.mobile

import androidx.room.Room
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class PlaylistQueueTest {
    @Test
    fun pinAndRealEditsSurviveRestorationButPlaybackAndDuplicateAddsAreNotEdits() = runBlocking {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val db = Room.inMemoryDatabaseBuilder(context, KavaDatabase::class.java).build()
        try {
            val dao = db.catalog()
            val list = Playlist(name = "Concerts", modifiedAt = 7)
            val tracks =
                Kind.entries.mapIndexed { i, k ->
                    Media(
                        url = "",
                        title = "A$i",
                        kind = k,
                        fileName = if (k == Kind.AUDIO) "A.mp3" else "B.mp4",
                        uri = "content://media/external/media/$i",
                        phase = Phase.READY,
                        size = 100L,
                    )
                }
            dao.insert(tracks)
            dao.create(list)
            val members = tracks.mapIndexed { i, m -> Member(list.id, m.id, 20L + i) }
            suspend fun saved() = dao.allPlaylists().single()
            assertEquals(2, dao.addMembers(members))
            assertTrue(saved().modifiedAt > 7L)
            assertEquals(22L, dao.nextRank(list.id))
            dao.touch(list.id, 91)
            dao.pin(list.id, true)
            dao.remember(tracks.first().id, 900, 500)
            assertEquals(0, dao.addMembers(members))
            assertEquals(91L, saved().modifiedAt)
            val copy = readLibraryArchive(db.captureArchive("", emptyList()).encodeArchive())
            dao.removePlaylist(list.id)
            assertEquals(1, db.restoreArchive(copy, emptySet()))
            val restored = saved()
            assertEquals(2, dao.members(restored.id).size)
            assertTrue(restored.pinned)
            assertEquals(91L, restored.modifiedAt)
            dao.removeMember(restored.id, tracks.last().id)
            assertTrue(saved().modifiedAt > 91L)
            dao.touch(restored.id, 93)
            dao.forget(tracks.first().id)
            assertTrue(saved().modifiedAt > 93L)
            assertTrue(dao.members(restored.id).isEmpty())
        } finally {
            db.close()
        }
    }

    @Test
    fun customOrderOverridesNumbersAndSurvivesAnArchiveRoundTrip() = runBlocking {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val db = Room.inMemoryDatabaseBuilder(context, KavaDatabase::class.java).build()
        try {
            val list = Playlist(name = "Album")
            val tracks =
                listOf("10 Fin", "02 Deux", "01 Début").mapIndexed { i, name ->
                    Media(
                        url = "",
                        title = name,
                        kind = Kind.AUDIO,
                        fileName = "$name.mp3",
                        uri = "content://media/external/audio/media/$i",
                        phase = Phase.READY,
                        size = 900,
                    )
                }
            val dao = db.catalog()
            dao.create(list)
            dao.insert(tracks)
            dao.addMembers(tracks.mapIndexed { i, row -> Member(list.id, row.id, i.toLong()) })
            suspend fun order() =
                playlistEntries(
                        dao.allPlaylists().single(),
                        dao.allMembers(),
                        tracks.associateBy { it.id },
                    )
                    .map { it.title }
            assertEquals(listOf("01 Début", "02 Deux", "10 Fin"), order())
            db.setPlaylistOrder(list.id, listOf(tracks[1].id, tracks[2].id, tracks[0].id))
            val custom = listOf("02 Deux", "01 Début", "10 Fin")
            assertEquals(custom, order())
            val archive = readLibraryArchive(db.captureArchive("", emptyList()).encodeArchive())
            assertTrue(archive.playlists.single().manualOrder)
            dao.removePlaylist(list.id)
            assertEquals(1, db.restoreArchive(archive, emptySet()))
            assertEquals(custom, order())
            dao.setManualOrder(dao.allPlaylists().single().id, false)
            assertEquals(listOf("01 Début", "02 Deux", "10 Fin"), order())
        } finally {
            db.close()
        }
    }

    @Test
    fun selectedTracksBecomeOneRestorablePlaylistEvenWhenOneIsAlreadyQueued() = runBlocking {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val db = Room.inMemoryDatabaseBuilder(context, KavaDatabase::class.java).build()
        try {
            val choices = DownloadChoice(kind = Kind.AUDIO)
            val preview =
                parsePreview(
                    "https://example.org/playlist",
                    JSONObject(
                        """{"title":"Mix", "entries":[
                {"_type":"url","title":"A","url":"https://example.org/a","playlist_index":2},
                {"_type":"url","title":"B","url":"https://example.org/b","playlist_index":3},
                {"_type":"url","title":"C","url":"https://example.org/c","playlist_index":6}]}"""
                    ),
                )
            val dao = db.catalog()
            val selected = listOf(preview.items.first(), preview.items.last())
            val existing = Playlist(name = "Mix")
            dao.create(existing)
            val target = checkNotNull(preview.defaultPlaylist(dao.allPlaylists()))
            db.queueDownload(selected.takeLast(1), choices)
            assertEquals(
                1,
                db.queueDownload(selected, choices, playlist = target, automatic = true),
            )
            assertEquals(2, dao.pending().size)
            assertEquals(2, dao.allPlaylists().size)
            assertTrue(dao.members(existing.id).isEmpty())
            suspend fun titles() = dao.members(target.id).map { dao.get(it.mediaId)?.title }
            assertEquals(listOf("A", "C"), titles())
            assertEquals(
                0,
                db.queueDownload(selected, choices, playlist = target, automatic = true),
            )
            assertEquals(
                1,
                db.queueDownload(preview.items, choices, playlist = target, automatic = true),
            )
            assertEquals(listOf("A", "B", "C"), titles())
            assertEquals(3, dao.pending().size)
            assertEquals(2, dao.allPlaylists().size)
            val saved = readLibraryArchive(db.captureArchive("", emptyList()).encodeArchive())
            assertEquals(
                target.sourceKey,
                saved.playlists.single { it.name == target.name }.sourceKey,
            )
            assertTrue(saved.playlists.all { it.files.isEmpty() })
        } finally {
            db.close()
        }
    }
}
