package com.kava.mobile

import androidx.core.content.FileProvider
import androidx.test.platform.app.InstrumentationRegistry
import com.google.android.gms.cast.CastMediaControlIntent
import com.google.android.gms.cast.MediaMetadata
import java.io.File
import java.net.ConnectException
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Socket
import java.net.SocketException
import java.net.URI
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import org.junit.Assert.*
import org.junit.Test

/** Local Android integration only. No Play services connection, real receiver or user files. */
class CastHostTest {
    @Test
    fun defaultReceiverAndSingleSessionAreConfigured() {
        val app = InstrumentationRegistry.getInstrumentation().targetContext.applicationContext
        val options = CastOptionsProvider().getCastOptions(app)
        assertEquals(
            CastMediaControlIntent.DEFAULT_MEDIA_RECEIVER_APPLICATION_ID,
            options.receiverApplicationId,
        )
        assertFalse(options.resumeSavedSession)
        assertFalse(requireNotNull(options.castMediaOptions).mediaSessionEnabled)
    }

    @Test
    fun selectedContentUriIsSeekableAndPrivateMetadataNeverReachesTheReceiver() {
        val app =
            InstrumentationRegistry.getInstrumentation().targetContext.applicationContext as Kava
        val dir = File(app.cacheDir, "shared-clips").apply { mkdirs() }
        val file = File.createTempFile("cast-test-", ".mp4", dir)
        val bytes = ByteArray(1_025) { (it % 251).toByte() }
        val local = InetAddress.getByName("127.0.0.1")
        try {
            file.writeBytes(bytes)
            val uri = FileProvider.getUriForFile(app, app.packageName + ".clips", file)
            val row =
                Media(
                    url = "",
                    title = "Exemple",
                    uri = uri.toString(),
                    phase = Phase.READY,
                    kind = Kind.VIDEO,
                    seconds = 120,
                    size = bytes.size.toLong(),
                    fileName = file.name,
                )
            val subtitles = CastResource(7L, "text/vtt") { _, _ -> "WEBVTT\n".byteInputStream() }
            val relay = CastRelay(local, local, app.castFileSource(row, uri), subtitles)
            val data = CastMedia(row, null, "video/mp4", relay, "fr")
            val url =
                try {
                    val playback =
                        CastPlayback(CastTicket(row.id, 1), CastPhase.LOADING, 44_222, false)
                    val load = data.request(playback, 1.25f, discreet = true)
                    val info = requireNotNull(load.mediaInfo)
                    assertEquals(44_222L, load.currentTime)
                    assertEquals(false, load.autoplay)
                    assertEquals(1.25, load.playbackRate, 0.0001)
                    assertArrayEquals(longArrayOf(1L), load.activeTrackIds)
                    assertEquals("Kava", info.metadata?.getString(MediaMetadata.KEY_TITLE))
                    assertEquals("video/mp4", info.contentType)
                    val link = requireNotNull(info.contentUrl)
                    assertFalse(file.name in link || row.id in link || "content:" in link)
                    assertNotEquals(row.id, info.contentId)
                    val request = URI(link)
                    val result =
                        Socket(local, request.port).use { socket ->
                            socket.soTimeout = 3000
                            val header =
                                "GET " +
                                    request.rawPath +
                                    " HTTP/1.1\r\nHost: " +
                                    request.rawAuthority +
                                    "\r\nRange: bytes=500-518\r\n\r\n"
                            socket.getOutputStream().write(header.toByteArray())
                            socket.getInputStream().readBytes()
                        }
                    val head = result.toString(Charsets.ISO_8859_1).substringBefore("\r\n\r\n")
                    assertTrue("206 Partial Content" in head)
                    assertTrue("Content-Range: bytes 500-518/1025" in head)
                    assertArrayEquals(
                        bytes.copyOfRange(500, 519),
                        result.copyOfRange(head.length + 4, result.size),
                    )
                    request
                } finally {
                    data.close()
                }
            assertRevoked(local, url)
        } finally {
            file.delete()
        }
    }

