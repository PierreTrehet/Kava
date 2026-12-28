package com.kava.mobile

import org.junit.Assert.*
import org.junit.Test

class CastQueueTest {
    private val media = "last"

    @Test
    fun timersHavePriorityOverRepeatAndOnlyAffectTheIntendedTrack() {
        val loop = Segment(media, 7_000L, 10_000L)
        val timer = StopPlan(media = media)
        assertEquals(CastFinish.Pause, castFinish(media, true, true, timer, loop, 1_000))
        assertEquals(
            CastFinish.Replay(7_000),
            castFinish(media, true, true, timer.copy(media = "other"), loop, 1_000),
        )
        assertEquals(
            CastFinish.Pause,
            castFinish(media, false, true, StopPlan(deadline = 900), null, 1_000),
        )
        assertEquals(
            CastFinish.Next,
            castFinish(media, false, true, StopPlan(deadline = 1_500), null, 1_000),
        )
    }

    @Test
    fun neverAdvanceTheQueueWithoutExplicitConsent() {
        assertEquals(CastFinish.End, castFinish(media, false, false, null, null, 0))
        assertEquals(CastFinish.Next, castFinish(media, false, true, null, null, 0))
        assertEquals(CastFinish.Replay(0), castFinish(media, true, true, null, null, 0))
        assertEquals(
            CastFinish.End,
            castFinish(media, false, false, null, Segment("other", 1, 8), 0),
        )
    }
}
