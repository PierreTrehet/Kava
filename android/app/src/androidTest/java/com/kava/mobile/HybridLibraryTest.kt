package com.kava.mobile

import androidx.room.Room
import androidx.test.platform.app.InstrumentationRegistry
import java.util.UUID
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test

class HybridLibraryTest {
    @Test
    fun repairingOnePlayerInARenamedCollectionCannotHideItsFormerSourceOrChangeManualOrder() =
        runBlocking {
            val context = InstrumentationRegistry.getInstrumentation().targetContext
            val db = Room.inMemoryDatabaseBuilder(context, KavaDatabase::class.java).build()
            try {
                val page = "https://example.org/post"
                val list =
                    Playlist(
                        name = "Mes choix",
                        sourceKey = playlistSourceKey(page),
                        sourceUrl = page,
                    )
                val digest = "kava-html5-v1-"
                val second =
                    Candidate(
                        page,
                        "Cours (2)",
                        index = 2,
                        playlistIndex = 2,
                        sourcePart = digest + "b".repeat(64),
                    )
                val original =
                    db.saveOnline(
                            listOf(second),
                            DownloadChoice(),
                            playlist = list,
                            automatic = true,
                        )
                        .single()
                val dao = db.catalog()
                dao.rename(list.id, "À revoir")
                dao.updatePlaylist(dao.allPlaylists().single().copy(manualOrder = true))
                dao.toggleFavorite(original.id)
                dao.remember(original.id, 26_000L, 5)
                val moved = second.copy(playlistIndex = 1, index = 1, title = "Cours (1)")
                val afterMove =
                    db.saveOnline(
                            listOf(moved),
                            DownloadChoice(),
                            playlist = list,
                            automatic = true,
                        )
                        .single()
                assertEquals(original.id, afterMove.id)
                assertEquals(1, afterMove.playlistIndex)
                assertTrue(afterMove.favorite)
                assertEquals(26_000L, afterMove.position)
                val beforeRepair = dao.members(list.id).single()
                val fresh = moved.copy(sourcePart = digest + "c".repeat(64))
                val repaired = db.updateLink(original.id, fresh, afterMove)
                val membership = dao.members(list.id).single()
                assertEquals(beforeRepair.rank, membership.rank)
                assertEquals(
                    repaired.queueKey().encodeToByteArray().sha256(),
                    membership.downloadKey,
                )
                // B returns later. Its previous download key must never be held by the repaired C.
                assertEquals(
                    1,
                    db.queueDownload(
                        listOf(second),
                        DownloadChoice(),
                        playlist = list,
                        automatic = true,
                    ),
                )
                val next = dao.pending().single()
                assertEquals(second.sourcePart, next.sourcePart)
                assertNotEquals(repaired.id, next.id)
                assertTrue(dao.get(original.id)!!.favorite)
                assertEquals(
                    listOf(repaired.id, next.id),
                    dao.members(list.id).sortedBy { it.rank }.map { it.mediaId },
                )
                assertEquals("À revoir", dao.allPlaylists().single().name)
            } finally {
                db.close()
            }
        }

    @Test
    fun aTemporaryHtmlPageCannotLeaveCredentialsInDurableStorage() = runBlocking {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val db = Room.inMemoryDatabaseBuilder(context, KavaDatabase::class.java).build()
        try {
            val unstable =
                Candidate(
                    "https://example.org/watch?token=discard",
                    "Test",
                    playlistIndex = 1,
                    sourcePart = "kava-html5-v1-" + "a".repeat(64),
                )
            assertTrue(
                runCatching { db.queueDownload(listOf(unstable), DownloadChoice()) }.isFailure
            )
            assertTrue(db.catalog().pending().isEmpty())
            val cleanable = unstable.copy(url = "https://example.org/watch?utm_campaign=discard")
            assertEquals(1, db.queueDownload(listOf(cleanable), DownloadChoice()))
            assertEquals("https://example.org/watch", db.catalog().pending().single().url)
        } finally {
            db.close()
        }
    }

    @Test
    fun restartCancelAndSecondAttemptPreserveFavoritePositionAndBothLists() = runBlocking {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val name = "test-" + UUID.randomUUID()
        fun open() = Room.databaseBuilder(context, KavaDatabase::class.java, name).build()
        val candidate = Candidate("https://example.org/tutorial", "Cours", seconds = 800)
        val choice = DownloadChoice()
        val lists = listOf(Playlist(name = "Langues"), Playlist(name = "Voyage"))
        var db = open()
        try {
            val id =
                db.saveOnline(listOf(candidate), choice, playlist = lists[0], create = true)
                    .single()
                    .id
            assertEquals(
                id,
                db.saveOnline(listOf(candidate), choice, playlist = lists[1], create = true)
                    .single()
                    .id,
            )
            db.catalog().toggleFavorite(id)
            db.catalog().remember(id, 75000, 123)
            db.close()
            db = open()
            val dao = db.catalog()
            assertTrue(dao.pending().isEmpty())
            assertTrue(dao.get(id)!!.onlineOnly)
            assertEquals(1, db.queueDownload(listOf(candidate), choice))
            assertEquals(id, dao.next()!!.id)
            assertEquals(1, dao.cancel(id))
            assertTrue(dao.get(id)!!.onlineOnly)
            assertEquals(1, db.queueDownload(listOf(candidate), choice))
            assertEquals(1, dao.claim(id))
            assertEquals(1, dao.saving(id, "Titre distant", "", "", 800, "cours.mp4", 1234, 0))
            dao.publishing(id, "content://test/media/1")
            dao.complete(id, "cours.mp4")
            dao.clearHistory()
            val saved = dao.allMedia().single()
            assertTrue(saved.availableLocally)
            assertTrue(saved.favorite)
            assertEquals("Cours", saved.title)
            assertEquals(75000L, saved.position)
            assertEquals(lists.map { it.id }.toSet(), dao.playlistsOf(id).toSet())
            assertEquals(id, db.saveOnline(listOf(candidate), choice).single().id)
        } finally {
            db.close()
            context.deleteDatabase(name)
        }
    }

