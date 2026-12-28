package com.kava.mobile

import org.junit.Assert.*
import org.junit.Test

class TransferDecisionsTest {
    private val source =
        Candidate("https://example.org/film", "Tutoriel", seconds = 420, estimatedBytes = 100)

    @Test
    fun sourceResolutionTargetAndVerifiedFileStayIndependent() {
        val observed = source.copy(sourceHeight = 360, sourceSound = 0)
        val media =
            Media.queued(observed, DownloadChoice(), "", 1)
                .copy(
                    phase = Phase.READY,
                    actualHeight = 360,
                    actualSound = 0,
                    uri = "content://local/42",
                )
        val description = qualityDescription(media.choice(), observed, media)
        assertTrue("Cible 720p" in description && "source 360p" in description)
        assertTrue("fichier 360p sans son" in description)
        assertTrue("à vérifier" in qualityDescription(media.choice(), source))
        val explicit = qualityDescription(DownloadChoice(Kind.AUDIO, audioTrack = "abc"), source)
        assertTrue("abc" in explicit && "160 kb/s" in explicit)
    }

    @Test
    fun missingByteEstimatesNeverEraseKnownSpaceRequirements() {
        val estimate =
            estimateTransfer(
                listOf(source, source.copy(estimatedBytes = 0), source.copy(estimatedBytes = 300))
            )
        assertEquals(400L, estimate.known)
        assertEquals(1, estimate.unknown)
        assertTrue(estimate.insufficient(800))
        assertFalse(estimate.insufficient(1200))
    }

    @Test
    fun savedLinkSurvivesAnInterruptedCopyButAnImportCannotBeUnlinkedAsACopy() {
        val saved =
            Media.queued(source, DownloadChoice(), "", 1)
                .copy(
                    phase = Phase.READY,
                    savedLink = true,
                    favorite = true,
                    position = 65000,
                    customTitle = "Titre choisi",
                    hidden = true,
                )
        val pending =
            saved.forDownload(
                Media.queued(source, DownloadChoice(quality = Quality.HIGH), "Paris", 2)
            )
        assertTrue(pending.inLibrary && pending.playable)
        assertFalse(pending.availableLocally)
        assertEquals(Quality.HIGH, pending.quality)
        val cancelled = pending.withoutLocalCopy()
        assertEquals(saved.id, cancelled.id)
        assertEquals(saved.position, cancelled.position)
        assertEquals(saved.customTitle, cancelled.customTitle)
        assertTrue(cancelled.favorite && cancelled.onlineOnly)
        assertThrows(IllegalArgumentException::class.java) {
            saved.copy(imported = true).withoutLocalCopy()
        }
    }

    @Test
    fun repeatedIdsInTheSamePostDoNotCollideOrMergeAcrossEditions() {
        val x =
            source.copy(
                url = "https://x.com/author/status/123",
                sourcePart = "a",
                playlistIndex = 1,
            )
        val second = x.copy(playlistIndex = 2)
        assertNotEquals(x.identity(Kind.VIDEO), second.identity(Kind.VIDEO))
        val rows =
            listOf(x, second).map {
                Media.queued(it, DownloadChoice(), "", 1)
                    .copy(phase = Phase.READY, savedLink = true)
            }
        assertNotEquals(rows.first().queueKey(), rows.last().queueKey())
        assertNotEquals(rows.first().origin, rows.last().origin)
        assertEquals(2, reusableCopies(rows).size)
        val list = Playlist(name = "Post")
        val preview =
            Preview("Vidéos", listOf(x.copy(index = 1), second.copy(index = 2)), playlist = true)
        val report =
            preview.collectionReview(
                list,
                Kind.VIDEO,
                rows,
                listOf(Member(list.id, rows.first().id, 0)),
            )
        assertEquals(setOf(1), report.present)
        assertEquals(setOf(2), report.additions)
        assertNotEquals(x.identity(Kind.AUDIO), x.identity(Kind.VIDEO))
        assertNotEquals(x.identity(Kind.VIDEO), x.copy(sourcePart = "b").identity(Kind.VIDEO))
        assertNull(x.copy(sourcePart = "").identity(Kind.VIDEO))
    }

    @Test
    fun onlyACompleteReorderOfUniqueIdsAllowsCollectionPositionChanges() {
        val a = source.copy(sourcePart = "a", playlistIndex = 1)
        val b = source.copy(sourcePart = "b", playlistIndex = 2)
        val rows =
            listOf(a, b).map {
                Media.queued(it, DownloadChoice(), "", 1)
                    .copy(phase = Phase.READY, savedLink = true)
            }
        val movedA = a.copy(playlistIndex = 2)
        val movedB = b.copy(playlistIndex = 1)
        val copies = reusableCopies(rows)
        copies.matchReorderedParts(listOf(movedA), Kind.VIDEO)
        assertFalse(movedA.identity(Kind.VIDEO) in copies)
        copies.matchReorderedParts(listOf(a, movedA), Kind.VIDEO)
        assertFalse(movedA.identity(Kind.VIDEO) in copies)
        copies.matchReorderedParts(listOf(movedA, movedB), Kind.VIDEO)
        assertEquals(rows.first(), copies[movedA.identity(Kind.VIDEO)])
        assertEquals(rows.last(), copies[movedB.identity(Kind.VIDEO)])
    }

    @Test
    fun storiesKeepTheirIdentityAcrossChangesOfPositionEvenWithLegacyPositionFields() {
        val link = "https://www.instagram.com/stories/highlights/42/#kava-story=Abcd"
        val x = source.copy(url = link, sourcePart = "Abcd", playlistIndex = 1)
        assertEquals(x.identity(Kind.VIDEO), x.copy(playlistIndex = 2).identity(Kind.VIDEO))
        assertEquals(
            x.identity(Kind.VIDEO),
            x.copy(sourcePart = "", playlistIndex = 0).identity(Kind.VIDEO),
        )
        assertNotEquals(
            x.identity(Kind.VIDEO),
            x.copy(url = link.replace("Abcd", "Abce"), sourcePart = "Abce").identity(Kind.VIDEO),
        )
        val story = x.copy(url = "https://www.instagram.com/stories/example/123456789/")
        assertEquals(story.identity(Kind.VIDEO), story.copy(playlistIndex = 2).identity(Kind.VIDEO))
        val queued = Media.queued(story, DownloadChoice(), "", 1)
        assertEquals(queued.queueKey(), queued.copy(playlistIndex = 2).queueKey())
    }
}
