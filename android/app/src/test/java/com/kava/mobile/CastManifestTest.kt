package com.kava.mobile

import org.junit.Assert.*
import org.junit.Test

class CastManifestTest {
    private val root = "https://media.example.org/series/master.m3u8"
    private val master =
        "#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,URI=\"sound.m3u8\"\n" +
            "#EXT-X-STREAM-INF:BANDWIDTH=42000\nvideo.m3u8"
    private val film = "#EXTM3U\n#EXTINF:6,\npart.ts\n#EXT-X-ENDLIST"

    @Test
    fun onlyClearOnDemandPlaylistsCanBeForwarded() {
        val visited = mutableListOf<String>()
        inspectCastManifest(root) { url ->
            visited += url
            if (url == root) master else film
        }
        assertEquals(
            setOf(
                root,
                "https://media.example.org/series/video.m3u8",
                "https://media.example.org/series/sound.m3u8",
            ),
            visited.toSet(),
        )
        assertEquals(3, visited.size)
    }

    @Test
    fun aLiveOrProtectedVariantBlocksTheWholePresentationWithoutFetchingAKey() {
        for (blocked in
            listOf(
                "#EXTM3U\n#EXTINF:1,\npart.ts",
                "#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI=\"blocked.key\"\n#EXT-X-ENDLIST",
                "#EXTM3U\n#EXT-X-SESSION-KEY:METHOD=SAMPLE-AES,URI=\"blocked.key\"\n#EXT-X-ENDLIST",
                "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nmaster.m3u8",
            )) {
            val seen = mutableListOf<String>()
            assertThrows(KavaError::class.java) {
                inspectCastManifest(root) { link ->
                    seen += link
                    when {
                        link == root -> master
                        link.endsWith("sound.m3u8") -> blocked
                        else -> film
                    }
                }
            }
            assertFalse(seen.any { it.endsWith(".key") || it.endsWith(".ts") })
        }
    }

    @Test
    fun refusesPrivateChildrenAndKeepsTheNumberOfRequestsBounded() {
        val requests = mutableListOf<String>()
        assertThrows(KavaError::class.java) {
            inspectCastManifest(root) { url ->
                requests += url
                "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nhttps://127.0.0.1/sub.m3u8"
            }
        }
        assertEquals(listOf(root), requests)
        requests.clear()
        assertThrows(KavaError::class.java) {
            inspectCastManifest(root) { url ->
                requests += url
                "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nchild" + requests.size + ".m3u8"
            }
        }
        assertTrue(requests.size in 1..6)
    }

    @Test
    fun rejectsProtectedOrDynamicDashBeforeLoadingTheReceiver() {
        val mpd = "https://media.example.org/film.mpd"
        inspectCastManifest(mpd) { "<MPD type=\"static\"><Period /></MPD>" }
        for (body in
            listOf(
                "<MPD type='dynamic'></MPD>",
                "<MPD><c:ContentProtection /></MPD>",
                "<!DOCTYPE MPD SYSTEM 'file:///etc/private'><MPD/>",
                "<html></html>",
            )) {
            assertThrows(KavaError::class.java) { inspectCastManifest(mpd) { body } }
        }
    }
}
