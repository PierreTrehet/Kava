package com.kava.mobile

import org.junit.Assert.*
import org.junit.Test

class LibraryIndexTest {
    @Test
    fun androidTagEncodingDoesNotMoveImportedTitlesOrArtistsToTheWrongLetter() {
        // Actual title returned by MediaMetadataRetriever on API 36 for the ID3 tag Œil.
        val raw =
            item("Å’il du cyclone", "Ã‰lodie")
                .copy(
                    imported = true,
                    fileName = "Œil du cyclone.mp3",
                    uri = "content://test/track",
                )
        val fixed = raw.withReadableTags()
        assertEquals(raw.copy(title = "Œil du cyclone", creator = "Élodie"), fixed)
        val titles = LibraryFilter(Order.TITLE, query = "oeil elodie").applyTo(listOf(fixed))
        assertEquals('O', titles.sections.single().letter)
        assertEquals('E', alphabetize(titles.items, byArtist = true).sections.single().letter)
        assertSame(fixed, fixed.withReadableTags())
        assertEquals("cœur", raw.copy(title = "cÅ“ur").withReadableTags().title)
    }

    @Test
    fun validUnicodeFileNamesAndRemoteMetadataStayUnchanged() {
        val remote = item("Å’il du cyclone", "Ã‰lodie")
        assertSame(remote, remote.withReadableTags())
        for (name in
            listOf(
                "Åsa",
                "Âme",
                "Trânsito",
                "Été",
                "Ångström",
                "東京",
                "Œuvre 🎵",
                "Å’il 東京",
                "Å’il �",
                "Björk",
            )) {
            val local = item(name, name).copy(imported = true)
            assertSame(local, local.withReadableTags())
        }
        val fallback = item("Å’il").copy(imported = true, fileName = "Å’il.mp3")
        assertSame(fallback, fallback.withReadableTags())
    }

    @Test
    fun searchAndAllFiltersLimitBothTheAlphabetAndTheQueue() {
        val match =
            item("Été", "Zoé")
                .copy(imported = true, fileName = "ciel.mp3", folder = "Ici", favorite = true)
        val sample =
            listOf(
                match,
                match.copy(id = "folder", creator = "Alma", folder = "Autre"),
                match.copy(id = "format", creator = "Boris", fileName = "ciel.wav"),
                match.copy(id = "heart", creator = "Clara", favorite = false),
                match.copy(id = "list", creator = "Diane"),
                match.copy(id = "type", creator = "Emma", kind = Kind.VIDEO),
                match.copy(id = "words", creator = "Félix", title = "Nuit"),
                match.copy(
                    id = "source",
                    creator = "Ginette",
                    imported = false,
                    url = "https://youtu.be/example",
                ),
            )
        val filter =
            LibraryFilter(
                order = Order.ARTIST,
                kind = Kind.AUDIO,
                favorites = true,
                query = "ciel   ete",
                source = "Local",
                format = "MP3",
                folder = "Ici",
                playlist = sample.map { it.id }.toSet() - "list",
            )
        val results = filter.applyTo(sample)
        assertEquals(listOf(match), results.items)
        assertEquals('Z', results.sections.single().letter)
        assertTrue(LibraryFilter(Order.NEW).applyTo(sample).sections.isEmpty())
    }

    private fun item(title: String, artist: String = "", id: String = title) =
        Media(url = "", id = id, title = title, creator = artist, kind = Kind.AUDIO)

    @Test
    fun titlesGroupAccentsAndPutSymbolsAfterZ() {
        val entries =
            listOf(
                item("42 degrés"),
                item("Été"),
                item("Zénith"),
                item("Ça va"),
                item(" Œuvre"),
                item("écho"),
                item("Aube"),
                item("東京"),
                item("Æther"),
            )
        val index = alphabetize(entries, byArtist = false)
        assertEquals("ACEOZ#", index.sections.joinToString("") { it.letter.toString() })
        assertEquals(
            listOf("Æther", "Aube", "Ça va", "écho", "Été", " Œuvre", "Zénith", "42 degrés", "東京"),
            index.items.map { it.title },
        )
        assertEquals(listOf(2, 1, 2, 1, 1, 2), index.sections.map { it.count })
    }

    @Test
    fun artistsUseTheFirstMatchingItemWithinTheActualResults() {
        val entries =
            listOf(
                item("Zulu", "Édith"),
                item("Ange", "Édith"),
                item("Vers", "Zoé"),
                item("Aube", "Éloïse"),
                item("Or", "  "),
                item("Nuit", "Inconnu"),
                item("Vide", "7e ciel"),
            )
        val index = alphabetize(entries, byArtist = true)
        assertEquals("EZ#", index.sections.joinToString("") { it.letter.toString() })
        assertEquals(listOf("Ange", "Zulu", "Aube", "Vers"), index.items.take(4).map { it.title })
        assertEquals(listOf(0, 3, 4), index.sections.map { it.first })
        assertEquals(listOf(0, 4, 6), index.sections.map { it.header })
        assertEquals(entries.map { it.id }.sorted(), index.items.map { it.id }.sorted())
        val filtered = alphabetize(entries.filter { it.title == "Vers" }, true)
        assertEquals('Z', filtered.sections.single().letter)
        assertEquals(0, filtered.sections.single().header)
        assertTrue(alphabetize(emptyList(), false).sections.isEmpty())
    }

    @Test
    fun fullWidthSectionHeadersCountOnceEvenInAMultiColumnGrid() {
        val library =
            List(4997) { item("Piste $it", "A") } +
                listOf(item("Éclair", "Maya"), item("Ballade", "Zora"), item("Aube", "Zora"))
        val results = alphabetize(library.reversed(), true)
        val sections = results.sections
        assertEquals(listOf(0, 4998, 5000), sections.map { it.header })
        assertEquals('A', sections.atGridItem(4997).letter)
        assertEquals('M', sections.atGridItem(4998).letter)
        assertEquals('M', sections.atGridItem(4999).letter)
        assertEquals('Z', sections.atGridItem(5000).letter)
        assertEquals("Aube", results.items[sections.last().first].title)
    }

    @Test
    fun touchSelectsEachAvailableLetterAndClampsBeyondEitherEnd() {
        assertEquals(0, letterAt(-20f, 300, 3))
        assertEquals(0, letterAt(99f, 300, 3))
        assertEquals(1, letterAt(100f, 300, 3))
        assertEquals(2, letterAt(299f, 300, 3))
        assertEquals(2, letterAt(410f, 300, 3))
        assertEquals(0, letterAt(30f, 50, 1))
        assertEquals((0..26).toList(), (0..26).map { letterAt(it * 7f + 3f, 189, 27) })
    }
}
