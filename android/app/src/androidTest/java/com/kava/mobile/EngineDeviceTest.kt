package com.kava.mobile

import android.media.MediaMetadataRetriever
import androidx.core.net.toUri
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import java.net.InetAddress
import java.net.ServerSocket
import java.net.SocketException
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.UUID
import kotlin.concurrent.thread
import kotlin.math.PI
import kotlin.math.sin
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test

class EngineDeviceTest {
    private val context = InstrumentationRegistry.getInstrumentation().targetContext
    private val engine = (context.applicationContext as Kava).engine

    @Test
    fun runtimeWorks() = runBlocking { assertEquals(BuildConfig.ENGINE_VERSION, engine.version()) }

    private suspend fun withPodcast(block: suspend (String) -> Unit) {
        val data = wave()
        ServerSocket(0, 10, InetAddress.getByName("127.0.0.1")).use { socket ->
            val host = "http://127.0.0.1:${socket.localPort}"
            val feed =
                """<?xml version="1.0" encoding="UTF-8"?>
                <rss version="2.0"><channel><title>Kava</title>
                <item><title>Premier</title><enclosure url="$host/a.wav" type="audio/wav" length="${data.size}"/></item>
                <item><title>Second</title><enclosure url="$host/b.wav" type="audio/wav" length="${data.size}"/></item>
                </channel></rss>"""
                    .toByteArray()
            val server =
                thread(isDaemon = true) {
                    try {
                        while (!socket.isClosed) {
                            socket.accept().use { peer ->
                                val reader = peer.getInputStream().bufferedReader()
                                val request = reader.readLine().orEmpty()
                                val rss = request.contains("/episodes.xml ")
                                val body = if (rss) feed else data
                                val mime = if (rss) "application/rss+xml" else "audio/wav"
                                while (!reader.readLine().isNullOrEmpty()) Unit
                                peer.getOutputStream().run {
                                    write(
                                        ("HTTP/1.1 200 OK\r\nContent-Type: $mime\r\n" +
                                                "Connection: close\r\nContent-Length: ${body.size}\r\n\r\n")
                                            .toByteArray()
                                    )
                                    if (!request.startsWith("HEAD ")) write(body)
                                }
                            }
                        }
                    } catch (_: SocketException) {
                        /* server closed */
                    }
                }
            try {
                block(host)
            } finally {
                socket.close()
                server.join(3000)
            }
        }
    }

