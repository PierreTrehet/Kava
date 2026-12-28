package com.kava.mobile

import java.net.InetAddress
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class NearbyCastTest {
    private val pc = NearbyDevice(
        "1".repeat(32), "Kava PC", NearbyAddress("192.168.1.30", 48751),
        "2".repeat(64), "3".repeat(64), true,
    )
    private val tv = InetAddress.getByName("192.168.1.45")
    private val video = NearbyItem.parse(JSONObject()
        .put("id", "a".repeat(32)).put("kind", "video").put("seconds", 90)
        .put("size", 4000).put("format", "mp4").put("version", "b".repeat(64))
        .put("stream", true).put("shared", true))
    private val session = "4".repeat(32)
    private val token = "5".repeat(64)
    private fun ticket() = JSONObject().put("session", session).put("token", token)
        .put("port", 56215).put("mime", "video/mp4")

    @Test
    fun directAccessIsScopedToOneSharedVideoAndATrustedReceiver() = runBlocking {
        val rejected = listOf(
            video.copy(shared = false), video.copy(stream = false), video.copy(size = 0),
            video.copy(format = "mkv"), video.copy(kind = Kind.AUDIO, format = "mp3"),
        )
        for (item in rejected) {
            assertNull(nearbyStartCast(item, pc, tv, { true }) { _, _ -> error("Unexpected command") })
        }
        for (text in listOf("0.0.0.0", "::1", "198.51.100.10", "127.0.0.1", pc.address.host)) {
            assertNull(nearbyStartCast(video, pc, InetAddress.getByName(text), { true }) { _, _ ->
                error("Unexpected receiver")
            })
        }
        assertNull(nearbyStartCast(video, pc, tv, { false }) { _, _ -> error("Disconnected") })
    }

    @Test
    fun noPairingMaterialOrForeignOriginCanGetIntoTheMediaUrl() = runBlocking {
        val commands = mutableListOf<String>()
        val lease = requireNotNull(nearbyStartCast(video, pc, tv, { true }) { command, body ->
            commands.add(command)
            if (command == "cast") {
                assertEquals(setOf("id", "version", "receiver"), body.keys().asSequence().toSet())
                assertEquals(tv.hostAddress, body.getString("receiver"))
                assertEquals(video.id, body.getString("id"))
                assertEquals(video.version, body.getString("version"))
                ticket().put("url", "https://example.org/private")
            } else {
                assertEquals(1, body.length())
                assertEquals(session, body.getString("session"))
                JSONObject()
            }
        })
        assertEquals("http://192.168.1.30:56215/" + token, lease.url)
        assertEquals("video/mp4", lease.mime)
        assertFalse(lease.toString().contains(token))
        assertTrue(lease.renew())
        lease.stop()
        lease.stop()
        assertFalse(lease.renew())
        assertEquals(listOf("cast", "cast/renew", "cast/stop"), commands)
        for (invalid in listOf(
            ticket().put("token", pc.secret), ticket().put("token", pc.pin),
            ticket().put("token", token + "/"), ticket().put("mime", "text/html"),
            ticket().put("port", pc.address.port), ticket().put("port", 80),
            ticket().put("session", "https://example.org/"),
        )) {
            assertNull(nearbyStartCast(video, pc, tv, { true }) { _, _ -> invalid })
        }
    }

    @Test
    fun cancelWhileOpeningClosesTheUnusedListener() = runBlocking {
        val entering = CompletableDeferred<Unit>()
        val resume = java.util.concurrent.CountDownLatch(1)
        val sent = java.util.concurrent.CopyOnWriteArrayList<String>()
        val opening = launch {
            nearbyStartCast(video, pc, tv, { true }) { command, _ ->
                sent.add(command)
                if (command == "cast") {
                    entering.complete(Unit)
                    check(resume.await(2, java.util.concurrent.TimeUnit.SECONDS))
                }
                ticket()
            }
        }
        entering.await()
        opening.cancel()
        resume.countDown()
        opening.join()
        assertEquals(listOf("cast", "cast/stop"), sent)
    }

    @Test
    fun refusalOrConnectionChangesDoNotRetryOrSilentlyRenew() = runBlocking {
        var posts = 0
        assertNull(nearbyStartCast(video, pc, tv, { true }) { _, _ ->
            posts++
            throw NearbyHttp(403)
        })
        assertEquals(1, posts)
        var live = true
        val commands = mutableListOf<String>()
        val lease = requireNotNull(nearbyStartCast(video, pc, tv, { live }) { cmd, _ ->
            commands.add(cmd)
            ticket()
        })
        live = false
        assertFalse(lease.renew())
        lease.stop()
        assertEquals(listOf("cast", "cast/stop"), commands)
    }
}
