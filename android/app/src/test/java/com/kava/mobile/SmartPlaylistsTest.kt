package com.kava.mobile

import org.junit.Assert.*
import org.junit.Test

class SmartPlaylistsTest {
    private fun song(id: String, sec: Long = 180, played: Long = 0) =
        Media(
            id = id,
            url = "",
            title = "Même nom",
            kind = Kind.AUDIO,
            phase = Phase.READY,
            uri = "content://test/$id",
            seconds = sec,
            lastPlayed = played,
            tags = """["Voyage","Cours"]""",
        )

    @Test
    fun dynamicViewsReactWithoutMutatingAQueueSnapshot() {
        val a = song("a", 1210).copy(position = 100, favorite = true)
        val b = song("b", 1210).copy(position = 0, favorite = true)
        val rule =
            LibraryFilter(
                Order.NEW,
                favorites = true,
                labels = setOf("Cours", "Voyage"),
                minimumSeconds = 1200,
                started = true,
            )
        val saved = rule.encodeRule(null)
        val original = listOf(a, b)
        val snapshot = viewTracks(saved, original, emptyList())
        assertEquals(listOf("a"), snapshot.map { it.id })
        val changed = listOf(a.copy(finished = true), b.copy(position = 100))
        assertEquals(listOf("b"), viewTracks(saved, changed, emptyList()).map { it.id })
        assertEquals(100L, snapshot.single().position)
        assertTrue(viewTracks("{bad", original, emptyList()).isEmpty())
        val unlisted = LibraryFilter(Order.NEW, unclassified = true)
        assertEquals(
            listOf("b"),
            viewTracks(unlisted.encodeRule(null), original, listOf(Member("list", "a", 1))).map {
                it.id
            },
        )
    }

    @Test
    fun correctedMetadataIsSearchableFromRestoredViews() {
        val a = song("a").copy(customTitle = "Épisode", customArtist = "Zoë")
        val view = LibraryFilter(Order.NEW, query = "zoe episode").encodeRule(null)
        assertEquals(listOf("a"), viewTracks(view, listOf(a), emptyList()).map { it.id })
    }

    @Test
    fun mergeUsesIdsAndPreservesTheTwoOriginalOrders() {
        val first = (1..10).map { song(it.toString()) }
        val second = (8..17).map { song(it.toString()) }
        val merged = mergePlaylists(first, second, false)
        assertEquals((1..17).map(Int::toString), merged.map { it.id })
        assertEquals(
            listOf("1", "8", "2", "9"),
            mergePlaylists(first, second, true).take(4).map { it.id },
        )
        assertEquals(10, first.size)
    }

    @Test
    fun timeBudgetPrefersUnplayedWholeLocalTracksAndReportsUnknowns() {
        val a = song("old", 100, 3000)
        val b = song("b", 60)
        val c = song("c", 40)
        val mix = composeForTime(listOf(a, b, c, song("x", 0), song("b", 60)), 100)
        assertEquals(listOf("b", "c"), mix.items.map { it.id })
        assertEquals(0L, mix.left)
        assertEquals(1, mix.unknown)
    }

    @Test
    fun duplicateAndVersionGroupsRemainSeparateUntilExplicitDecision() {
        val a = song("a").copy(url = "https://example.org/1", fileDigest = "1".repeat(64))
        val b = a.copy(id = "b", uri = "content://test/b")
        val c = song("c").copy(url = a.url, seconds = 90, fileDigest = "2".repeat(64))
        val d = song("d", 40)
        val video = c.copy(id = "e", kind = Kind.VIDEO, title = "Autre")
        assertEquals(Relation.VERSION, compareMedia(a, video))
        assertEquals(Relation.VERSION, compareLibrary(listOf(video, a)).single().relation)
        assertEquals(Relation.NONE, compareMedia(a, video.copy(sourcePart = "b")))
        assertEquals(Relation.IDENTICAL, compareMedia(a, b))
        assertEquals(Relation.VERSION, compareMedia(a, c))
        assertEquals(Relation.TITLE, compareMedia(a, d))
        assertEquals(Relation.NONE, compareMedia(a, d.copy(title = "Autre")))
    }
}
