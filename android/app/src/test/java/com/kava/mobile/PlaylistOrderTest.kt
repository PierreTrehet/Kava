package com.kava.mobile

import org.junit.Assert.*
import org.junit.Test

class PlaylistOrderTest {
    @Test
    fun trackNumbersComeFromTagsOrAnUnambiguousPrefix() {
        assertEquals(2, taggedTrackNumber("02/17"))
        assertEquals(12, taggedTrackNumber("12"))
        assertEquals(0, taggedTrackNumber("0"))
        assertEquals(0, taggedTrackNumber(null))
        assertEquals(3, trackNumber(3, "01 - Titre", "02 - Artiste.mp3"))
        assertEquals(11, trackNumber(0, "11. Finale", ""))
        assertEquals(1, trackNumber(0, "Ouverture", "01 - Titre.mp3"))
        assertEquals(7, trackNumber(0, "[07] Concert", ""))
        assertNull(trackNumber(0, "1999 - Prince", "1984.mp3"))
        assertNull(trackNumber(0, "7ème ciel", "10cc - Titre.mp3"))
    }

    @Test
    fun sortsNumericallyLeavingUnnumberedSlotsAndManualPlaylistsInPlace() {
        val names = listOf("10 Fin", "Sans numéro", "2 - Deux", "01 Un", "02 Bis")
        val numbers = names.associateWith { trackNumber(0, it, "") }
        assertEquals(
            listOf("01 Un", "Sans numéro", "2 - Deux", "02 Bis", "10 Fin"),
            orderedTracks(names, false) { numbers[it] },
        )
        assertEquals(names, orderedTracks(names, true) { numbers[it] })
        assertEquals(names, orderedTracks(names, false) { null })
    }
}
