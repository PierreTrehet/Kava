package com.kava.mobile

import java.io.ByteArrayInputStream
import java.io.IOException
import java.io.InputStream
import java.net.InetAddress
import java.net.Socket
import java.net.URI
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import org.junit.Assert.*
import org.junit.Test

class CastRelayTest {
    private val loopback = InetAddress.getByName("127.0.0.1")
    private val opened = AtomicInteger(0)
    private val source =
        CastResource(10, "video/mp4") { start, end ->
            opened.incrementAndGet()
            ByteArrayInputStream(
                "0123456789".toByteArray(),
                start.toInt(),
                (end - start + 1).toInt(),
            )
        }
    private val captions = CastResource(7, "text/vtt") { _, _ -> "WEBVTT\n".byteInputStream() }

    @Test
    fun matchTheActualWifiPrefixOnAndroid10AndLater() {
        fun address(value: String) = InetAddress.getByName(value)
        val phone = address("192.168.20.2")
        assertTrue(sameCastNetwork(phone, address("192.168.20.91"), 25))
        assertFalse(sameCastNetwork(phone, address("192.168.20.205"), 25))
        assertFalse(sameCastNetwork(phone, address("192.168.21.2"), 24))
        assertFalse(sameCastNetwork(phone, address("192.168.21.2"), 0))
        assertFalse(sameCastNetwork(phone, phone, 24))
        assertFalse(sameCastNetwork(phone, address("fd01::1"), 64))
        assertTrue(sameCastNetwork(address("fd01::1"), address("fd01::af"), 64))
    }

    private fun connect(url: String, verb: String, headers: String = ""): Socket {
        val uri = URI(url)
        return Socket(uri.host, uri.port).apply {
            soTimeout = 3_000
            val request =
                "$verb " +
                    uri.rawPath +
                    (uri.rawQuery?.let { "?$it" } ?: "") +
                    " HTTP/1.1\r\nHost: " +
                    uri.rawAuthority +
                    "\r\n" +
                    headers +
                    "\r\n"
            getOutputStream().write(request.toByteArray())
        }
    }

    private fun send(url: String, verb: String = "GET", headers: String = "") =
        connect(url, verb, headers).use { it.getInputStream().bufferedReader().readText() }

    @Test
    fun senderServesOnlyOneTrackAndOptionalWebVtt() {
        CastRelay(loopback, loopback, source, captions).use { relay ->
            val url = requireNotNull(relay.mediaUrl)
            val vtt = requireNotNull(relay.captionUrl)
            val full = send(url)
            assertTrue(full.startsWith("HTTP/1.1 200 "))
            assertTrue("Content-Type: video/mp4\r\n" in full)
            assertTrue("Accept-Ranges: bytes\r\n" in full)
            assertEquals("0123456789", full.substringAfter("\r\n\r\n"))
            assertEquals("WEBVTT\n", send(vtt).substringAfter("\r\n\r\n"))
            val host = url.substringBefore(URI(url).rawPath)
            for (forbidden in
                listOf("$host/", "$host/library", "$url?path=private", "$url/../x", "$url.txt")) {
                val reply = send(forbidden)
                assertTrue(reply.startsWith("HTTP/1.1 404 "))
                assertFalse(URI(url).rawPath in reply)
            }
            assertTrue(send(url, "POST").startsWith("HTTP/1.1 405 "))
            assertEquals(1, opened.get())
        }
    }