    @Test
    fun downloadAndExtractRealAudio() = runBlocking {
        withPodcast { host ->
            val dir = File(context.cacheDir, "instrumentation-audio")
            try {
                val preview = engine.analyze("$host/kava.wav")
                assertTrue(preview.allowsAudio)
                var progressed = false
                val (file, _) =
                    engine.download(preview.items.single(), DownloadChoice(Kind.AUDIO), dir) {
                        if (it.received > 0) progressed = true
                    }
                assertTrue(progressed)
                assertEquals("mp3", file.extension)
                val probe = MediaMetadataRetriever()
                try {
                    probe.setDataSource(file.path)
                    val length =
                        probe
                            .extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)!!
                            .toLong()
                    assertTrue("unexpected duration $length", length in 1900..2200)
                    assertEquals(
                        "audio/mpeg",
                        probe.extractMetadata(MediaMetadataRetriever.METADATA_KEY_MIMETYPE),
                    )
                } finally {
                    probe.release()
                }
            } finally {
                dir.deleteRecursively()
            }
        }
    }

    @Test
    fun movedEpisodeCannotReplaceTheRequestedOneAtItsOldIndex() = runBlocking {
        withPodcast { host ->
            val folder = File(context.cacheDir, "post-edition-" + UUID.randomUUID())
            val source = Candidate("$host/episodes.xml", "Second", playlistIndex = 1, sourcePart = "b")
            val choice = DownloadChoice(Kind.AUDIO, Quality.LOW, "m4a")
            try {
                // The old position now holds 'a'. The extractor must neither play it nor accept a
                // completed file for the saved 'b' card, even when both waveforms are identical.
                assertTrue(runCatching { engine.analyzeItem(source) }.isFailure)
                assertTrue(runCatching { engine.download(source, choice, folder) {} }.isFailure)
                assertTrue(folder.listFiles().orEmpty().none { it.extension == "m4a" })
                val corrected = source.copy(playlistIndex = 2)
                val selected = engine.analyzeItem(corrected).items.single()
                assertEquals("b", selected.sourcePart)
                val (copy, _) = engine.download(selected, choice, folder) {}
                assertTrue(copy.isFile && copy.length() > 0L)
            } finally {
                folder.deleteRecursively()
            }
        }
    }

    @Test
    fun selectSecondEpisodeAndPublishToMusic() = runBlocking {
        withPodcast { host ->
            val app = context.applicationContext as Kava
            app.recovered.await()
            val preview = engine.analyze("$host/episodes.xml")
            assertTrue(preview.playlist)
            assertEquals(2, preview.items.size)
            val candidate = preview.items.last()
            assertTrue(candidate.url.endsWith("b.wav") || candidate.playlistIndex == 2)
            val choice = DownloadChoice(Kind.AUDIO, Quality.LOW, "m4a")
            val item = Media.queued(candidate, choice, "", System.currentTimeMillis())
            val directory = app.files.directory(item.id)
            val name = "KavaTest-${UUID.randomUUID()}"
            try {
                val (file, _) = engine.download(candidate, choice, directory) {}
                assertEquals("m4a", file.extension)
                app.catalog.insert(listOf(item))
                assertEquals(1, app.catalog.claim(item.id))
                app.files.publish(item, file, candidate.copy(title = name))
                val saved = app.catalog.get(item.id)!!
                assertTrue(saved.ready)
                assertEquals("$name.m4a", saved.fileName)
                val uri = requireNotNull(saved.uri).toUri()
                val bytes = context.contentResolver.openInputStream(uri)!!.use { it.readBytes() }
                assertArrayEquals(file.readBytes(), bytes)
                app.files.move(saved, "KavaTest")
                val moved = app.catalog.get(saved.id)!!
                assertEquals("KavaTest", moved.folder)
                // The destructive confirmation must still identify this exact file.
                assertTrue(runCatching { app.files.remove(saved) }.isFailure)
                assertEquals(moved.uri, app.catalog.get(saved.id)?.uri)
                assertArrayEquals(
                    bytes,
                    context.contentResolver.openInputStream(uri)!!.use { it.readBytes() },
                )
                app.files.remove(moved)
                assertNull(app.catalog.get(saved.id))
                assertFalse(
                    runCatching { context.contentResolver.openInputStream(uri)?.use { true } }
                        .getOrNull() == true
                )
            } finally {
                val saved = app.catalog.get(item.id)
                if (saved?.ready == true && saved.fileName.startsWith(name)) app.files.remove(saved)
                app.catalog.cancel(item.id)
                directory.deleteRecursively()
            }
        }
    }

    @Test
    fun optionalPublicLink() = runBlocking {
        val url = InstrumentationRegistry.getArguments().getString("kavaLink").orEmpty()
        assumeTrue("Optional public sample", url.isNotBlank())
        val preview = engine.analyze(url)
        assertTrue(preview.items.isNotEmpty())
        println(
            "Kava: ${preview.title}, ${preview.tracks.size} tracks, ${preview.items.size} items"
        )
        if (InstrumentationRegistry.getArguments().getString("kavaSample") == "yes") {
            val dir = File(context.cacheDir, "public-sample")
            try {
                val (file, _) =
                    engine.download(
                        preview.items.first(),
                        DownloadChoice(Kind.VIDEO, Quality.LOW),
                        dir,
                    ) {}
                assertTrue(file.length() > 1024)
                val probe = MediaMetadataRetriever()
                try {
                    probe.setDataSource(file.path)
                    assertEquals(
                        "yes",
                        probe.extractMetadata(MediaMetadataRetriever.METADATA_KEY_HAS_VIDEO),
                    )
                } finally {
                    probe.release()
                }
            } finally {
                dir.deleteRecursively()
            }
        }
    }

    private fun wave(): ByteArray {
        val rate = 22050
        val size = rate * 2 * 2
        return ByteBuffer.allocate(44 + size)
            .order(ByteOrder.LITTLE_ENDIAN)
            .apply {
                put("RIFF".toByteArray())
                putInt(size + 36)
                put("WAVEfmt ".toByteArray())
                putInt(16)
                putShort(1)
                putShort(1)
                putInt(rate)
                putInt(rate * 2)
                putShort(2)
                putShort(16)
                put("data".toByteArray())
                putInt(size)
                repeat(size / 2) {
                    putShort((sin(2.0 * PI * 330 * it / rate) * 6000).toInt().toShort())
                }
            }
            .array()
    }
}