    @Test
    fun directReceiverLoadsOnlyThePcVideoAndThePhoneServesOnlyItsChosenCaptions() {
        // The media URL is synthetic. Only the phone's caption port is contacted, on loopback.
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        val lease =
            object : CastDirectLease {
                override val url = "http://192.168.44.20:33200/" + "a".repeat(64)
                override val mime = "video/mp4"
                var stops = 0

                override suspend fun renew() = true

                override suspend fun stop() {
                    stops++
                }
            }
        val access = CastDirectSession(lease, scope) { 0L }
        val key = "2".repeat(32)
        val version = "b".repeat(64)
        val row =
            Media(
                id = "pc-$key-$version",
                url = "",
                title = "Vidéo",
                kind = Kind.VIDEO,
                uri = "kava-nearby://media/$key/$version",
                size = 32_000,
                fileName = "Film.mp4",
                seconds = 120L,
                phase = Phase.READY,
            )
        val text = "WEBVTT\n\n00:00:01.000 --> 00:00:03.000\nBonjour\n\n".toByteArray()
        val track = CastResource(text.size.toLong(), "text/vtt") { _, _ -> text.inputStream() }
        val local = InetAddress.getByName("127.0.0.1")
        val subtitles = CastRelay(local, local, null, track)
        val data = CastMedia(row, null, lease.mime, subtitles, "fr", access)
        val previous =
            try {
                val playback = CastPlayback(CastTicket(row.id, 1), CastPhase.LOADING, 15_350, true)
                val load = data.request(playback, 1f, discreet = true)
                val info = requireNotNull(load.mediaInfo)
                assertEquals(15_350L, load.currentTime)
                assertTrue(load.autoplay == true)
                assertTrue(info.contentUrl == lease.url)
                assertEquals("Kava", info.metadata?.getString(MediaMetadata.KEY_TITLE))
                assertFalse(info.contentId.contains(row.id))
                assertArrayEquals(longArrayOf(1L), load.activeTrackIds)
                assertNull(subtitles.mediaUrl)
                val caption = requireNotNull(info.mediaTracks).single()
                assertEquals("text/vtt", caption.contentType)
                assertEquals("fr", caption.language)
                val request = URI(requireNotNull(caption.contentId))
                assertTrue(request.toString() == subtitles.captionUrl)
                val reply =
                    Socket(local, request.port).use { socket ->
                        socket.soTimeout = 3_000
                        socket
                            .getOutputStream()
                            .write(
                                ("GET " +
                                        request.rawPath +
                                        " HTTP/1.1\r\nHost: " +
                                        request.rawAuthority +
                                        "\r\n\r\n")
                                    .toByteArray()
                            )
                        socket.getInputStream().readBytes().toString(Charsets.UTF_8)
                    }
                assertEquals(text.toString(Charsets.UTF_8), reply.substringAfter("\r\n\r\n"))
                request
            } finally {
                data.close()
                data.close()
                scope.cancel()
            }
        assertEquals(1, lease.stops)
        assertRevoked(local, previous)
    }

    private fun assertRevoked(local: InetAddress, url: URI) {
        // On Android a TCP handshake can finish as the accept() thread is
        // waking up. Even this racing client must receive zero response bytes
        // on the previously valid path. Also require the port to stop accepting.
        val address = InetSocketAddress(local, url.port)
        val get =
            "GET " +
                url.rawPath +
                " HTTP/1.1\r\nHost: " +
                url.rawAuthority +
                "\r\nRange: bytes=500-518\r\n\r\n"
        val deadline = android.os.SystemClock.elapsedRealtime() + 3000
        do {
            Socket().use { socket ->
                try {
                    socket.connect(address, 1500)
                } catch (_: ConnectException) {
                    return
                }
                socket.soTimeout = 1500
                try {
                    socket.getOutputStream().write(get.toByteArray())
                    assertEquals("Revoked Cast URL responded", -1, socket.getInputStream().read())
                } catch (_: SocketException) {
                    // The server may reset this connection instead of returning EOF.
                }
            }
        } while (android.os.SystemClock.elapsedRealtime() < deadline)
        fail("Cast listener still accepting connections after revocation")
    }
}