    @Test
    fun receiverCanProbeLengthAndSeekAcrossTheFile() {
        CastRelay(loopback, loopback, source, null).use { relay ->
            val url = requireNotNull(relay.mediaUrl)
            assertNull(relay.captionUrl)
            val options = send(url, "OPTIONS")
            assertTrue(options.startsWith("HTTP/1.1 204 "))
            assertTrue("Access-Control-Allow-Origin: *" in options)
            assertTrue("Access-Control-Allow-Headers: Range" in options)
            val probe = send(url, "HEAD")
            assertTrue("Content-Length: 10\r\n" in probe)
            assertEquals("", probe.substringAfter("\r\n\r\n"))
            assertEquals(0, opened.get())
            val partial = send(url, headers = "Range: bytes=3-6\r\n")
            assertTrue(partial.startsWith("HTTP/1.1 206 "))
            assertTrue("Content-Range: bytes 3-6/10\r\n" in partial)
            assertTrue("Content-Length: 4\r\n" in partial)
            assertEquals("3456", partial.substringAfter("\r\n\r\n"))
            assertEquals(
                "89",
                send(url, headers = "range: bytes=8-\r\n").substringAfter("\r\n\r\n"),
            )
            assertEquals(
                "789",
                send(url, headers = "Range: bytes=-3\r\n").substringAfter("\r\n\r\n"),
            )
            assertEquals(
                "9",
                send(url, headers = "Range: bytes=9-180\r\n").substringAfter("\r\n\r\n"),
            )
            assertEquals(4, opened.get())
        }
    }

    @Test
    fun malformedRangesNeverLeakAnyBytesEvenWhenTheEndOverflows() {
        CastRelay(loopback, loopback, source, null).use { relay ->
            for (bad in
                listOf(
                    "10-20",
                    "6-2",
                    "-0",
                    "0-1,7-8",
                    "-",
                    "0-9223372036854775808",
                    "1-2\r\nRange: bytes=3-4",
                    "1e2-",
                )) {
                val reply = send(requireNotNull(relay.mediaUrl), headers = "Range: bytes=$bad\r\n")
                assertTrue(bad, reply.startsWith("HTTP/1.1 416 "))
                assertTrue("Content-Range: bytes */10\r\n" in reply)
                assertFalse("0123456789" in reply)
            }
            assertEquals(0, opened.get())
        }
    }

    @Test
    fun otherAddressesCannotReadEvenWithTheExactToken() {
        CastRelay(loopback, InetAddress.getByName("127.0.0.2"), source, null).use { relay ->
            val reply = runCatching { send(requireNotNull(relay.mediaUrl)) }.getOrNull()
            assertFalse(reply.orEmpty().contains("0123456789"))
            assertEquals(0, opened.get())
        }
    }

    @Test
    fun revocationClosesSocketsAndThePreviousPathIsNeverValidAgain() {
        val old = CastRelay(loopback, loopback, source, null)
        val url = requireNotNull(old.mediaUrl)
        old.close()
        old.close()
        assertThrows(IOException::class.java) { send(url) }
        CastRelay(loopback, loopback, source, null).use { fresh ->
            val current = requireNotNull(fresh.mediaUrl)
            assertNotEquals(URI(url).rawPath, URI(current).rawPath)
            val stale = current.substringBefore(URI(current).rawPath) + URI(url).rawPath
            assertTrue(send(stale).startsWith("HTTP/1.1 404 "))
        }
    }

    @Test
    fun revocationAlsoInterruptsAResponseAlreadyInProgress() {
        val reading = CountDownLatch(1)
        val closed = CountDownLatch(1)
        val gate = CountDownLatch(1)
        val slow =
            CastResource(1L, "audio/mpeg") { _, _ ->
                object : InputStream() {
                    override fun read(): Int {
                        reading.countDown()
                        gate.await(5, TimeUnit.SECONDS)
                        return 42
                    }

                    override fun close() = closed.countDown()
                }
            }
        CastRelay(loopback, loopback, slow, null).use { relay ->
            connect(requireNotNull(relay.mediaUrl), "GET").use { socket ->
                try {
                    assertTrue(reading.await(3, TimeUnit.SECONDS))
                    relay.close()
                    assertTrue(closed.await(3, TimeUnit.SECONDS))
                    val body =
                        socket
                            .getInputStream()
                            .bufferedReader()
                            .readText()
                            .substringAfter("\r\n\r\n")
                    assertEquals("", body)
                } finally {
                    gate.countDown()
                }
            }
        }
    }
}
