package com.kava.mobile

import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import java.net.InetAddress
import java.net.ServerSocket
import java.net.SocketException
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicReference
import kotlin.concurrent.thread
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test

class Html5DeviceTest {
    private val app =
        InstrumentationRegistry.getInstrumentation().targetContext.applicationContext as Kava

    @Test
    fun anInvertedPostAlwaysSelectsTheSameVideoOrRefusesBeforeDownloading() = runBlocking {
        assumeTrue(
            BuildConfig.DEBUG &&
                InstrumentationRegistry.getArguments().getString("kavaMixedQueue") == "yes"
        )
        check(File(app.filesDir, ".kava-mobile-synthetic").isFile)
        val film =
            File(requireNotNull(app.getExternalFilesDir(null)), "window-fixture.mp4").readBytes()
        check(film.size in 1_000..4_000_000)
        // A valid, empty ISO BMFF free atom makes B byte-distinct while both players look alike.
        val second = film + byteArrayOf(0, 0, 0, 8) + "free".encodeToByteArray()
        val order = AtomicReference("ab")
        val requests = CopyOnWriteArrayList<String>()
        val pageHits = CopyOnWriteArrayList<String>()
        val temp =
            java.nio.file.Files.createTempDirectory(app.cacheDir.toPath(), "players-").toFile()
        ServerSocket(0, 10, InetAddress.getByName("127.0.0.1")).use { socket ->
            val page = "http://127.0.0.1:${socket.localPort}/post"
            val server =
                thread(isDaemon = true) {
                    try {
                        while (!socket.isClosed) {
                            socket.accept().use { peer ->
                                val reader = peer.getInputStream().bufferedReader()
                                val request = reader.readLine().orEmpty()
                                val path =
                                    request
                                        .substringAfter(' ')
                                        .substringBefore(' ')
                                        .substringBefore('?')
                                while (!reader.readLine().isNullOrEmpty()) Unit
                                val arrangement = order.get()
                                val current = path == "/post"
                                val body =
                                    if (current) {
                                        pageHits += arrangement
                                        val html =
                                            arrangement
                                                .mapIndexed { n, c ->
                                                    """<video src="/$c.mp4?token=synthetic${pageHits.size}-$n"></video>"""
                                                }
                                                .joinToString("")
                                        "<html><head><title>Atelier</title></head><body>$html</body></html>"
                                            .encodeToByteArray()
                                    } else {
                                        requests += path
                                        if (path == "/b.mp4") second else film
                                    }
                                val mime = if (current) "text/html" else "video/mp4"
                                val status =
                                    if (!current && arrangement == "db") "403 Forbidden"
                                    else "200 OK"
                                peer.getOutputStream().run {
                                    write(
                                        ("HTTP/1.1 $status\r\nContent-Type: $mime\r\n" +
                                                "Connection: close\r\nContent-Length: ${body.size}\r\n\r\n")
                                            .encodeToByteArray()
                                    )
                                    if (!request.startsWith("HEAD ")) write(body)
                                }
                            }
                        }
                    } catch (_: SocketException) {
                        /* closed */
                    }
                }
            try {
                val preview = app.engine.analyze(page)
                val selected = preview.items[1]
                val choice = DownloadChoice(Kind.VIDEO, Quality.LOW)
                assertEquals(2, selected.playlistIndex)
                assertTrue(selected.sourcePart.isHtml5Key)
                assertFalse(selected.toString().contains("synthetic"))
                order.set("ba")
                val playback = app.engine.analyzeItem(selected)
                val stream = requireNotNull(playback.streamPlan(choice)).primary.stream
                assertEquals("/b.mp4", java.net.URI(requireNotNull(stream).url).path)
                assertTrue(requests.isEmpty())
                pageHits.clear()
                val (copy, info) = app.engine.download(selected, choice, File(temp, "selected")) {}
                assertEquals(
                    "Only the validated snapshot may be used",
                    listOf("ba"),
                    pageHits.toList(),
                )
                assertEquals(listOf("/b.mp4"), requests.toList())
                assertArrayEquals(second, copy.readBytes())
                assertFalse(info.toString().contains("synthetic"))

                requests.clear()
                val legacy = selected.copy(sourcePart = "post-2")
                assertTrue(runCatching { app.engine.analyzeItem(legacy) }.isFailure)
                assertTrue(
                    runCatching { app.engine.download(legacy, choice, File(temp, "legacy")) {} }
                        .isFailure
                )
                for (changed in listOf("ac", "bb")) {
                    order.set(changed)
                    assertTrue(runCatching { app.engine.analyzeItem(selected) }.isFailure)
                    assertTrue(
                        runCatching {
                                app.engine.download(selected, choice, File(temp, changed)) {}
                            }
                            .isFailure
                    )
                }
                assertTrue(requests.isEmpty())

                // A broken CDN must never trigger yt-dlp's webpage_url fallback on load-info-json.
                pageHits.clear()
                order.set("db")
                val failure =
                    runCatching { app.engine.download(selected, choice, File(temp, "gone")) {} }
                        .exceptionOrNull()
                assertNotNull(failure)
                assertFalse(requireNotNull(failure).userMessage().contains("synthetic"))
                assertEquals(listOf("db"), pageHits.toList())
                assertTrue(requests.isNotEmpty() && requests.all { it == "/b.mp4" })
            } finally {
                socket.close()
                server.join(3000)
                temp.deleteRecursively()
            }
        }
    }
}
