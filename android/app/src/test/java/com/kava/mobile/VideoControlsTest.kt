package com.kava.mobile

import org.junit.Assert.*
import org.junit.Test

class VideoControlsTest {
    private val profile = PlaybackProfile(back = 5, forward = 30)

    @Test
    fun sidesUseConfiguredJumpsButMultitouchCenterAndControlsAreIgnored() {
        assertEquals(-5, tapJump(.15f, .45f, profile))
        assertEquals(30, tapJump(.85f, .45f, profile))
        assertEquals(0, tapJump(.5f, .5f, profile))
        assertEquals(0, tapJump(.95f, .95f, profile))
        assertEquals(0, tapJump(.1f, .45f, profile, multi = true))
        assertEquals(0, tapJump(.9f, .45f, profile, enabled = false))
    }

    @Test
    fun clipBoundariesKeepFractionalSecondsAndRejectMalformedTimes() {
        assertEquals(90250L, parsePosition("1:30,250"))
        assertEquals(3690500L, parsePosition("1:01:30.5"))
        assertEquals(1579L, parsePosition(formatPosition(1579)))
        assertNull(parsePosition("5:68"))
        assertNull(parsePosition("-30"))
        assertNull(parsePosition("NaN"))
        assertTrue(clipLimit(false, true) < clipLimit(true, true))
    }
}
