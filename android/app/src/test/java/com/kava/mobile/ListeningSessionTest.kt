package com.kava.mobile

import org.junit.Assert.*
import org.junit.Test

class ListeningSessionTest {
    private fun media(id: String, local: Boolean = true) =
        Media(
            id = id,
            url = "",
            title = "Confidentiel",
            kind = Kind.AUDIO,
            uri = if (local) "content://media/$id" else null,
            phase = Phase.READY,
        )

    @Test
    fun unavailableEntriesNeverShiftTheCurrentPositionToTheWrongEdition() {
        val saved = ListeningSession(listOf("a", "absent", "b", "missing"), "b", 152000, true, 2)
        val restored = saved.restore(listOf(media("a"), media("b"), media("missing", false)))
        assertEquals(listOf("a", "b"), restored.items.map { it.id })
        assertEquals(1, restored.current)
        assertEquals(152000L, restored.position)
        assertEquals(2, restored.unavailable)
        val withoutCurrent = saved.restore(listOf(media("a")))
        assertEquals(0L, withoutCurrent.position)
    }

    @Test
    fun removingOrLosingCurrentEntryPrefersTheFollowingTitleWithoutMovingItsPosition() {
        val saved = ListeningSession(listOf("a", "b", "c"), "b", 8500, true, 2)
        val rows = listOf(media("a"), media("c"))
        val restored = saved.restore(rows)
        assertEquals("c", restored.items[restored.current].id)
        assertEquals(0L, restored.position)
        val next = saved.without(setOf("b"))
        assertEquals(ListeningSession(listOf("a", "c"), "c", 0L, true, 2), next)
        assertEquals(saved.copy(ids = listOf("a", "b")), saved.without(setOf("c")))
        assertTrue(next.without(setOf("a", "c")).ids.isEmpty())
        assertEquals(0L, saved.restore(listOf(media("b").copy(seconds = 5))).position)
    }

    @Test
    fun aPausedPrivateSessionCannotBePersistedByAStopAfterReturningToNormalMode() {
        val privacy = PlaybackPrivacy()
        assertTrue(privacy.visible("normal", false))
        privacy.hide(listOf("a", "b"))
        assertFalse(privacy.visible("a", false))
        assertFalse(privacy.visible("b", false))
        assertFalse(privacy.visible("normal", true))
        privacy.started("a", true)
        assertFalse(privacy.visible("a", false))
        privacy.started("b", false)
        assertTrue(privacy.visible("b", false))
        assertFalse(privacy.visible("a", false))
    }

    @Test
    fun manualFileOrderSupportsMixedMediaWithoutIncludingTicketsOrTransientStreams() {
        val queue = listOf("b", "temp", "a", "c", "pc", "missing")
        val input =
            listOf(
                media("a"),
                media("temp", false).copy(url = "https://example.org/a"),
                media("b").copy(kind = Kind.VIDEO),
                media("c", false).copy(url = "https://example.org/c", savedLink = true),
                media("pc").copy(uri = "kava-nearby://remote/file"),
                media("missing").copy(missing = true),
            )
        assertEquals(listOf("b", "a", "c"), queueEntries(queue, input).map { it.id })
        assertEquals(listOf("c"), queueEntries(queue.drop(3), input).map { it.id })
    }

    @Test
    fun restoreAcceptsSavedLinksButNoTemporaryEndpoint() {
        val saved = ListeningSession(listOf("a", "b", "c"), "a", 1500, false, 0)
        val restored =
            saved.restore(
                listOf(
                    media("a", false).copy(url = "https://example.org/video", savedLink = true),
                    media("b").copy(phase = Phase.RUNNING, progressive = true),
                    media("c").copy(uri = "kava-nearby://remote/file"),
                )
            )
        assertEquals(listOf("a"), restored.items.map { it.id })
        assertEquals(1500L, restored.position)
    }
}
