package com.kava.mobile

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class YouTubeAccessTest {
    private val videoId = "Ab-cD_12xyZ"
    private val share = "https://youtu.be/$videoId?si=share"
    private val watch = "https://www.youtube.com/watch?v=$videoId"

    @Test
    fun metadataIsNotAPlayableSourceAndNeverSuppliesWebContent() {
        val meta =
            JSONObject()
                .put("type", "video")
                .put("provider_name", "YouTube")
                .put("title", "Démo")
                .put("author_name", "Le studio")
                .put("html", "<script>test()</script>")
        assertEquals(YouTubeInfo("Démo", "Le studio"), youTubeInfo(meta))
        assertNull(youTubeInfo(meta.put("provider_name", "Other")))
        assertNull(youTubeInfo(JSONObject()))
        assertEquals(watch, youTubeWatch(videoId))
        assertThrows(IllegalArgumentException::class.java) { youTubeWatch("../other") }
    }

    @Test
    fun humanCheckIsDistinctFromPrivateOrMissingMedia() {
        val human =
            engineError("ERROR: [youtube] id: Sign in to confirm you’re not a bot. Use --cookies")
        assertTrue(human.verificationRequired)
        assertFalse(human.userMessage().contains("lien public"))
        assertTrue(engineError("CAPTCHA required").verificationRequired)
        assertFalse(engineError("Private video. Sign in.").verificationRequired)
        assertFalse(engineError("HTTP Error 429").verificationRequired)
    }

    @Test
    fun useOnlyIndividualYouTubeVideosAndNeverSendTheShareParameters() {
        for (url in
            listOf(
                share,
                watch,
                "https://m.youtube.com/shorts/$videoId",
                "https://www.youtube.com/embed/$videoId",
            )) {
            assertEquals(videoId, Links.youTubeId(url))
        }
        for (url in
            listOf(
                "$watch&list=PLabc",
                "$share&list=PLtest",
                "https://youtube.com/playlist?list=abc",
                "https://youtu.be/short",
                "https://youtu.be/$videoId/other",
                "https://youtube.com.evil.org/watch?v=$videoId",
                "https://youtu.be/$videoId%2F..",
                "$watch&v=Ab-cD_12xyX",
            )) {
            assertNull(url, Links.youTubeId(url))
        }
    }

    @Test
    fun onlyKeepOneRecentSuccessfulAnalysisAndDropItOnExpiryOrRefresh() {
        var time = 90L
        val recent = RecentYouTube { time }
        val valid =
            parsePreview(
                share,
                JSONObject(
                    """{"title":"Film","formats":[{"format_id":"18","url":"https://example.test/video.mp4","ext":"mp4","vcodec":"avc1","acodec":"aac"}]}"""
                ),
            )
        val other = "https://youtu.be/Zb-cD_12xyZ"
        recent.store(share, valid)
        assertEquals("Film", recent.find(watch)?.title)
        assertEquals(watch, recent.find(watch)?.items?.single()?.url)
        assertNull(recent.find(other))
        assertNull(recent.find("$watch&list=PLabc"))
        time += 180_001
        assertNull(recent.find(share))
        recent.store(share, valid.copy(playlist = true))
        assertNull(recent.find(share))
        recent.store(share, valid.copy(tracks = emptyList()))
        assertNull(recent.find(watch))
        recent.store(share, valid)
        recent.store(other, valid.copy(items = listOf(Candidate(other, "Autre"))))
        assertNull(recent.find(share))
        assertNotNull(recent.find(other))
        recent.clear()
        assertNull(recent.find(other))
    }
}
