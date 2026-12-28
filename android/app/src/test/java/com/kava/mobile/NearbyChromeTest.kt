package com.kava.mobile

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Test

class NearbyChromeTest {
    private val page = "https://example.org/show"
    private fun packet(link: String) = NearbyItem.parse(
        JSONObject()
            .put("id", "a".repeat(32)).put("title", "Concert").put("kind", "video")
            .put("size", 0).put("version", "e".repeat(64)).put("seconds", 900)
            .put("part", 1).put("link", link).put("videoId", "kava-html5-v1-" + "a".repeat(64))
    )
    private val first = packet(page)
    private val second = first.copy(
        id = "b".repeat(32), part = 2, videoId = "kava-html5-v1-" + "b".repeat(64),
    )
    private val batch = NearbyBatch(
        "c".repeat(32), "Sélection Chrome", "chrome",
        listOf(second.id, first.id), emptyList(), null, "waiting", 1L,
    )

    @Test
    fun windowsEscapedSeparatorsKeepTheOriginalPageAndMediaIdentity() {
        val local = "$page?track=a:b&start=01:02:03"
        val original = requireNotNull(packet(local).candidate)
        for (colon in listOf("%3A", "%3a")) {
            val incoming = packet("$page?track=a${colon}b&start=01${colon}02${colon}03")
            assertEquals(local, incoming.link)
            assertEquals(local, Links.stable(incoming.link))
            val received = requireNotNull(incoming.candidate)
            assertEquals(original.identity(Kind.VIDEO), received.identity(Kind.VIDEO))
            assertNotEquals(received.identity(Kind.AUDIO), received.identity(Kind.VIDEO))
            assertNotEquals(second.copy(link = local).candidate!!.identity(Kind.VIDEO),
                received.identity(Kind.VIDEO))
            assertNotEquals(packet("$page?track=a${colon}c&start=01:02:03").candidate!!.identity(Kind.VIDEO),
                received.identity(Kind.VIDEO))
        }
    }

    @Test
    fun theOnlyNewEscapeIsASafeSeparatorInsideAPublicParameterValue() {
        for (value in listOf(
            "a%26b", "a%253Ab", "a%3Db", "a%3Ab%26token=x", "a%3A%2Fb", "a%3A%5Cb",
            "a%3A..", "a%3A%62", "https%3Aother.example", "https%3A//other.example",
            "http%3A%2F%2Fother.example", "file%3Ahidden", "content%3Ahidden", "javascript%3Ax",
            "token%3Ahidden", "user%3Apassword", "user%3Apw%40other.example", "a%3Ab%0D",
        )) assertNull(value, packet("$page?track=$value").candidate)
        for (raw in listOf(
            "$page?token=a%3Ab", "$page?tr%3Aack=a", "$page?track=a%3Ab&auth=value",
            "https://user%3Apassword@example.org/show?track=a%3Ab",
            "https://127.0.0.1/show?track=a%3Ab", "https://pc.local/show?track=a%3Ab",
        )) assertNull(raw, packet(raw).candidate)
    }

    @Test
    fun perTitleMenusKeepTheirBatchAndOnlyTheExplicitTitleEvenAfterRestart() {
        for (mode in NearbyMode.entries) {
            val selected = second.menuSelection(mode, batch)
            assertEquals(listOf(second.id), selected.ids)
            assertEquals(batch.id, selected.batch)
            assertEquals(mode, selected.mode)
            assertEquals(selected, NearbySelection.decode(selected.encoded()))
            assertEquals("", second.copy(shared = true).menuSelection(mode, null).batch)
        }
    }

    @Test
    fun sameNameAndDurationRemainDistinguishableInTheInboxAndInSourceOrder() {
        val swapped = listOf(second, first)
        val names = swapped.nearbyTitles()
        assertEquals("Nº 2 · Concert", names.getValue(second.id))
        assertEquals("Nº 1 · Concert", names.getValue(first.id))
        assertNotEquals(first.candidate!!.identity(first.kind), second.candidate!!.identity(second.kind))
        val others = listOf(first, second.copy(part = first.part, link = "https://example.org/other"))
        assertEquals(2, others.nearbyTitles().values.toSet().size)
        val variants = listOf(second.copy(kind = Kind.AUDIO, part = 1), first)
        assertEquals(2, variants.nearbyTitles().values.toSet().size)
        assertFalse(names.values.any { it.contains("https://") || it.contains("html5") })
    }

    @Test
    fun partialReceiptNamesTheCountBeforeSubmitting() {
        assertEquals("Recevoir 1 sur 2", batch.confirmReceipt(1))
        assertEquals("Recevoir", batch.confirmReceipt(2))
        assertEquals("Recevoir", (null as NearbyBatch?).confirmReceipt(1))
    }

    @Test
    fun aChromeStoryUsesItsStableIdNotADriftingPosition() {
        val tray = "https://www.instagram.com/stories/demo/"
        val story = first.copy(link = tray, part = 9, videoId = "B")
        val candidate = requireNotNull(story.candidate)
        assertEquals(tray + "1/", candidate.url)
        assertEquals(0, candidate.playlistIndex)
        assertEquals("", candidate.sourcePart)
        assertEquals(candidate, story.copy(part = 6).candidate)
        assertNull(story.copy(videoId = "invalid.value").candidate)
    }

    @Test
    fun highlightsKeepTheirOwnSelectedCodeAndNeverGuessTheFirstItem() {
        val collection = "https://www.instagram.com/stories/highlights/123/"
        val story = first.copy(link = collection, part = 7, videoId = "B")
        val exact = collection + "#kava-story=B"
        assertEquals(exact, story.candidate?.url)
        assertEquals(0, story.candidate?.playlistIndex)
        assertEquals(exact, story.copy(link = exact, part = 0, videoId = "").candidate?.url)
        assertNull(story.copy(link = exact, videoId = "C").candidate)
        assertNull(story.copy(part = 0, videoId = "").candidate)
    }

    @Test
    fun onlyTheIdentifiedHighlightCanBeResolvedAsASinglePlayableVideo() {
        val collection = "https://www.instagram.com/stories/highlights/123/"
        val exact = collection + "#kava-story=B_y"
        fun item() = JSONObject(
            """{"id":"B_y","title":"Concert","formats":[
                {"format_id":"sd","ext":"mp4","vcodec":"avc1","acodec":"aac"}
            ]}"""
        )
        assertThrows(KavaError::class.java) { parsePreview(collection, item()) }
        assertThrows(KavaError::class.java) { parsePreview(exact, item().put("id", "C")) }
        assertThrows(KavaError::class.java) { parsePreview(exact, item().put("has_drm", true)) }
        assertThrows(KavaError::class.java) {
            parsePreview(exact, item().apply { getJSONArray("formats").getJSONObject(0).put("acodec", "none") })
        }
        val preview = parsePreview(exact, item())
        assertFalse(preview.playlist)
        assertEquals(exact, preview.items.single().url)
    }
}
