package com.kava.mobile

import java.io.IOException
import java.net.ConnectException
import java.net.InetAddress
import java.net.NoRouteToHostException
import java.net.SocketTimeoutException
import javax.net.ssl.SSLHandshakeException
import org.junit.Assert.*
import org.junit.Test

class NearbyPairTest {
    private val address = NearbyAddress("192.168.17.150", 48751)
    private val virtual = NearbyAddress("172.22.208.1", 48751)

    private fun link(host: String, prefix: Int) =
        InetAddress.getByAddress(host.split('.').map { it.toInt().toByte() }.toByteArray()) to prefix

    @Test
    fun prefersTheMostSpecificAllowedNetworkAndChecksEveryAddress() {
        val networks = listOf("ethernet", "excluded", "wifi", "wifi2")
        val route = nearbyRoute(address, networks, { it != "excluded" }) {
            when (it) {
                "ethernet" -> listOf(link("192.168.16.2", 23))
                "wifi", "wifi2" -> listOf(link("10.1.2.3", 8), link("192.168.17.140", 25))
                else -> error("Never inspect an ineligible network")
            }
        }
        assertEquals("wifi", route?.network)
        assertFalse(requireNotNull(route).outsideSubnet)
        assertNull(nearbyRoute(address, networks, { false }) { error("No local network") })
    }

    @Test
    fun theActualPrefixCanSpanSeveralOctetsOrOnlyPartOfOne() {
        fun outside(phone: String, prefix: Int) = requireNotNull(
            nearbyRoute(address, listOf("wifi"), { true }) { listOf(link(phone, prefix)) }
        ).outsideSubnet
        assertFalse(outside("192.168.16.1", 23))
        assertTrue(outside("192.168.16.1", 24))
        assertFalse(outside("192.168.17.10", 24))
        assertTrue(outside("192.168.17.10", 25))
    }

    @Test
    fun noMatchKeepsTheActiveNetworkAndDoesNotBlockRoutedConnections() {
        val route = requireNotNull(nearbyRoute(virtual, listOf("wifi", "ethernet"), { true }) {
            if (it == "wifi") listOf(link("192.168.17.20", 24)) else emptyList()
        })
        assertEquals("wifi", route.network)
        assertTrue(route.outsideSubnet)
        var calls = 0
        assertEquals("response", nearbyPairRequest(virtual, route.outsideSubnet) {
            calls++
            "response"
        })
        assertEquals(1, calls)
    }

    @Test
    fun unknownPrefixOnTheChosenNetworkIsNotEvidenceOfAnAddressMismatch() {
        for (unknown in listOf(
            emptyList(),
            listOf(InetAddress.getByAddress(ByteArray(16)) to 64),
            listOf(link("192.168.1.5", 0), link("192.168.1.6", 33)),
            listOf(link("127.0.0.1", 8), link("169.254.1.2", 16), link("0.0.0.0", 24)),
            listOf(link(virtual.host, 24)),
        )) {
            val route = requireNotNull(nearbyRoute(virtual, listOf("wifi", "ethernet"), { true }) {
                if (it == "wifi") unknown else listOf(link("192.168.17.20", 24))
            })
            assertEquals("wifi", route.network)
            assertFalse(route.outsideSubnet)
        }
    }

    @Test
    fun aFailedInvitationPointsToTheNetworkPickerWithoutLeakingCodesOrRetrying() {
        val pin = "a".repeat(64)
        val invitations = listOf(
            NearbyInvitation.parse("KAVA1|$virtual|$pin|${"b".repeat(32)}|120500", 500),
            NearbyInvitation.manual(virtual.toString(), pin.take(24), "12345678"),
        )
        for (invite in invitations) {
            var calls = 0
            val failure = assertThrows(NearbyProblem::class.java) {
                nearbyPairRequest(invite.address, true) {
                    calls++
                    throw ConnectException("/v1/pair ${invite.pin} ${invite.token}")
                }
            }
            assertEquals(1, calls)
            val text = failure.message.orEmpty()
            assertTrue(text.contains("Changer d’adresse réseau"))
            assertTrue(text.contains("Wi-Fi") && text.contains("Ethernet"))
            assertTrue(text.contains("nouveau QR"))
            assertFalse(text.contains("/v1") || text.contains(invite.pin) || text.contains(invite.token))
        }
    }

    @Test
    fun sameOrUnknownSubnetSuggestsSharingIsolationAndFirewallChecks() {
        for (failure in listOf(NoRouteToHostException(), SocketTimeoutException())) {
            val text = assertThrows(NearbyProblem::class.java) {
                nearbyPairRequest(address, false) { throw failure }
            }.message.orEmpty()
            assertTrue(text.contains("partage") && text.contains("isol") && text.contains("pare-feu"))
            assertFalse(text.contains("Changer d’adresse réseau"))
        }
    }

    @Test
    fun applicationCertificateAndAccessErrorsRetainTheirOwnMeaning() {
        for (failure in listOf(
            NearbyHttp(401), NearbyHttp(403), NearbyHttp(410), NearbyProblem("Ce QR a expiré."),
            SSLHandshakeException("certificate"), SecurityException("access denied"), IOException("response"),
        )) {
            val result = runCatching { nearbyPairRequest(virtual, true) { throw failure } }
            assertSame(failure, result.exceptionOrNull())
        }
    }
}
