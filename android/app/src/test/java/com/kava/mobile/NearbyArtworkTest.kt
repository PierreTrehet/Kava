package com.kava.mobile

import java.io.IOException
import javax.net.ssl.SSLException
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.yield
import org.junit.Assert.*
import org.junit.Test

class NearbyArtworkTest {
    @Test
    fun transientErrorsRetryAfterRecheckingTheLiveEdition() = runBlocking {
        val pauses = mutableListOf<Long>()
        val posters = NearbyArtwork { pauses.add(it) }
        var attempts = 0
        val image = posters.load("pc/edition", { true }) {
            when (++attempts) {
                1 -> throw NearbyHttp(429)
                2 -> throw IOException("temporary")
                3 -> throw NearbyHttp(503)
                else -> byteArrayOf(7)
            }
        }
        assertArrayEquals(byteArrayOf(7), image)
        assertEquals(4, attempts)
        assertTrue(pauses.zipWithNext().all { (a, b) -> a > 0 && a < b })
        attempts = 0
        assertNull(posters.load("pc/edition", { true }) { attempts++; throw NearbyHttp(429) })
        assertEquals(4, attempts)
    }

    @Test
    fun revocationWhileWaitingOrDuringAReadDiscardsTheImage() = runBlocking {
        var active = true
        val posters = NearbyArtwork { active = false }
        var calls = 0
        assertNull(posters.load("pc/edition", { active }) {
            calls++
            throw NearbyHttp(429)
        })
        assertEquals(1, calls)
        active = true
        assertNull(posters.load("pc/edition", { active }) { active = false; byteArrayOf(8) })
    }

    @Test
    fun missingImagesAreRememberedForThatPeerAndEditionOnly() = runBlocking {
        val posters = NearbyArtwork { fail("No retry expected") }
        var calls = 0
        repeat(2) {
            assertNull(posters.load("pc/a", { true }) { calls++; throw NearbyHttp(404) })
        }
        assertEquals(1, calls)
        assertNotNull(posters.load("pc/b", { true }) { byteArrayOf(8) })
        assertNotNull(posters.load("other/a", { true }) { byteArrayOf(8) })
        for (failure in listOf(NearbyHttp(403), NearbyHttp(410), SSLException("identity")))
            assertNull(posters.load("pc/c", { true }) { throw failure })
    }

    @Test
    fun theLibraryAndPlayerRequestAtMostTwoPostersAtOnce() = runBlocking {
        val posters = NearbyArtwork()
        var pending = 0
        var peak = 0
        (0..7).map { row ->
            async {
                posters.load("pc/$row", { true }) {
                    pending++
                    peak = maxOf(peak, pending)
                    yield()
                    pending--
                    byteArrayOf(2)
                }
            }
        }.awaitAll()
        assertEquals(2, peak)
    }
}
