package com.kava.mobile

import org.junit.Assert.*
import org.junit.Test

class CastPlaybackTest {
    @Test
    fun pauseBeforeSendingAndResumeOnlyAfterTheReceiverStopped() {
        var soundOnPhone = true
        val bridge = CastHandoff { soundOnPhone = false }
        val id = bridge.begin("film", 67_000, true)
        assertFalse(soundOnPhone)
        assertEquals(67_000L, bridge.current?.position)
        assertEquals(CastPhase.LOADING, bridge.current?.phase)
        assertTrue(bridge.status(id, CastPhase.PLAYING, 73_212, 300_000))
        assertTrue(bridge.returnToPhone())
        assertFalse(soundOnPhone)
        assertFalse(bridge.status(id, CastPhase.PLAYING, 74_000, 300_000))
        val back = bridge.release(confirmed = true)
        assertEquals(CastResume("film", 73_212, true), back)
        assertNull(bridge.current)
        assertNull(bridge.release(confirmed = true))
    }

    @Test
    fun noDoubleSoundWhenInterruptedOrTheStopCommandTimesOut() {
        val bridge = CastHandoff {}
        val playing = bridge.begin("podcast", 123_000, true)
        bridge.status(playing, CastPhase.PLAYING, 147_136, 200_000)
        assertEquals(CastResume("podcast", 147_136, false), bridge.release(false))
        assertFalse(bridge.status(playing, CastPhase.PLAYING, 0, 200_000))
        bridge.begin("short", 5_000, true)
        bridge.returnToPhone()
        assertEquals(CastResume("short", 5_000, false), bridge.release(false))
        bridge.begin("other", 3_000, true)
        assertEquals(CastResume("other", 3_000, false), bridge.release(true))
    }

    @Test
    fun pausedStaysPausedAndPreviousTrackMessagesNeverControlTheNewLoad() {
        val bridge = CastHandoff {}
        val old = bridge.begin("one", 12_200, true)
        val next = bridge.begin("two", 0, true)
        assertFalse(bridge.status(old, CastPhase.ENDED, 14_000, 14_000))
        assertTrue(bridge.status(next, CastPhase.PLAYING, 3_000, 40_000))
        bridge.seek(950)
        assertEquals(950L, bridge.current?.position)
        bridge.play(false)
        assertFalse(requireNotNull(bridge.current).playWhenReady)
        bridge.status(next, CastPhase.PAUSED, 955, 40_000)
        assertTrue(bridge.returnToPhone())
        assertEquals(CastResume("two", 955, false), bridge.release(true))
    }

    @Test
    fun replayingTheSameTitleGetsANewTicketAndBoundsTheSeek() {
        val bridge = CastHandoff {}
        val first = bridge.begin("song", -1, true)
        bridge.status(first, CastPhase.ENDED, 8_000, 8_000)
        val second = bridge.begin("song", 0, true)
        assertNotEquals(first, second)
        assertFalse(bridge.status(first, CastPhase.ENDED, 8_000, 8_000))
        bridge.status(second, CastPhase.PLAYING, 1_000, 8_000)
        bridge.seek(Long.MAX_VALUE)
        assertEquals(8_000L, bridge.current?.position)
        bridge.seek(-100L)
        assertEquals(0L, bridge.current?.position)
    }

    @Test
    fun onlyPublicStandaloneMediaMayBeSentAsAnExternalUrl() {
        assertEquals(
            "https://media.example.net/film.mp4",
            castPublicUrl("https://media.example.net/film.mp4"),
        )
        assertEquals(
            "https://media.example.net/a.m3u8",
            castPublicUrl("https://media.example.net/a.m3u8"),
        )
        for (url in
            listOf(
                "https://media.example.net/film.mp4?Signature=secret",
                "https://media.example.net/film.mp4?ticket=secret",
                "http://media.example.net/file.mp4",
                "https://media.example.net/session/private/a.m3u8",
                "https://u:p@media.example.net/file.mp4",
                "https://localhost/test.mp4",
                "https://192.168.1.2/a.mp4",
                "https://foo.googlevideo.com/file.mp4",
                "https://example.org/page.html",
                "https://example.org/page?v=film.mp4",
                "content://media/audio/123",
                "kava-nearby://media/test/123",
                "file:///etc/passwd",
            )) assertNull(url, castPublicUrl(url))
    }

    @Test
    fun containersAndSubtitlesAreExplicitAndRejectEmbeddedMarkup() {
        assertEquals("video/mp4", castMime("MP4", true))
        assertEquals("audio/mp4", castMime("m4a", false))
        assertEquals("audio/mpeg", castMime("mp3", false))
        assertEquals("application/x-mpegURL", castMime("m3u8", true))
        assertNull(castMime("mkv", true))
        assertNull(castMime("mp3", true))
        assertNull(castMime("webm\r\nBad", true))
        val vtt =
            castVtt(
                listOf(
                    Caption(0, 500, "avant"),
                    Caption(200, 1_300, "Texte & <script>"),
                    Caption(3_601_205, 3_604_666, "après"),
                ),
                -700,
            )
        assertTrue(vtt.startsWith("WEBVTT\n\n"))
        assertFalse("avant" in vtt)
        assertTrue("00:00:00.000 --> 00:00:00.600" in vtt)
        assertTrue("01:00:00.505 --> 01:00:03.966" in vtt)
        assertTrue("Texte &amp; &lt;script&gt;" in vtt)
    }
}
