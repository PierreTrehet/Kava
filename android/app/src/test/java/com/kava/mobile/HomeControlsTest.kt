package com.kava.mobile

import org.junit.Assert.*
import org.junit.Test

class HomeControlsTest {
    private val row =
        Media(
            id = "private_id",
            url = "https://example.com/private",
            title = "Cours privé",
            uri = "content://local/file",
            phase = Phase.READY,
            kind = Kind.VIDEO,
        )
    private val chosen = Playlist(id = "first", name = "Famille", pinned = true)
    private val second = Playlist(id = "second", name = "Autre", pinned = true)

    @Test
    fun widgetNeverFallsBackToAnotherPlaylistWhenTheSelectedOneDisappears() {
        val data = homeLabels(row, listOf(second), chosen.id, false)
        assertEquals("Cours privé", data.title)
        assertEquals("Choisir une playlist", data.playlist)
        assertNull(data.selected)
        assertEquals(second.id, homeLabels(row, listOf(second), "", false).selected)
    }

    @Test
    fun privateWidgetHasNoIdentifyingText() {
        val view = homeLabels(row, listOf(chosen), chosen.id, true)
        assertEquals("Kava", view.title)
        assertFalse(view.playlist.contains("Famille"))
        assertFalse(view.title.contains("privé"))
    }

    @Test
    fun autoPictureRequiresAVisiblePlayingVideoAndRespectsTheExitPreference() {
        assertTrue(
            canAutoPicture(row.kind, playing = true, full = true, enabled = true, casting = false)
        )
        assertFalse(canAutoPicture(row.kind, false, true, true, false))
        assertFalse(canAutoPicture(row.kind, true, false, true, false))
        assertFalse(canAutoPicture(row.kind, true, true, false, false))
        assertFalse(canAutoPicture(row.kind, true, true, true, true))
        assertFalse(canAutoPicture(Kind.AUDIO, true, true, true, false))
    }
}
