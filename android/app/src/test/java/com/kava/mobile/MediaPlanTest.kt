package com.kava.mobile

import java.io.File
import java.nio.file.Files
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class MediaPlanTest {
    @Test
    fun limitsSharedInputAndSkipsNonWebSchemes() {
        for (invalid in
            listOf(
                "about:blank",
                "javascript:bad",
                "file:///tmp/sound.mp3",
                "https://alice:pw@site.test",
                "http://ex.test:81920/file",
                "http://",
                "--version",
                "https://a.test/\u0000a",
                "https://a.test/" + "a".repeat(8192),
            )) assertNull(invalid, Links.normalize(invalid))
        assertEquals(
            listOf("https://a.test/v?id=2", "http://x.test/wiki/a_(b)"),
            Links.shared("Regarde (https://a.test/v?id=2), puis http://x.test/wiki/a_(b)."),
        )
    }

    @Test
    fun sameVideoAcrossYouTubeLinks() {
        val values =
            listOf(
                "https://youtu.be/ABC?t=33",
                "https://www.youtube.com/watch?v=ABC",
                "https://youtube.com/shorts/ABC?si=share",
                "https://m.youtube.com/embed/ABC",
            )
        assertEquals(1, Links.shared(values.joinToString("\n")).size)
        assertNotEquals(Links.key(values.first()), Links.key("https://other.test/watch?v=ABC"))
    }

    @Test
    fun onlyRemoveAutomaticRadioForSingleItems() {
        assertEquals(
            "https://youtu.be/abc?t=42",
            Links.normalize("https://youtu.be/abc?list=RDabc&index=3&t=42"),
        )
        assertEquals(
            "https://www.youtube.com/watch?v=abc&v2=a%2Fb",
            Links.normalize("https://www.youtube.com/watch?v=abc&start_radio=1&v2=a%2Fb&list=RDabc"),
        )
        for (url in
            listOf(
                "https://www.youtube.com/watch?v=abc&list=PLabc&index=4",
                "https://youtube.com/playlist?list=RDabc",
                "https://example.org/watch?v=123&list=RDabc",
            )) assertEquals(url, Links.normalize(url))
    }

    @Test
    fun playlistPreservesActualPositionsAndSkipsPrivateItems() {
        val url = "https://example.org/list"
        val input =
            JSONObject(
                """{"title":"Set","entries":[null,{"availability":"private"},
          {"title":"Un","_type":"url","url":"https://example.org/song","playlist_index":11},
          {"title":"Deux","url":"https://cdn.example.org/short-lived","playlist_index":18}]}"""
            )
        val list = parsePreview(url, input)
        assertTrue(list.playlist)
        assertEquals(2, list.skipped)
        assertEquals(listOf(11, 18), list.items.map { it.index })
        assertEquals("https://example.org/song", list.items.first().url)
        assertEquals(0, list.items.first().playlistIndex)
        assertEquals(url, list.items.last().url)
        assertEquals(18, list.items.last().playlistIndex)
        val args = DownloadChoice().arguments(File("/test"), 18)
        assertEquals("18", args[args.indexOf("--playlist-items") + 1])
        assertFalse(args.contains("--no-playlist"))
    }

    @Test
    fun pagingKeepsTheExtraItemForTheNextPage() {
        val data =
            JSONObject()
                .put(
                    "entries",
                    org.json.JSONArray().also { entries ->
                        repeat(PAGE + 1) { entries.put(JSONObject().put("title", "Titre $it")) }
                    },
                )
        val page = parsePreview("https://example.org/list", data, 101)
        assertEquals(PAGE, page.items.size)
        assertTrue(page.hasMore)
        assertEquals(101, page.items.first().index)
        assertEquals(200, page.items.last().index)
    }

    @Test
    fun brokenPlaylistCannotProduceDuplicateUiKeys() {
        val page =
            parsePreview(
                "https://example.org/list",
                JSONObject(
                    """{"entries":[{"playlist_index":8},{"playlist_index":8},{"is_live":true}]}"""
                ),
            )
        assertEquals(1, page.items.size)
        assertEquals(2, page.skipped)
        assertTrue(DownloadChoice().arguments(File("/test"), 0).contains("!is_live"))
    }

    @Test
    fun protectedAndLiveMediaAreExcluded() {
        listOf(
                """{"has_drm":true}""",
                """{"is_live":true}""",
                """{"formats":[{"format_id":"1","has_drm":true}]}""",
            )
            .forEach { value ->
                assertThrows(KavaError::class.java) {
                    parsePreview("https://x.test", JSONObject(value))
                }
            }
    }

    @Test
    fun distinguishesAudioOnlyAndSelectedVideoStreams() {
        val item =
            parsePreview(
                "https://a.test/file.m4a",
                JSONObject(
                    """{"title":"Titre","thumbnail":"file:///data/private",
            "formats":[{"format_id":"music","ext":"m4a"},{"format_id":"story","protocol":"mhtml"},
            {"format_id":"preview","ext":"mp4","has_drm":true}]}"""
                ),
            )
        assertEquals("", item.items.first().thumbnail)
        assertTrue(item.allowsAudio)
        assertFalse(item.allowsVideo)
        assertEquals("v-12+a1", DownloadChoice(videoTrack = "v-12", audioTrack = "a1").selector())
        assertEquals("audio", DownloadChoice(kind = Kind.AUDIO, audioTrack = "audio").selector())
        assertThrows(IllegalArgumentException::class.java) {
            DownloadChoice(videoTrack = "3;+--exec").selector()
        }
    }

    @Test
    fun realProgressCanBeUnknownOrEstimated() {
        assertNull(Progress.parse("HTTP error 403"))
        assertEquals(50, Progress.parse("KAVA_PROGRESS:100.0|200|NA|90.0|1")!!.percent)
        assertEquals(75, Progress.parse("KAVA_PROGRESS:300|NA|400|NA|NA")!!.percent)
        assertEquals(-1, Progress.parse("KAVA_PROGRESS:1234|NA|NA|NA|NA")!!.percent)
        assertEquals(100, Progress.parse("KAVA_PROGRESS:999|900|NA|0|0")!!.percent)
    }

    @Test
    fun namesAndSearchUseFrenchCharactersAndKeepOnePathComponent() {
        assertEquals("ile d'ete coeur", "Île d'été Cœur".searchKey())
        assertEquals("A B C", safeName("..\\A:/B\u0000C...."))
        assertEquals("", safeName(".."))
        assertEquals("a🎵", safeName("a🎵🎵", 5))
        assertEquals("1:03:05", duration(3785))
    }

    @Test
    fun resultsMustBeRealAndConfirmedWithinTheCorrectTransfer() {
        val dir = Files.createTempDirectory("kava-test").toFile()
        try {
            val file = File(dir, "media.mp4").apply { writeText("download") }
            assertEquals(file, verifiedOutput(dir, file.path, Kind.VIDEO))
            val partial = File(dir, "media.mp4.part").apply { writeText("not done") }
            assertThrows(KavaError::class.java) { verifiedOutput(dir, partial.path, Kind.VIDEO) }
            assertThrows(KavaError::class.java) { verifiedOutput(dir, null, Kind.VIDEO) }
            assertThrows(KavaError::class.java) { verifiedOutput(dir, file.path, Kind.AUDIO) }
            assertThrows(KavaError::class.java) {
                verifiedOutput(File(dir, "different"), file.path, Kind.VIDEO)
            }
            file.writeBytes(byteArrayOf())
            assertThrows(KavaError::class.java) { verifiedOutput(dir, file.path, Kind.VIDEO) }
        } finally {
            dir.deleteRecursively()
        }
    }
}
