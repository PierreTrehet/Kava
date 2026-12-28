package com.kava.mobile

import org.junit.Assert.*
import org.junit.Test

class CarCatalogTest {
    private fun audio(id: String) =
        Media(
            id = id,
            title = "Titre $id",
            url = "https://example.org/$id",
            kind = Kind.AUDIO,
            uri = "content://media/$id",
            phase = Phase.READY,
        )

    private val first = audio("a").copy(customTitle = "Île bleue", favorite = true)
    private val second =
        audio("b").copy(title = "Cours", seconds = 800, position = 90_000, lastPlayed = 10)
    private val video = first.copy(id = "v", kind = Kind.VIDEO)
    private val playlist = Playlist(id = "list", name = "Série", manualOrder = true)

    private fun catalog() =
        CarCatalog(
            listOf(
                first,
                second,
                video,
                audio("hidden"),
                first.copy(id = "gone", missing = true),
                first.copy(id = "online", savedLink = true, uri = null),
                first.copy(id = "pc", uri = "kava-nearby://audio"),
                second.copy(id = "old", finished = true),
                second.copy(id = "private", resumeHidden = true),
            ),
            listOf(playlist, Playlist(id = "v", name = "Films")),
            listOf(
                Member("list", "v", 0),
                Member("list", "b", 1),
                Member("list", "a", 2),
                Member("v", "v", 0),
            ),
        )

    @Test
    fun onlyLocalAudioInThreeShortBranches() {
        val car = catalog()
        assertEquals(
            listOf(CarCatalog.FAVORITES, CarCatalog.PLAYLISTS, CarCatalog.RESUME),
            car.children(CarCatalog.ROOT).map { it.id },
        )
        assertEquals(listOf("Île bleue"), car.children(CarCatalog.FAVORITES).map { it.title })
        assertEquals(listOf("Cours"), car.children(CarCatalog.RESUME).map { it.title })
        assertEquals(listOf("Série"), car.children(CarCatalog.PLAYLISTS).map { it.title })
    }

    @Test
    fun selectedItemPreservesPlaylistOrderAndResumesSpeech() {
        val car = catalog()
        val id = car.children(CarCatalog.PLAYLISTS).single().id
        val rows = car.children(id)
        val queue = car.queue(rows.first().id)!!
        assertEquals("list", queue.playlist)
        assertEquals(listOf("b", "a"), queue.items.map { it.id })
        assertEquals(90_000L, queue.position)
        assertEquals(1, car.queue(rows.last().id)?.index)
        assertEquals(0L, car.queue(rows.last().id)?.position)
        assertEquals(rows.first(), car.item(rows.first().id))
    }

    @Test
    fun voiceSearchCannotNameAnUnlistedRowOrSupplyAUri() {
        val car = catalog()
        assertEquals("a", car.search("ile bleue").single().media?.id)
        assertEquals(setOf("a", "b"), car.search("serie").map { it.media?.id }.toSet())
        assertTrue(car.search("hidden").isEmpty())
        assertNull(car.queue("content://media/a"))
        assertNull(car.queue("https://example.org/a"))
        assertNull(car.queue("hidden"))
    }

    @Test
    fun slowCarScreensBoundTheirListsAndInvalidPagesAreEmpty() {
        val car =
            CarCatalog(
                List(5_000) { audio(it.toString()).copy(favorite = true) },
                emptyList(),
                emptyList(),
            )
        val rows = car.children(CarCatalog.FAVORITES)
        assertTrue(rows.size in 1..60)
        assertEquals(10, rows.carPage(2, 10).size)
        assertTrue(rows.carPage(Int.MAX_VALUE, 5000).isEmpty())
        assertTrue(rows.carPage(-1, 2).isEmpty())
    }
}
