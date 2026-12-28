package com.kava.mobile

import androidx.room.Room
import androidx.test.platform.app.InstrumentationRegistry
import java.util.UUID
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test

/** No Android media or application database is modified. Every database is unique to this test. */
class TransferQueueDeviceTest {
    private val context = InstrumentationRegistry.getInstrumentation().targetContext
    private val candidate = Candidate("https://example.org/audio", "Essai", estimatedBytes = 1200L)
    private val choice = DownloadChoice(Kind.AUDIO)

    @Test
    fun priorityAndManualPauseSurviveAReopenAndLeaveTheSavedPlaylistOrderAlone() = runBlocking {
        val name = "transfer-" + UUID.randomUUID()
        fun open() = Room.databaseBuilder(context, KavaDatabase::class.java, name).build()
        var db = open()
        try {
            val items =
                List(4) { i ->
                    candidate.copy(url = candidate.url + i, title = "Essai $i", index = i + 1)
                }
            val list = Playlist(name = "Programme")
            db.queueDownload(items, choice, playlist = list, create = true)
            val dao = db.catalog()
            val queued = dao.pending()
            val membership = dao.members(list.id).sortedBy { it.rank }
            assertEquals(4, queued.size)
            dao.claim(queued.first().id)
            dao.saving(queued.first().id, "Enregistrement", "", "", 3, "a.wav", 12, 0)
            dao.defer("Réseau non facturé requis")
            val next = queued.last()
            prioritizeTransfers(dao.pending(), next.id, null).forEach {
                dao.rankTransfer(it.id, it.queueRank)
            }
            assertEquals(Phase.SAVING, dao.get(queued.first().id)!!.phase)
            db.close()
            db = open()
            val reopened = db.catalog()
            assertEquals(3, reopened.resumeScheduled())
            assertEquals(next.id, reopened.next()!!.id)
            assertEquals(membership, reopened.members(list.id).sortedBy { it.rank })
            reopened.claim(next.id)
            reopened.pauseAll()
            assertTrue(reopened.pending().none { it.scheduled })
            reopened.defer("Charge requise")
            assertEquals(0, reopened.resumeScheduled())
            assertNull(reopened.next())
            assertEquals(Phase.SAVING, reopened.get(queued.first().id)!!.phase)
        } finally {
            db.close()
            context.deleteDatabase(name)
        }
    }

    @Test
    fun duplicatesReuseTheFileWithoutChargingItsBytesOrRestartingAQueuedTransfer() = runBlocking {
        val db = Room.inMemoryDatabaseBuilder(context, KavaDatabase::class.java).build()
        try {
            val dao = db.catalog()
            val retry =
                candidate.copy(url = candidate.url + "/second", index = 2, estimatedBytes = 100L)
            val local =
                Media.queued(candidate, choice, "", 5)
                    .copy(
                        phase = Phase.READY,
                        uri = "content://sample/item",
                        hidden = true,
                        completed = 8,
                        favorite = true,
                    )
            dao.insert(listOf(local))
            val list = Playlist(name = "Essai")
            assertEquals(
                1,
                db.queueDownload(
                    listOf(candidate, retry),
                    choice,
                    playlist = list,
                    create = true,
                    freeBytes = 301L,
                ),
            )
            assertEquals(2, dao.members(list.id).size)
            assertTrue(dao.get(local.id)!!.favorite)
            val id = dao.pending().single().id
            assertEquals(id, db.saveOnline(listOf(retry), choice).single().id)
            assertTrue(dao.get(id)!!.savedLink)
            val another = Playlist(name = "Autre")
            assertEquals(
                0,
                db.queueDownload(
                    listOf(retry),
                    choice.copy(quality = Quality.HIGH),
                    playlist = another,
                    create = true,
                    freeBytes = 1L,
                ),
            )
            assertEquals(id, dao.members(another.id).single().mediaId)
            var rejected = false
            try {
                db.queueDownload(listOf(retry.copy(url = retry.url + "3")), choice, freeBytes = 299)
            } catch (_: KavaError) {
                rejected = true
            }
            assertTrue(rejected)
            assertEquals(2, dao.allMedia().size)
            assertEquals(
                1,
                db.queueDownload(listOf(candidate), choice, newEdition = true, freeBytes = 4000L),
            )
            assertEquals(3, dao.allMedia().size)
        } finally {
            db.close()
        }
    }

    @Test
    fun theSameEpisodeOnThreeRefreshesPersistsReadStatusEvenOnTheNextFailure() = runBlocking {
        val db = Room.inMemoryDatabaseBuilder(context, KavaDatabase::class.java).build()
        try {
            val dao = db.feeds()
            val feed = Feed("https://example.org/podcast.xml", "Essai", channel = false)
            val xml =
                """<rss><channel><title>Cours</title><item><guid>1</guid><title>Essai</title>
                <enclosure url="https://example.org/audio.mp3" type="audio/mpeg" length="300"/>
                </item></channel></rss>"""
            repeat(3) { i ->
                dao.put(feed.copy(checked = i + 1L))
                val additions = readPodcast(feed.url, xml).entries.newFor(dao.entries(feed.url))
                assertEquals(if (i == 0) 1 else 0, additions.size)
                dao.add(additions)
                if (i == 0) dao.seen(additions.single().id, true)
            }
            dao.error(feed.url, "Réseau indisponible")
            assertTrue(dao.entries(feed.url).single().read)
            assertTrue(dao.automatic().isEmpty())
            assertTrue(db.catalog().pending().isEmpty())
        } finally {
            db.close()
        }
    }
}