    @Test
    fun aPostWithRepeatedExtractorIdsSavesBothPositionsAndDoesNotOverwriteTheFirstFavorite() =
        runBlocking {
            val context = InstrumentationRegistry.getInstrumentation().targetContext
            val db = Room.inMemoryDatabaseBuilder(context, KavaDatabase::class.java).build()
            try {
                val first =
                    Candidate(
                        "https://x.com/example/status/123",
                        "A",
                        playlistIndex = 1,
                        sourcePart = "both",
                    )
                val second = first.copy(playlistIndex = 2, title = "B")
                val one = db.saveOnline(listOf(first), DownloadChoice()).single()
                db.catalog().toggleFavorite(one.id)
                val rows = db.saveOnline(listOf(first, second), DownloadChoice())
                assertEquals(2, rows.size)
                assertEquals(one.id, rows.first().id)
                assertTrue(rows.first().favorite)
                assertFalse(rows.last().favorite)
                assertNotEquals(one.id, rows.last().id)
                assertEquals(2, rows.mapNotNull { it.reference()?.key }.distinct().size)
                assertEquals(
                    rows.last().id,
                    db.saveOnline(listOf(second), DownloadChoice()).single().id,
                )
                assertEquals(2, db.catalog().allMedia().size)
                assertEquals(2, db.queueDownload(listOf(first, second), DownloadChoice()))
                assertEquals(setOf(1, 2), db.catalog().pending().map { it.playlistIndex }.toSet())
            } finally {
                db.close()
            }
        }

    @Test
    fun downloadAfterPostReorderFollowsTheExactEditionOrLeavesItsBookmarkUntouched() = runBlocking {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val first =
            Candidate("https://x.com/a/status/123", "A", playlistIndex = 1, sourcePart = "a")
        val second = first.copy(title = "B", playlistIndex = 2, sourcePart = "b")
        for (wholePost in listOf(false, true)) {
            val db = Room.inMemoryDatabaseBuilder(context, KavaDatabase::class.java).build()
            try {
                val source = if (wholePost) listOf(first, second) else listOf(second)
                val before = db.saveOnline(source, DownloadChoice())
                val savedB = before.last().id
                db.catalog().toggleFavorite(savedB)
                val nowA = first.copy(playlistIndex = 2)
                val nowB = second.copy(playlistIndex = 1)
                val requested = if (wholePost) listOf(nowB, nowA) else listOf(nowA)
                assertEquals(requested.size, db.queueDownload(requested, DownloadChoice()))
                val b = requireNotNull(db.catalog().get(savedB))
                assertEquals("b", b.sourcePart)
                assertEquals("B", b.title)
                assertTrue(b.favorite)
                if (wholePost) {
                    assertEquals(1, b.playlistIndex)
                    assertEquals(Phase.QUEUED, b.phase)
                } else assertTrue(b.ready && b.onlineOnly)
                assertNotEquals(savedB, db.catalog().pending().single { it.sourcePart == "a" }.id)
            } finally {
                db.close()
            }
        }
    }

    @Test
    fun reorderingACollectionCannotSubstituteOnePartForAnotherOrMergeAudioAndVideo() = runBlocking {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val db = Room.inMemoryDatabaseBuilder(context, KavaDatabase::class.java).build()
        try {
            val first =
                Candidate("https://x.com/a/status/123", "Film", playlistIndex = 1, sourcePart = "a")
            val second = first.copy(playlistIndex = 2, sourcePart = "b")
            val choices = DownloadChoice()
            val before = db.saveOnline(listOf(first, second), choices)
            val after =
                db.saveOnline(
                    listOf(second.copy(playlistIndex = 1), first.copy(playlistIndex = 2)),
                    choices,
                )
            assertEquals(before.map { it.id }.reversed(), after.map { it.id })
            assertEquals(2, db.catalog().get(before.first().id)!!.playlistIndex)
            assertEquals(1, db.catalog().get(before.last().id)!!.playlistIndex)
            val audio = db.saveOnline(listOf(first), DownloadChoice(Kind.AUDIO)).single()
            assertFalse(audio.id in before.map { it.id })
            assertEquals(3, db.catalog().allMedia().size)
        } finally {
            db.close()
        }
    }
}
