package com.kava.mobile

import java.io.IOException
import javax.net.ssl.SSLHandshakeException
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class NearbyProtocolTest {
    private val fingerprint = "1".repeat(64)
    private val invitation = "KAVA1|192.168.1.2:48751|$fingerprint|22222222222222222222222222222222|120500"

    @Test
    fun rediscoveryKeepsThePinnedIdentityAcrossPrivateAddressChanges() = runBlocking {
        val former = NearbyAddress("192.168.1.2", 48751)
        val decoy = NearbyAddress("192.168.1.3", 48751)
        val next = NearbyAddress("10.10.10.10", 49000)
        val pc = NearbyDevice("1".repeat(32), "PC", former, fingerprint, "3".repeat(64), true)
        val attempts = mutableListOf<NearbyAddress>()
        val found = nearbyReconnect(pc, null, { listOf(former, decoy, decoy, next) }) { candidate ->
            assertEquals(pc.id, candidate.id)
            assertEquals(pc.pin, candidate.pin)
            assertEquals(pc.secret, candidate.secret)
            attempts.add(candidate.address)
            when (candidate.address) {
                former -> throw IOException()
                decoy -> throw SSLHandshakeException("Different TLS identity")
                else -> candidate
            }
        }
        assertEquals(listOf(former, decoy, next), attempts)
        assertEquals(next, found.address)
        assertEquals(former, pc.address)
        val rejected = runCatching {
            nearbyReconnect<Unit>(pc, null, { error("Do not discover revoked devices") }) { throw NearbyHttp(401) }
        }
        assertEquals(401, (rejected.exceptionOrNull() as NearbyHttp).code)
        val manual = runCatching {
            nearbyReconnect<Unit>(pc, decoy, { error("Only the chosen address") }) {
                assertEquals(decoy, it.address)
                throw SSLHandshakeException("Not the authorized PC")
            }
        }
        assertTrue(manual.exceptionOrNull() is SSLHandshakeException)
    }

    @Test
    fun simultaneousDownloadTellsTheSenderWhereToLookBeforeResuming() {
        val message = NearbyHttp(424).message.orEmpty()
        assertTrue(message.contains("PC"))
        assertTrue(message.contains("transfert"))
        assertTrue(message.contains("reprends"))
    }

    @Test
    fun aChangedSourceLetsTheSenderChooseToTransferOnlyTheFile() {
        val message = NearbyHttp(428).message.orEmpty()
        assertTrue(message.contains("édition"))
        assertTrue(message.contains("fichier"))
        assertTrue(message.contains("PC"))
    }

    @Test
    fun qrRequiresPinAndPrivateEndpoint() {
        val pair = NearbyInvitation.parse(invitation, 500L)
        assertEquals(fingerprint, pair.pin)
        assertEquals("192.168.1.2", pair.address.host)
        assertEquals(48751, pair.address.port)
        assertTrue(runCatching { NearbyInvitation.parse(invitation, 120500L) }.isFailure)
        for (address in listOf("user@192.168.1.2", "www.example.org", "127.0.0.1", "10.2.2.4/path", "172.32.0.1", "192.168.1.256", "010.0.0.1")) {
            assertTrue(runCatching { NearbyInvitation.parse(invitation.replace("192.168.1.2", address), 500L) }.isFailure)
        }
        assertTrue(runCatching { NearbyInvitation.parse(invitation.replace(fingerprint, "a"), 500L) }.isFailure)
        val manual = NearbyInvitation.manual("192.168.1.2:48751", "1111 1111 1111 1111 1111 1111", "1234 5678")
        assertEquals(fingerprint.take(24), manual.pin)
        assertEquals("12345678", manual.token)
    }

    @Test
    fun copyBudgetCountsOnceAndKeepsTheTemporaryFileDuringPublication() {
        val sizes = listOf(NearbyBlob("a", 400, 150), NearbyBlob("b", 120), NearbyBlob("a", 400), NearbyBlob("c", 200))
        val needed = nearbyBudget(sizes, setOf("c"))
        assertEquals(370L, needed.remaining)
        assertEquals(770L, needed.peak)
        assertEquals(2, needed.copies)
        assertFalse(needed.fits(769, 0))
        assertTrue(needed.fits(770, 0))
        assertEquals(0L, nearbyBudget(sizes, setOf("a", "b", "c")).peak)
    }

    @Test
    fun independentChangesMergeButPositionsCanMoveBackwardsOnPurpose() {
        assertEquals(NearbyChange.PHONE, nearbyChange("100", "100", "20"))
        assertEquals(NearbyChange.PC, nearbyChange("false", "true", "false"))
        assertEquals(NearbyChange.SAME, nearbyChange(null, "x", "x"))
        assertEquals(NearbyChange.CONFLICT, nearbyChange("100", "120", "20"))
        assertEquals(NearbyChange.CONFLICT, nearbyChange(null, "120", "20"))
    }

    @Test
    fun aRangeCannotBeAppendedAfterVersionOrLengthChanges() {
        assertTrue(nearbyRangeValid(206, "\"v1\"", "bytes 100-199/200", 100, "v1", 100, 199, 200))
        assertFalse(nearbyRangeValid(206, "\"v2\"", "bytes 100-199/200", 100, "v1", 100, 199, 200))
        assertFalse(nearbyRangeValid(200, "\"v1\"", "bytes 100-199/200", 100, "v1", 100, 199, 200))
        assertFalse(nearbyRangeValid(206, "\"v1\"", "bytes 0-199/200", 100, "v1", 100, 199, 200))
        assertFalse(nearbyRangeValid(206, "\"v1\"", "bytes 100-199/200", 99, "v1", 100, 199, 200))
    }
}
