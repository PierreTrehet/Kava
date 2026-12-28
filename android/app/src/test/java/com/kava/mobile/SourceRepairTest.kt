package com.kava.mobile

import org.junit.Assert.*
import org.junit.Test

class SourceRepairTest {
    @Test
    fun aReorderedPostCannotValidateTheNewVideoAtThePreviousPosition() {
        val part =
            Candidate(
                "https://x.com/example/status/42",
                "B",
                playlistIndex = 2,
                sourcePart = "video.B",
            )
        val args = DownloadChoice().arguments(java.io.File("test"), 2, sourcePart = part.sourcePart)
        assertEquals("2", args[args.indexOf("--playlist-items") + 1])
        assertTrue(args[args.indexOf("--match-filters") + 1].contains("id~=^video[.]B$"))
        assertTrue(args.any { it.startsWith("before_dl:KAVA_INFO:") && it.contains("{id,") })
        assertThrows(KavaError::class.java) { part.checkExtractedId("video.A") }
        assertThrows(KavaError::class.java) { part.checkExtractedId(null) }
        part.checkExtractedId("video.B")
        val moved = part.copy(playlistIndex = 1)
        val other = part.copy(title = "A", sourcePart = "video.A")
        val saved =
            Media.queued(part, DownloadChoice(), "", 1).copy(phase = Phase.READY, savedLink = true)
        assertEquals(moved, saved.confirmedPart(listOf(moved, other)))
        assertThrows(KavaError::class.java) { saved.confirmedPart(listOf(part, moved)) }
        assertThrows(KavaError::class.java) { saved.confirmedPart(listOf(other)) }
        assertThrows(IllegalArgumentException::class.java) {
            saved.forDownload(Media.queued(other, DownloadChoice(), "", 1))
        }
        val story =
            Candidate("https://www.instagram.com/stories/highlights/42/#kava-story=Abcd", "Story")
        assertThrows(KavaError::class.java) { story.checkExtractedId("Abce") }
        story.checkExtractedId("Abcd")
        Candidate("https://example.org/single", "Direct").checkExtractedId(null)
    }

    private val original =
        Media(
            id = "stable-id",
            url = "https://example.org/old",
            kind = Kind.VIDEO,
            title = "Titre initial",
            phase = Phase.READY,
            customTitle = "Mon choix",
            customCover = "cover-id",
            position = 21_000L,
            favorite = true,
            savedLink = true,
            playlistIndex = 4,
            sourcePart = "episode",
            videoTrack = "123",
        )
    private val next = Candidate("https://example.org/new", "Titre modifié", seconds = 99L)

    @Test
    fun replacingAnOnlineSourceKeepsTheCardAndInvalidatesItsPreparedDecoder() {
        val repaired = original.withNewLink(next, original)
        assertEquals(original.id, repaired.id)
        assertEquals(original.title, repaired.title)
        assertEquals("Mon choix", repaired.withReadableTags().title)
        assertEquals(original.customCover, repaired.customCover)
        assertEquals(original.position, repaired.position)
        assertTrue(repaired.favorite)
        assertEquals(next.url, repaired.url)
        assertEquals("", repaired.videoTrack)
        val old = "kava-stream://media/stable-id"
        val live = repaired.replacementUri(old, sourceChanged = true, attached = true)
        assertNotNull(live)
        assertNotEquals(old, live)
        assertTrue(live!!.startsWith("$old?"))
        assertFalse(live.contains("example.org"))
    }

    @Test
    fun aNewLinkNeverReopensAnUnchangedLocalDecoderButAnImportedMoveDoes() {
        val old = "content://media/test/8"
        val copy = original.copy(uri = old)
        val repaired = copy.withNewLink(next, copy)
        assertNull(repaired.replacementUri(old, sourceChanged = true, attached = false))
        assertEquals(
            old,
            repaired.replacementUri(
                "kava-stream://media/stable-id",
                sourceChanged = true,
                attached = true,
            ),
        )
        val relocated = repaired.copy(uri = "content://media/test/9", imported = true)
        assertEquals(
            relocated.uri,
            relocated.replacementUri(old, sourceChanged = false, attached = false),
        )
        assertNull(relocated.replacementUri(relocated.uri, sourceChanged = false, attached = false))
    }

    @Test
    fun protectedOrChangedSourcesCannotBeOverwrittenFromAStaleSheet() {
        assertThrows(KavaError::class.java) {
            original.copy(url = "https://example.org/other").withNewLink(next, original)
        }
        assertThrows(KavaError::class.java) {
            original.copy(playlistIndex = 1).withNewLink(next, original)
        }
        assertThrows(KavaError::class.java) {
            original.copy(imported = true).withNewLink(next, null)
        }
        assertThrows(KavaError::class.java) { original.withNewLink(null, original) }
        val copy = original.copy(uri = "content://media/test/8")
        val local = copy.withNewLink(null, copy)
        assertEquals(copy.uri, local.uri)
        assertFalse(local.savedLink)
        assertEquals("", local.url)
    }
}
