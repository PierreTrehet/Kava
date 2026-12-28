package com.kava.mobile

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class LinkIdentityTest {
    @Test
    fun durableLinksNeverRetainPrivateTickets() {
        for (url in
            listOf(
                "https://host.test/item?access_token=secret",
                "https://cdn.test/image?%73ig=secret",
                "https://cdn.test/content?Expires=123",
                "https://user:pass@host.test/",
                "http://192.168.1.20/video",
                "https://a.local/file",
                "https://video.example.org/token/secret",
                "https://cdn.test/file?policy=abc",
                "https://i.cdninstagram.com/media",
            )) assertNull(url, Links.stable(url))
        assertEquals(
            "https://www.youtube.com/watch?v=123456789ab",
            Links.stable("https://www.youtube.com/watch?v=123456789ab&si=affiliate#t=21"),
        )
        val highlight = "https://www.instagram.com/stories/highlights/42/#kava-story=Abcd"
        assertEquals(highlight, Links.stable(highlight))
    }

    @Test
    fun distinctVideosRemainSelectableAndRenamedCollectionKeepsItsPublicPage() {
        val url = "https://x.com/example/status/456"
        val preview =
            parsePreview(
                url,
                JSONObject(
                    """{"title":"Collection", "entries":[
            {"title":"A","id":"media01"}, {"title":"B","id":"media02"}
        ]}"""
                ),
            )
        assertEquals(listOf("media01", "media02"), preview.items.map { it.sourcePart })
        assertEquals(url, preview.defaultPlaylist(emptyList())!!.sourceUrl)
        val renamed = Playlist(name = "Photographie", sourceKey = preview.sourceKey)
        val updated = preview.defaultPlaylist(listOf(renamed))!!
        assertEquals(renamed.id, updated.id)
        assertEquals(url, updated.sourceUrl)
    }

    @Test
    fun authenticatedAndSessionErrorsDoNotTurnIntoDiagnosticLeaks() {
        val reason =
            engineError(
                    "ERROR: unknown while opening C:\\Private\\Alice\\file cookie=ABC file:/data/Local"
                )
                .message
                .orEmpty()
        assertFalse("Alice" in reason || "ABC" in reason || "Local" in reason)
    }
}
