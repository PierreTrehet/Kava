package com.kava.mobile

import org.junit.Assert.*
import org.junit.Test

class CollectionReviewTest {
    private val list =
        Playlist(id = "first", name = "Renommée", manualOrder = true, sourceKey = "key")
    private val present = Candidate("https://example.org/first", "Présent", index = 2)
    private val known = Candidate("https://example.org/known", "Ailleurs", index = 1)
    private val fresh = Candidate("https://example.org/new", "Nouveau", index = 5)
    private val older = Candidate("https://example.org/older", "Disparu", index = 3)

    private fun copy(item: Candidate, kind: Kind = Kind.VIDEO) =
        Media.queued(item, DownloadChoice(kind), "", 10)
            .copy(phase = Phase.READY, uri = "content://sample/" + item.index)

    private val preview =
        Preview("Original", listOf(known, present, fresh), playlist = true, sourceKey = "key")

    @Test
    fun onlyAbsentSourceEntriesCountAndOnlyAfterTheLastPage() {
        val rows =
            listOf(
                copy(present),
                copy(known),
                copy(fresh, Kind.AUDIO),
                copy(older),
                copy(older.copy(url = "https://example.org/manual")),
            )
        val members =
            listOf(
                Member("first", rows[0].id, 1, "auto1"),
                Member("other", rows[1].id, 2, "auto2"),
                Member("first", rows[2].id, 3, "auto3"),
                Member("first", rows[3].id, 0, "auto4"),
                Member("first", rows[4].id, 7),
            )
        val review = preview.collectionReview(list, Kind.VIDEO, rows, members)
        assertEquals(setOf(2), review.present)
        assertEquals(setOf(1, 5), review.additions)
        assertEquals(listOf("Disparu"), review.absent.map { it.title })
        val partial = preview.copy(hasMore = true).collectionReview(list, Kind.VIDEO, rows, members)
        assertFalse(partial.complete)
        assertTrue(partial.absent.isEmpty())
        assertTrue(
            preview
                .collectionReview(list.copy(id = "other2"), Kind.VIDEO, rows, members)
                .present
                .isEmpty()
        )
    }

    @Test
    fun aPastedGroupRetainsRepeatedAddressesBeforeNormalization() {
        val link = "https://example.org/course"
        assertNull(Links.batchText("Une recommandation\n$link"))
        assertEquals(listOf(2), reviewBatch(Links.batchText("$link $link")!!).duplicates)
        val source = (1..54).joinToString("\n") { "$link/$it" } + "\ninvalid\n$link/1"
        val report = reviewBatch(Links.batchText(source)!!)
        assertEquals(listOf(50, 4), report.groups.map { it.size })
        assertEquals(listOf(55), report.invalid)
        assertEquals(listOf(56), report.duplicates)
        assertFalse(report.report(mapOf(1 to "Erreur à $link")).contains("https://"))
    }
}
