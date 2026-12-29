package com.kava.mobile

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class NearbyWebStreamTest {
    private val url = "https://www.youtube.com/watch?v=KavaVideo01"
    private fun page() = JSONObject().put("url", url).put("videoId", "KavaVideo01")
    private fun wire(web: JSONObject = page()) = JSONObject()
        .put("id", "a".repeat(32)).put("version", "b".repeat(64)).put("title", "Mes images")
        .put("kind", "video").put("size", 0L).put("format", "").put("seconds", 240L)
        .put("stream", false).put("streaming", true).put("shared", false).put("artwork", true)
        .put("webStream", web)
    private fun ui(card: NearbyItem) = NearbyUi(connected = true, checkedAt = 123L,
        catalog = NearbyCatalog(items = mapOf(card.id to card)))

    @Test
    fun aSavedPcPageIsPlayableWithoutACopyOrReceiptAndRequiresTheLiveGrant() {
        val card = NearbyItem.parse(wire())
        val live = ui(card)
        val rows = MediaShelf.from(emptyList())
        val pc = live.libraryRows(rows, LibraryDeviceFilter.PC)
        assertEquals(1, pc.size)
        val media = pc.single()
        assertTrue(media.fromPc && media.onlineOnly && media.playable && !media.availableLocally)
        assertEquals(url, media.url)
        assertNull(media.uri)
        assertTrue(live.canPlayPc(media.id))
        assertNotNull(live.posterCard(media.id))
        assertEquals(pc, live.libraryRows(rows, LibraryDeviceFilter.ALL))
        assertTrue(live.libraryRows(rows, LibraryDeviceFilter.PHONE).isEmpty())
        assertFalse(card.file || card.castableFromPc || card.stream || card.shared)
        assertNull(card.candidate)
        val offline = live.copy(connected = false)
        assertTrue(offline.libraryRows(rows, LibraryDeviceFilter.ALL).isEmpty())
        assertTrue(pc.playableQueue(offline).isEmpty())
        assertNull(offline.posterCard(media.id))
    }

    @Test
    fun onlyTheSamePlayableLocalEditionHidesAPcLink() {
        val card = NearbyItem.parse(wire())
        val live = ui(card)
        val local = card.asMedia(0L).copy(id = "local", url = "https://youtu.be/KavaVideo01")
        fun remote(vararg items: Media) = live.libraryRows(MediaShelf.from(items.toList()), LibraryDeviceFilter.PC)
        assertTrue(remote(local).isEmpty())
        assertTrue(remote(local.copy(uri = "content://library/1", fileName = "video.mp4", seconds = 242)).isEmpty())
        for (different in listOf(local.copy(kind = Kind.AUDIO), local.copy(seconds = 243),
            local.copy(url = "https://youtu.be/KavaVideo02"), local.copy(missing = true),
            local.copy(playlistIndex = 1, sourcePart = "other"))) {
            assertEquals(card.playbackId, remote(different).single().id)
        }
        assertTrue(live.libraryRows(MediaShelf.from(listOf(local)), LibraryDeviceFilter.ALL).single() == local)
    }

    @Test
    fun aLiveLinkAndAnOfferedPageHaveIndependentLifetimes() {
        val card = NearbyItem.parse(wire().put("shared", true).put("link", url))
        val live = ui(card)
        assertEquals(url, live.webMedia(card.playbackId)?.url)
        val expired = live.playbackFailed(card.playbackId, NearbyHttp(410))
        assertNull(expired.webMedia(card.playbackId))
        assertFalse(expired.canPlayPc(card.playbackId))
        assertEquals(url, expired.catalog.items.getValue(card.id).candidate?.url)
        assertFalse(expired.catalog.items.getValue(card.id).file)
        val offered = NearbyItem.parse(wire().put("streaming", false).put("link", url).put("shared", true))
        assertNotNull(offered.candidate)
        assertFalse(ui(offered).canPlayPc(offered.playbackId))
        assertNotNull(castProblem(card.asMedia(0)))
    }

    @Test
    fun aSelectedPostVideoAndAHighlightKeepTheirPlayerWhenResolved() {
        val key = "kava-html5-v1-" + "a".repeat(64)
        val pinned = "https://www.instagram.com/stories/highlights/22/#kava-story=B_2"
        val story = NearbyItem.parse(wire(JSONObject().put("url", pinned)))
        assertEquals(pinned, story.webCandidate?.url)
        val post = NearbyItem.parse(wire(JSONObject().put("url", "https://x.com/public/status/123")
            .put("part", 2).put("videoId", "code123")))
        assertEquals(2, post.asMedia(0).playlistIndex)
        assertEquals("code123", post.asMedia(0).sourcePart)
        val player = NearbyItem.parse(wire(JSONObject().put("url", "https://example.org/page").put("videoId", key)))
        val media = player.asMedia(0)
        assertEquals(1, media.playlistIndex)
        assertEquals(key, media.sourcePart)
        assertFalse(media.phoneStreamable)
        assertTrue(ui(player).libraryRows(MediaShelf.from(listOf(media.copy(id = "other", playlistIndex = 9))),
            LibraryDeviceFilter.PC).isEmpty())
        assertNotNull(ui(player).webMedia(player.playbackId))
        assertNull(ui(player.copy(version = "c".repeat(64))).webMedia(player.playbackId))
    }

    @Test
    fun malformedPrivateOrMixedWebSourcesCannotBecomePlaybackOrCopyGrants() {
        val bad = listOf(
            "http://example.org/file", "https://a.local/track", "https://example.org/clip?token=private",
            "https://0x7f.0x0.0x0.0x1/clip", "https://user:pass@example.org/", "https://example.org/path%2Ftoken",
            "https://www.instagram.com/stories/highlights/22/", "https://example.org/player#kava-story=abc",
            "https://example.org/%2574oken", "https://www.youtube.com/playlist?list=ABC",
        ).map { wire(JSONObject().put("url", it)) } + listOf(
            wire().put("size", 42), wire().put("stream", true), wire().put("format", "mp4"),
            wire().put("streaming", false), wire().put("streaming", "true"),
            wire(page().put("part", "2")), wire(page().put("part", 0)), wire(page().put("part", 1.5)),
            wire(page().put("part", 2).put("videoId", JSONObject.NULL)), wire(page().put("videoId", "a/b")),
            wire(page().put("videoId", "kava-html5-broken")),
            wire(JSONObject().put("url", "https://www.instagram.com/stories/highlights/22/#kava-story=abc")
                .put("videoId", "def")),
        )
        for (row in bad) {
            val card = NearbyItem.parse(row)
            assertNull(row.toString(), card.webCandidate)
            assertNull(card.candidate)
            assertFalse(card.playableFromPc)
            assertTrue(ui(card).libraryRows(MediaShelf.from(emptyList()), LibraryDeviceFilter.PC).isEmpty())
        }
    }
}
