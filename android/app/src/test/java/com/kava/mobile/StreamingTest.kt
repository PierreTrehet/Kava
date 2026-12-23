package com.kava.mobile

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class StreamingTest {
    private val preview =
        parsePreview(
            "https://youtu.be/fixture",
            JSONObject(
                """{"title":"Film","formats":[
            {"format_id":"22","url":"https://cdn.test/v22","ext":"mp4","height":360,"vcodec":"avc1","acodec":"mp4a"},
            {"format_id":"136","url":"https://cdn.test/v136","ext":"mp4","height":720,"vcodec":"avc1","acodec":"none"},
            {"format_id":"137","url":"https://cdn.test/v137","ext":"mp4","height":1080,"vcodec":"avc1","acodec":"none"},
            {"format_id":"249","url":"https://cdn.test/a249","ext":"webm","vcodec":"none","acodec":"opus","abr":52},
            {"format_id":"140","url":"https://cdn.test/a140","ext":"m4a","vcodec":"none","acodec":"mp4a","abr":129},
            {"format_id":"251","url":"https://cdn.test/a251","ext":"webm","vcodec":"none","acodec":"opus","abr":171},
            {"format_id":"hls","protocol":"m3u8_native","url":"https://cdn.test/h.m3u8","ext":"mp4","height":2160}
            ]}"""
            ),
        )

    @Test
    fun youtubeSelectsCompatibleAudioAndVideoAndHonorsExpertChoice() {
        fun ids(choice: DownloadChoice) = preview.streamPlan(choice)!!.tracks.map { it.id }
        assertEquals(listOf("22"), ids(DownloadChoice(quality = Quality.LOW)))
        assertEquals(listOf("136", "140"), ids(DownloadChoice()))
        assertEquals(listOf("137", "140"), ids(DownloadChoice(quality = Quality.HIGH)))
        assertEquals(
            listOf("137", "251"),
            ids(DownloadChoice(videoTrack = "137", audioTrack = "251")),
        )
        assertNull(preview.streamPlan(DownloadChoice(videoTrack = "hls")))
        assertNull(preview.streamPlan(DownloadChoice(videoTrack = "136", audioTrack = "lost")))
        assertNull(preview.copy(playlist = true).streamPlan(DownloadChoice()))
        assertNull(preview.copy(items = preview.items + preview.items).streamPlan(DownloadChoice()))
    }

    @Test
    fun audioStreamingUsesNoVideoAndSurvivesReselection() {
        for ((quality, id) in
            listOf(Quality.LOW to "249", Quality.MEDIUM to "140", Quality.HIGH to "251")) {
            val choice = DownloadChoice(Kind.AUDIO, quality, "mp3")
            val plan = preview.streamPlan(choice)!!
            assertEquals(id, plan.tracks.single().id)
            assertFalse(plan.primary.video)
            assertEquals(plan, preview.streamPlan(plan.exact(choice)))
            assertEquals("mp3", plan.exact(choice).audioExt)
        }
        assertNull(preview.streamPlan(DownloadChoice(Kind.AUDIO, audioTrack = "136")))
    }

    @Test
    fun noPrivateHeadersSignedLinksOrNonHttpSourcesEscape() {
        val item =
            JSONObject(
                """{"url":"https://cdn.test/file?token=secret","http_headers":{"User-Agent":"test","Cookie":"private","Authorization":"private","Origin":"a\nb"}}"""
            )
        val endpoint = item.streamEndpoint()!!
        assertEquals(mapOf("User-Agent" to "test"), endpoint.headers)
        assertFalse(endpoint.toString().contains("secret"))
        for (invalid in
            listOf("file:///data/local", "https://user:pass@cdn.test/", "http://cdn.test/")) {
            assertNull(item.put("url", invalid).streamEndpoint())
        }
        item.put("url", "https://cdn.test/file").put("has_drm", true)
        assertNull(item.streamEndpoint())
        item.remove("has_drm")
        assertNull(item.put("fragments", org.json.JSONArray()).streamEndpoint())
    }

    @Test
    fun blockBoundariesAreStableAcrossSeekAndLargeFiles() {
        for (position in
            listOf(
                0L,
                1L,
                HEAD_BYTES - 1,
                HEAD_BYTES,
                BLOCK_BYTES - 1,
                BLOCK_BYTES,
                5_000_000_000L,
            )) {
            val start = blockStart(position)
            val size = if (start < BLOCK_BYTES) HEAD_BYTES else BLOCK_BYTES
            assertTrue(position in start until start + size)
            assertEquals(start, blockStart(start + size - 1))
            assertEquals(start + size, blockStart(start + size))
        }
    }

    @Test
    fun slowerConnectionsReleasePlayableDataBeforeAFullMegabyte() {
        assertEquals(32 * 1024L, nextRangeLimit(128 * 1024L, 3750))
        assertEquals(256 * 1024L, nextRangeLimit(128 * 1024L, 780))
        assertEquals(BLOCK_BYTES, nextRangeLimit(128 * 1024L, 45))
        assertEquals(BLOCK_BYTES, nextRangeLimit(BLOCK_BYTES, 0))
        assertEquals(32 * 1024L, nextRangeLimit(32 * 1024L, 7900))
    }

    @Test
    fun acceptsOnlyNewerStableReleases() {
        val installed = "2026.12.12"
        for (tag in listOf("2027.01.01", "2026.12.13", "2026.12.12.1")) assertTrue(
            newerEngine(tag, installed)
        )
        for (tag in
            listOf(
                installed,
                "2025.11.19",
                "2026.12.12.dev",
                "../../2026.12.13",
                "2026.12.12.1/other",
            )) assertFalse(newerEngine(tag, installed))
        assertTrue(newerEngine("2026.12.12.10", "2026.12.12.9"))
    }
}
