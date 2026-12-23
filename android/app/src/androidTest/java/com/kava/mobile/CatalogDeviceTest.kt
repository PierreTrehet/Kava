package com.kava.mobile

import androidx.room.Room
import androidx.test.platform.app.InstrumentationRegistry
import java.util.UUID
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test

class CatalogDeviceTest {
    private val context = InstrumentationRegistry.getInstrumentation().targetContext

    @Test
    fun transferTransitionsPreserveFifoAndIgnoreLateEvents() = runBlocking {
        val db = Room.inMemoryDatabaseBuilder(context, KavaDatabase::class.java).build()
        try {
            val catalog = db.catalog()
            val first =
                Media(url = "https://example.test/1", title = "A", kind = Kind.VIDEO, created = 2)
            val next = first.copy(id = "next", title = "B")
            catalog.insert(listOf(first, next))
            assertEquals(first.id, catalog.next()?.id)
            assertEquals(1, catalog.claim(first.id))
            assertEquals(0, catalog.claim(first.id))
            assertEquals(next.id, catalog.next()?.id)
            catalog.progress(first.id, 27)
            assertEquals(1, catalog.pause(first.id))
            catalog.progress(first.id, 81)
            catalog.fail(first.id, "late error")
            assertEquals(27, catalog.get(first.id)?.progress)
            assertEquals(Phase.PAUSED, catalog.get(first.id)?.phase)
            assertEquals(1, catalog.resume(first.id))
            catalog.interrupted(first.id)
            assertEquals(first.id, catalog.next()?.id)
            assertEquals(1, catalog.claim(first.id))
            catalog.fail(first.id, "try again")
            assertEquals(1, catalog.resume(first.id))
            assertEquals(1, catalog.cancel(first.id))
            assertEquals(0, catalog.claim(first.id))
            catalog.pauseAll("stopped")
            assertEquals("stopped", catalog.get(next.id)?.error)
            assertNull(catalog.next())
        } finally {
            db.close()
        }
    }

    @Test
    fun playlistsSurviveReopenAndCascadeWithoutRemovingFiles() = runBlocking {
        val name = "kava-test-${UUID.randomUUID()}.db"
        fun open() = Room.databaseBuilder(context, KavaDatabase::class.java, name).build()
        var db = open()
        try {
            var catalog = db.catalog()
            val first =
                Media(
                    url = "https://example.test/1",
                    title = "A",
                    kind = Kind.AUDIO,
                    phase = Phase.READY,
                    uri = "content://example.test/1",
                )
            val next = first.copy(id = "other", uri = "content://example.test/2", title = "B")
            val list = Playlist(name = "Voyage")
            catalog.insert(listOf(first, next))
            catalog.create(list)
            val members = listOf(Member(list.id, first.id, 100), Member(list.id, next.id, 200))
            catalog.addMembers(members)
            catalog.addMembers(members)
            catalog.setRank(list.id, next.id, 0)
            catalog.toggleFavorite(first.id)
            catalog.remember(first.id, 3300, 7000)
            catalog.clearHistory()
            catalog.rename(list.id, "Balades")
            db.close()
            db = open()
            catalog = db.catalog()
            assertEquals(listOf(next.id, first.id), catalog.members(list.id).map { it.mediaId })
            assertEquals("Balades", catalog.observePlaylists().first().single().name)
            val saved = catalog.get(first.id)!!
            assertTrue(saved.hidden && saved.favorite)
            assertEquals(3300L, saved.position)
            assertEquals(0, catalog.cancel(saved.id))
            catalog.forget(first.id)
            assertEquals(next.id, catalog.members(list.id).single().mediaId)
            catalog.removePlaylist(list.id)
            assertTrue(catalog.members(list.id).isEmpty())
            assertEquals(next.uri, catalog.get(next.id)?.uri)
        } finally {
            db.close()
            context.deleteDatabase(name)
        }
    }
}
