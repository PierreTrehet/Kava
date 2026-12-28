package com.kava.mobile

import org.junit.Assert.*
import org.junit.Test

class OfflineReadinessTest {
    private val local =
        Media(
            id = "A",
            url = "",
            title = "Présent",
            kind = Kind.AUDIO,
            seconds = 120,
            uri = "content://a",
            phase = Phase.READY,
            size = 100,
        )
    private val link =
        local.copy(
            id = "B",
            url = "https://example.org/page",
            title = "En ligne",
            uri = null,
            savedLink = true,
            size = 0,
            estimatedBytes = 200,
        )

    @Test
    fun repeatsDoNotInflateTotalsAndLossOfPermissionDoesNotDeleteRows() {
        val missing = local.copy(id = "C", uri = "content://c", missing = true)
        val review = offlineReview(listOf(local, link, missing, local, link))
        assertEquals(1, review.ready.size)
        assertEquals(listOf(link), review.downloads)
        assertEquals(listOf(missing), review.access)
        assertEquals(600L, review.estimate.peak)
        assertTrue(review.estimate.insufficient(500))
    }

    @Test
    fun timeAndSpaceBudgetsNeverAssumeZeroForUnknownDurationsOrSizes() {
        val unknown = link.copy(id = "D", seconds = 0, estimatedBytes = 0)
        val large = link.copy(id = "E", estimatedBytes = 123456789L)
        val rows = listOf(local, unknown, large, link)
        val budget = offlineReview(rows, seconds = 240, bytes = 320)
        assertEquals(listOf(local, link), budget.selection)
        assertEquals(2, budget.excluded.size)
        assertEquals(200L, budget.estimate.known)
        assertEquals(1, offlineReview(rows).estimate.unknown)
    }

    @Test
    fun checkingAnExistingPathKeepsEarlierEvidenceAndRequiresTheRightBytes() {
        val a = local.copy(fileDigest = "a".repeat(64))
        val same = FileEvidence(a.size, a.fileDigest)
        val replaced = FileEvidence(a.size, "b".repeat(64))
        val missing = a.copy(missing = true)
        assertEquals(missing, a.checkedLocation(a.size, replaced))
        assertEquals(missing, a.checkedLocation(a.size + 1, same))
        assertEquals(missing, a.checkedLocation(a.size, same.copy(bytes = a.size + 1)))
        assertEquals(missing, a.checkedLocation(0))
        assertEquals(missing, a.checkedLocation(a.size))
        assertEquals(a, missing.checkedLocation(-1, same))
        assertEquals(a, local.checkedLocation(a.size, same))
        assertEquals(local, local.checkedLocation(a.size))
        assertEquals(local.copy(missing = true), local.checkedLocation(a.size + 1))
        assertEquals(local.copy(missing = true), local.checkedLocation(-1))
    }

    @Test
    fun aDeliberateReplacementRequiresAConfirmedComparisonAndRetainsTheClassification() {
        val old = local.copy(missing = true, favorite = true, position = 25, fileDigest = "a".repeat(64))
        val match = local.copy(id = "other", uri = "content://new", fileDigest = old.fileDigest)
        val replacement = match.copy(fileDigest = "b".repeat(64))
        assertFalse(old.isDifferentEdition(match))
        assertTrue(old.isDifferentEdition(replacement))
        assertTrue(old.isDifferentEdition(match.copy(size = old.size + 10)))
        assertEquals(old.fileDigest, old.withVerifiedLink(match, false).fileDigest)
        assertTrue(runCatching { old.withVerifiedLink(replacement, false) }.isFailure)
        assertTrue(runCatching { old.withVerifiedLink(replacement.copy(fileDigest = ""), true) }.isFailure)
        val accepted = old.withVerifiedLink(replacement, true)
        assertEquals(old.id, accepted.id)
        assertEquals(old.position, accepted.position)
        assertEquals(replacement.fileDigest, accepted.fileDigest)
        assertTrue(accepted.imported && accepted.availableLocally && accepted.favorite)
    }

    @Test
    fun changedContentCannotReplaceTheOriginalInAnExportPlan() {
        val original = local.copy(fileName = "A.mp3", fileDigest = "a".repeat(64))
        val input = listOf(PlaylistSummary(Playlist(name = "Liste"), listOf(original), 0))
        for (candidate in listOf(
            original.copy(size = original.size + 1),
            original.copy(fileDigest = "b".repeat(64)),
            original.copy(uri = "content://other"),
        )) {
            val plan = preparePortable(input, mapOf(original.id to candidate))
            assertEquals(1, plan.excluded)
            assertTrue(plan.manifest.media.isEmpty())
        }
    }

    @Test
    fun aStoredDigestDoesNotProveTheMissingCopyIsIdentical() {
        val original = local.copy(fileDigest = "a".repeat(64))
        val missing = original.copy(id = "B", uri = "content://b", missing = true)
        assertNotEquals(Relation.IDENTICAL, compareMedia(original, missing))
        assertTrue(compareLibrary(listOf(original, missing.copy(title = "Autre"))).isEmpty())
    }

    @Test
    fun portableExportPreservesOrderAndSharesTheSameFileAcrossLists() {
        val a = local.copy(fileName = "A.mp3", fileDigest = "a".repeat(64))
        val b = local.copy(id = "B", fileName = "B.mp3", fileDigest = "b".repeat(64))
        val mix =
            listOf(
                PlaylistSummary(Playlist(name = "Liste A"), listOf(b, a, b), 0),
                PlaylistSummary(Playlist(name = "Liste B"), listOf(a), 0),
            )
        val export = preparePortable(mix, mapOf("A" to a, "B" to b))
        assertEquals(200L, export.bytes)
        assertEquals(listOf("001", "002"), export.manifest.playlists.first().mediaIds)
        assertEquals(listOf("002"), export.manifest.playlists.last().mediaIds)
    }
}
