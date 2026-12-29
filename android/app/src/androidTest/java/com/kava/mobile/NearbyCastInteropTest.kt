package com.kava.mobile

import android.net.ConnectivityManager
import android.os.Build
import androidx.core.net.toUri
import androidx.media3.common.MediaItem
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Socket
import java.net.URI
import java.util.concurrent.atomic.AtomicBoolean
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import org.json.JSONObject
import org.junit.Assume.assumeTrue
import org.junit.Test

/** The synthetic TV reads the real single-file socket, via the emulator's host alias. */
class NearbyCastInteropTest {
    private val app get() =
        InstrumentationRegistry.getInstrumentation().targetContext.applicationContext as Kava

    private fun socket(uri: URI) = Socket().apply {
        check(uri.scheme == "http" && uri.host == "10.0.2.2")
        check(uri.port in 1024..65535)
        // The API 29 emulator can mark arbitrary payload bytes as urgent on
        // close. Keep them in order and verify the complete response digest.
        setOOBInline(true)
        soTimeout = 5_000
        connect(InetSocketAddress(uri.host, uri.port), 1_500)
    }

    private fun receive(uri: URI, range: String? = null): ByteArray = socket(uri).use { client ->
        val request = buildString {
            append("GET ").append(uri.rawPath).append(" HTTP/1.1\r\nHost: ").append(uri.rawAuthority)
            append("\r\nOrigin: https://example.org\r\n")
            range?.let { append("Range: bytes=$it\r\n") }
            append("\r\n")
        }
        client.getOutputStream().write(request.toByteArray())
        val result = client.getInputStream().readBytes()
        val head = result.copyOfRange(0, minOf(4096, result.size)).toString(Charsets.ISO_8859_1)
            .substringBefore("\r\n\r\n").lowercase()
        check(if (range == null) head.startsWith("http/1.1 200") else head.startsWith("http/1.1 206"))
        check("access-control-allow-origin: *" in head && "content-type: video/mp4" in head)
        check("authorization:" !in head && "cookie:" !in head)
        return result.copyOfRange(head.length + 4, result.size)
    }

    private suspend fun closed(uri: URI) = withTimeout(5_000) {
        while (runCatching { socket(uri).close() }.isSuccess) delay(80)
    }

    @Test
    fun pcProvidesOnlyOneVideoToTheSelectedReceiver() = runBlocking(Dispatchers.IO) {
        val avd = InstrumentationRegistry.getArguments().getString("kavaNearbyLab").orEmpty()
        assumeTrue(avd in setOf("KavaNearbyQA50", "KavaNearbyQA51", "KavaNearbyQA52"))
        assumeTrue(BuildConfig.DEBUG && Build.HARDWARE in setOf("ranchu", "goldfish"))
        val handoff = File(app.filesDir, "nearby-lab.json")
        check(handoff.isFile && handoff.length() in 64..65536)
        val invitation = runCatching { JSONObject(handoff.readText()) }.getOrNull() ?: error("Lab data")
        check(handoff.delete())
        app.recovered.await()
        check(NearbyVault(app).load().isEmpty() && app.catalog.allMedia().isEmpty())
        val nearby = app.nearby
        val endpoint = invitation.getString("endpoint")
        check(NearbyAddress.parse(endpoint).host == "10.0.2.2")
        nearby.manual(endpoint, invitation.getString("pin"), invitation.getString("manual"), avd, true).join()
        check(nearby.ui.value.pending != null)
        nearby.confirm()
        val paired = withTimeout(20_000) { nearby.ui.first { it.pending == null && !it.working } }
        check(paired.connected)
        val pc = requireNotNull(paired.device)
        val item = withTimeout(20_000) {
            while (nearby.ui.value.catalog.shared.isEmpty()) {
                delay(150)
                nearby.reconnect().join()
            }
            nearby.ui.value.catalog.shared.single()
        }
        check(item.castableFromPc && item.size > NEARBY_CHUNK)
        val client = NearbyTransport(app, pc)
        try {
            val digest = client.checkedSizes(listOf(item)).getValue(item.id)
            val video = item.asMedia(0)
            nearby.media.value = listOf(video)
            val source = requireNotNull(video.uri).toUri()
            val selected = MediaItem.Builder().setMediaId(video.id).setUri(source).build()
            // Both addresses are fixture values. No socket is opened to the
            // synthetic TV or the phone, only to the host alias above.
            val tv = InetAddress.getByName("10.0.2.99")
            val network = CastNetwork(
                requireNotNull(app.getSystemService(ConnectivityManager::class.java).activeNetwork),
                InetAddress.getByName("10.0.2.16"), tv, 24,
            )
            val selection = requireNotNull(CastDirectSelection.choose(video, "fixture", tv))
            val data = app.prepareCast(selected, network, null, selection)
            val previous = try {
                val playback = CastPlayback(CastTicket(video.id, 1), CastPhase.PLAYING, 3_500, true)
                val load = data.request(playback, 1f, discreet = true)
                val media = requireNotNull(load.mediaInfo)
                check(load.currentTime == 3_500L && media.contentType == "video/mp4")
                val url = requireNotNull(media.contentUrl)
                val access = requireNotNull(data.direct)
                check(url == access.url && listOf(pc.secret, pc.pin, item.id, item.version, video.id, "clip.mp4")
                    .none { it in url })
                val uri = URI(url)
                val range = receive(uri, "173-399")
                check(range.contentEquals(client.range(item, 173, 399, true)))
                val lost = AtomicBoolean()
                // The initial PC lease is 16 s. Keep the real control path
                // alive past expiry, then read an entire multi-block response.
                repeat(18) {
                    delay(1_000)
                    withContext(Dispatchers.Main) { access.tick { lost.set(true) } }
                    check(!lost.get())
                }
                check(nearbyHash(receive(uri)) == digest)
                uri
            } finally {
                data.close()
            }
            closed(previous)
            val next = requireNotNull(nearby.beginCast(source, tv))
            try {
                val url = URI(next.url)
                check(url.rawPath != previous.rawPath)
                closed(url)
                check(!next.renew())
            } finally { next.stop() }
            check(nearby.beginCast(source, tv) == null)
            check(client.range(item, 0, 7, true).size == 8)
            check(app.catalog.allMedia().isEmpty())
        } finally {
            nearby.media.value = emptyList()
            client.close()
        }
    }
}
