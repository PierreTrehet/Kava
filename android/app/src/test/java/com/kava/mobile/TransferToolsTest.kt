package com.kava.mobile

import org.junit.Assert.*
import org.junit.Test

class TransferToolsTest {
    @Test
    fun reviewShowsEveryInputAndGroupsOnlyDistinctValidLinks() {
        val valid = (1..54).map { "https://example.org/video/$it" }
        val input =
            (valid + listOf("", "  ", valid[2], "ftp://example.org/file", "javascript:bad"))
                .joinToString("\n")
        val result = reviewBatch(input)
        assertEquals(54, result.valid.size)
        assertEquals(listOf(57), result.duplicates)
        assertEquals(listOf(58, 59), result.invalid)
        assertEquals(listOf(50, 4), result.groups.map { it.size })
        assertEquals(valid, result.groups.flatten().map { it.url })
        val report =
            result.report(
                mapOf(
                    2 to "private file C:\\path\\Alice https://token.example/secret password=secret"
                )
            )
        assertTrue("2" in report)
        assertFalse("https:" in report || "Alice" in report || "secret" in report)
    }

    @Test
    fun aNightWindowAndAnUnmeteredConnectionAreIndependentConditions() {
        val rule = TransferWindow(22 * 60, 6 * 60, true)
        assertEquals(60, rule.minutesUntilOpen(21 * 60))
        assertEquals(0, rule.minutesUntilOpen(60))
        assertEquals(16 * 60, rule.minutesUntilOpen(360))
        assertTrue(rule.blockReason(60, true, false).isNotBlank())
        assertTrue(rule.blockReason(60, false, true).isNotBlank())
        assertEquals("", rule.blockReason(60, true, true))
        assertEquals("", TransferWindow().blockReason(999, true, false))
    }

    @Test
    fun onlyQueuedTransfersMoveAndRelativeOrderIsDurable() {
        val one = Media(id = "one", url = "", title = "A", kind = Kind.AUDIO, created = 5)
        val busy = one.copy(id = "busy", phase = Phase.RUNNING)
        val two = one.copy(id = "two", created = 7)
        val three = two.copy(id = "three", created = 8)
        val reordered = prioritizeTransfers(listOf(one, busy, two, three), "three", null)
        assertEquals(listOf("three", "one", "two"), reordered.map { it.id })
        assertTrue(reordered.zipWithNext().all { (a, b) -> a.queueRank < b.queueRank })
        assertEquals(
            listOf("one", "three", "two"),
            prioritizeTransfers(reordered, "three", 1).map { it.id },
        )
    }

    @Test
    fun aSavedProfileNeverStartsAnythingAndKeepsItsFallbackRule() {
        val favorite =
            TransferProfile("Cours", Kind.AUDIO, Quality.MEDIUM, "m4a", "Étude", "list", false)
        assertEquals(favorite, transferProfiles(encodeProfiles(listOf(favorite))).single())
        val track = Track("v", "mp4", video = true, audio = false, 360, 1000, 0, "avc1", "")
        val video = Preview("Film", emptyList(), listOf(track))
        assertTrue(favorite.problem(video, emptyList()).isNotBlank())
        assertEquals(
            "",
            favorite
                .copy(kind = Kind.VIDEO, playlistId = "", fallback = true)
                .problem(video, emptyList()),
        )
    }
}
