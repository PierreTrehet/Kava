package com.kava.mobile

import org.junit.Assert.*
import org.junit.Test

class LibraryDiscoveryTest {
    private val raw =
        Media(
            url = "https://example.org/1",
            title = "Chapitre",
            artist = "Anaïs",
            creator = "Éditions du Nord",
            album = "Le monde",
            kind = Kind.AUDIO,
            phase = Phase.READY,
            uri = "content://test/1",
            tags = """["À revoir","Cours"]""",
        )

    @Test
    fun artistAlbumTagsAndCreatorAreSearchableTogether() {
        val result =
            LibraryFilter(Order.NEW, query = "anais monde nord cours a revoir").applyTo(listOf(raw))
        assertEquals(listOf(raw.id), result.items.map { it.id })
        val summary = PlaylistSummary(Playlist(name = "Étude"), listOf(raw), 0)
        assertEquals(
            raw.id,
            PlaylistBrowse(query = "anais monde").applyTo(listOf(summary)).singleOrNull()?.match?.id,
        )
    }

    @Test
    fun guestCreditsFindBothPerformersAndKeepPublisherAndBandNamesDistinct() {
        val main = raw.copy(artist = "Anaïs feat. José")
        val guest = raw.copy(id = "guest", artist = "José", title = "Autre")
        val band = raw.copy(id = "band", artist = "Guns N' Roses & Friends / Studio")
        val rows = listOf(main, guest, band)
        val cards = collectionCards(rows, BrowseBy.ARTIST, "")
        assertEquals(setOf("Anaïs", "José", band.artist), cards.map { it.name }.toSet())
        assertEquals(
            setOf(main.id, guest.id),
            collectionCards(rows, BrowseBy.ARTIST, "jose").single().items.map { it.id }.toSet(),
        )
        assertEquals(
            setOf(raw.creator),
            collectionCards(rows, BrowseBy.CREATOR, "").map { it.name }.toSet(),
        )
        assertEquals(setOf(main.id), cards.first { it.name == "Anaïs" }.items.map { it.id }.toSet())
    }

    @Test
    fun correctionsOverrideTheLibraryWithoutRewritingCreatorOrSourceTitle() {
        val corrected = raw.copy(customTitle = "Leçon", customArtist = "Zoé")
        val display = corrected.withReadableTags()
        assertEquals("Leçon", display.title)
        assertEquals("Zoé", display.artist)
        assertEquals("Éditions du Nord", display.creator)
        assertEquals("Chapitre", corrected.title)
        assertEquals("Anaïs", corrected.artist)
    }

    @Test
    fun labelEditsNeverFreezeTitlesOrPublisherFallbacks() {
        assertEquals("", editField("Leçon", "Leçon", "", single = true, reset = false))
        assertEquals("", editField(raw.creator, raw.creator, "", single = true, reset = false))
        assertEquals("Avant", editField("", "Titre", "Avant", single = false, reset = false))
        assertEquals("", editField("", "Titre", "Avant", single = true, reset = false))
        assertEquals("", editField("Nouveau", "Titre", "Avant", single = true, reset = true))
        assertEquals(
            "Nouveau",
            editField("  Nouveau ", "Titre", "Avant", single = false, reset = false),
        )
    }

    @Test
    fun automaticRecoveryRequiresAReadableMatchingDocument() {
        val row = raw.copy(missing = true, size = 100, fileDigest = "a".repeat(64))
        assertFalse(row.matchesRecoveredFile(0, row.fileDigest))
        assertFalse(row.matchesRecoveredFile(101, row.fileDigest))
        assertFalse(row.matchesRecoveredFile(100, "b".repeat(64)))
        assertFalse(row.matchesRecoveredFile(100, ""))
        assertTrue(row.matchesRecoveredFile(100, row.fileDigest))
        assertTrue(row.matchesRecoveredFile(-1, row.fileDigest))
        assertFalse(row.copy(fileDigest = "").matchesRecoveredFile(-1, ""))
        assertTrue(row.copy(fileDigest = "").matchesRecoveredFile(100, ""))
    }

    @Test
    fun artistSortingUsesPerformerBeforeAccount() {
        val second = raw.copy(id = "second", creator = "ABC", artist = "Boris")
        val result = alphabetize(listOf(second, raw), true)
        assertEquals(listOf('A', 'B'), result.sections.map { it.letter })
        assertEquals(raw.id, result.items.first().id)
    }

    @Test
    fun albumRespectsDiscNumberBeforeTrackAndKeepsManualOrder() {
        val first = raw.copy(id = "a", discNumber = 1, trackNumber = 8)
        val second = raw.copy(id = "b", discNumber = 2, trackNumber = 1)
        val list = Playlist(name = "Deux disques")
        val rows = listOf(Member(list.id, "b", 0), Member(list.id, "a", 1))
        val media = listOf(first, second).associateBy { it.id }
        assertEquals(listOf(first, second), playlistEntries(list, rows, media))
        assertEquals(
            listOf(second, first),
            playlistEntries(list.copy(manualOrder = true), rows, media),
        )
    }
}
