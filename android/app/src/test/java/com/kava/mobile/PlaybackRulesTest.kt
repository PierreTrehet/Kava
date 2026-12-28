package com.kava.mobile

import org.junit.Assert.*
import org.junit.Test

class PlaybackRulesTest {
    private val track =
        Media(id = "A", title = "Musique", url = "", kind = Kind.AUDIO, seconds = 200)
    private val next = track.copy(id = "B")

    @Test
    fun aSpokenProfileIsIndependentFromMusicAndSkipsStayInsideTheTrack() {
        assertEquals(PlaybackCategory.COURSE, track.copy(category = "Cours").playbackCategory)
        assertEquals(PlaybackCategory.SPOKEN, track.copy(seconds = 3000).playbackCategory)
        assertEquals(PlaybackCategory.MUSIC, track.playbackCategory)
        assertEquals(0L, boundedSeek(3200, 12300, -10))
        assertEquals(12300L, boundedSeek(3200, 12300, 15))
        assertEquals(35300L, boundedSeek(5300, -1, 30))
        assertEquals(7400L, resumeAfterPause(12400, 301000, true))
        assertEquals(12400L, resumeAfterPause(12400, 5000, true))
    }

    @Test
    fun pausedQueueEditsKeepTheAcknowledgedTimestampUntilASeekOrRestart() {
        val clock = PausedPosition()
        assertEquals(7800L, clock.sample("b", 7800L, paused = false))
        assertEquals(8319L, clock.sample("b", 8319L, paused = true))
        assertEquals(8319L, clock.sample("b", 8607L, paused = true))
        assertEquals(2630L, clock.sample("b", 2630L, paused = true, seek = true))
        assertEquals(0L, clock.sample("a", 0L, paused = true))
        assertEquals(540L, clock.sample("a", 540L, paused = false))
        assertEquals(752L, clock.sample("a", 752L, paused = true))
    }

    @Test
    fun repeatOnlyReturnsToTheStartOfTheDesignatedItem() {
        val section = Segment("A", 800L, 5000L)
        assertEquals(800L, section.jump("A", 5050))
        assertNull(section.jump("B", 5111))
        assertNull(section.jump("A", 4999))
        assertTrue(runCatching { Segment("A", 5000L, 4000L) }.isFailure)
    }

    @Test
    fun timeAndChapterBoundariesSurvivePauseAndExtension() {
        val sleep = StopPlan(deadline = 900000)
        assertFalse(sleep.due(899999, "B", 5000))
        assertTrue(sleep.due(900000, "B", 5000))
        assertEquals(1800000, sleep.postpone(1000, 0, 1f).deadline)
        val end = StopPlan(media = "A", at = 125000)
        assertFalse(end.due(900000, "A", 124999))
        assertTrue(end.due(1, "A", 125000))
        assertFalse(end.due(1, "B", 125000))
        assertEquals(931000, end.postpone(1000, 65000, 2f).deadline)
    }

    @Test
    fun fadesOnlyJoinDistinctMusicTracksAndPreserveGaplessAlbums() {
        assertTrue(shouldFade(track, next))
        assertFalse(shouldFade(track, next.copy(kind = Kind.VIDEO)))
        assertFalse(shouldFade(track, next.copy(category = "Cours")))
        assertFalse(shouldFade(track, track))
        assertFalse(shouldFade(track.copy(album = "Suite"), next.copy(album = "Suite")))
        assertEquals(0.5f, fadeVolume(149000, 150000, 2000, false, true), .001f)
        assertEquals(1f, fadeVolume(149000, 150000, 2000, false, false), .001f)
    }

    @Test
    fun gainReducesLoudnessDifferencesAndLimitsPeak() {
        val loud = PlaybackLevel(mean = -12.0, peak = -2.0)
        val quiet = PlaybackLevel(mean = -24.0, peak = -8.0)
        val difference = kotlin.math.abs((-12 + loud.gain(false)) - (-24 + quiet.gain(false)))
        assertTrue(difference < 2)
        assertTrue(PlaybackLevel(mean = -32.0, peak = -.2).gain(false) < 0.0)
        val tagged = PlaybackLevel(trackGain = -4.0, albumGain = -7.0)
        assertEquals(-7.0, tagged.gain(true), .01)
        assertEquals(-4.0, tagged.gain(false), .01)
        assertTrue(PlaybackLevel(mean = -91.0).gain(false) == 0.0)
    }
}
