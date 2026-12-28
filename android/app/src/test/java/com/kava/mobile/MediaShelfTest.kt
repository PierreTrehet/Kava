package com.kava.mobile

import org.junit.Assert.*
import org.junit.Test

class MediaShelfTest {
    private fun local(id: String, time: Long) =
        Media(
            id = id,
            title = "Titre $id",
            kind = Kind.AUDIO,
            imported = true,
            phase = Phase.READY,
            uri = "content://test/$id",
            url = "",
            creator = "Hélène",
            completed = time,
            hidden = true,
        )

    @Test
    fun oneRoomSnapshotUsesTheSameRowsAcrossListsAndSelection() {
        val a = local("a", 1).copy(customTitle = "Cours", tags = "[\"Italien\"]", position = 30_000)
        val b = local("b", 2).copy(finished = true, position = 20_000)
        val c = local("c", 4).copy(phase = Phase.RUNNING, uri = null, hidden = false)
        val shelf = MediaShelf.from(listOf(a, b, c))
        assertEquals(listOf("b", "a"), shelf.library.map { it.id })
        assertEquals("Cours", shelf.byId["a"]?.title)
        assertEquals(setOf("Italien"), shelf.labels)
        assertEquals(listOf("a"), shelf.resume.map { it.id })
        assertEquals(listOf(c), shelf.transfers)
        assertEquals(1, shelf.active)
        assertSame(shelf.library.last(), shelf.byId["a"])
    }

    @Test
    fun positionUpdatesReuseUnmodifiedEntriesAndSearchInvalidatesAfterEdits() {
        val a = local("a", 1)
        val b = local("b", 2)
        val initial = MediaShelf.from(listOf(a, b))
        val indexed = initial.byId.getValue("a")
        assertTrue(indexed.searchableText().contains("helene"))
        val progress = MediaShelf.from(listOf(a.copy(), b.copy(position = 88_000)), initial)
        assertSame(indexed, progress.byId["a"])
        assertSame(indexed.searchableText(), progress.byId.getValue("a").searchableText())
        assertEquals(88_000L, progress.resume.single().position)
        val edited =
            MediaShelf.from(
                listOf(a.copy(customArtist = "Léna", customTitle = "Épisode 3")),
                progress,
            )
        assertNotSame(indexed, edited.byId["a"])
        assertEquals(
            "a",
            LibraryFilter(Order.ARTIST, query = "lena episode")
                .applyTo(edited.library)
                .items
                .single()
                .id,
        )
        assertNull(edited.byId["b"])
    }
}
