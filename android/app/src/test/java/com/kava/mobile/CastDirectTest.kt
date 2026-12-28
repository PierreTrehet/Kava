package com.kava.mobile

import java.io.IOException
import java.net.InetAddress
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import org.junit.Assert.*
import org.junit.Test

class CastDirectTest {
    private val key = "b".repeat(32)
    private val version = "2".repeat(64)
    private val video =
        Media(
            id = "pc-$key-$version",
            url = "",
            title = "Film",
            kind = Kind.VIDEO,
            phase = Phase.READY,
            uri = "kava-nearby://media/$key/$version",
            fileName = "Kava.mp4",
            size = 100L,
        )
    private val phone = InetAddress.getByName("192.168.30.4")
    private val tv = InetAddress.getByName("192.168.30.19")
    private val path = "/" + "a1".repeat(32)

    @Test
    fun optInAppliesOnlyToTheFinalPcVideoAndSelectedReceiver() {
        val request = requireNotNull(CastDirectSelection.choose(video, "one", tv))
        assertTrue(request.matches(video.id, video.uri))
        assertFalse(request.matches(video.id, video.uri + "0"))
        assertFalse(request.matches("another", video.uri))
        assertTrue(request.receiver("one", tv))
        assertFalse(request.receiver("two", tv))
        assertFalse(request.receiver("one", phone))
        assertFalse(request.receiver(null, tv))
        assertTrue(CastDirectSelection.supports(video.copy(fileName = "Kava.m4v")))
        assertTrue(CastDirectSelection.supports(video.copy(fileName = "Kava.webm")))
        listOf(
                video.copy(kind = Kind.AUDIO),
                video.copy(phase = Phase.RUNNING),
                video.copy(size = 0),
                video.copy(missing = true),
                video.copy(fileName = "Kava.mkv"),
                video.copy(uri = "content://media/42"),
                video.copy(uri = video.uri + "?v=1"),
                video.copy(id = "pc-$key-" + "a".repeat(64)),
                video.copy(uri = null, savedLink = true, url = "https://example.org/file.mp4"),
            )
            .forEach {
                assertFalse(CastDirectSelection.supports(it))
                assertNull(CastDirectSelection.choose(it, "one", tv))
            }
        assertNull(CastDirectSelection.choose(video, null, tv))
        assertNull(CastDirectSelection.choose(video, "", tv))
        assertNull(CastDirectSelection.choose(video, "one", null))
        for (ip in
            listOf(
                "127.0.0.1",
                "0.0.0.0",
                "224.0.0.3",
                "8.8.8.8",
                "169.254.2.3",
                "fd00::1",
            )) assertNull(CastDirectSelection.choose(video, "one", InetAddress.getByName(ip)))
    }

    @Test
    fun temporaryCaptionsArePlainWebVttAndOnlyApplyToTheExactPcVideoVersion() {
        val text =
            "WEBVTT\n\nNOTE ignored\nprivate note\n\n00:08.000 --> 00:10.000\n<b>Oui</b> &amp; non\n"
        val selection = CastCaptions.Session.parse(video, "private.fr.vtt", text)
        assertEquals("fr", selection.language)
        assertEquals(1, selection.count)
        val resource = requireNotNull(selection.forMedia(video))
        assertEquals("text/vtt", resource.mime)
        val bytes = resource.open(0, resource.length - 1).use { it.readBytes() }
        assertEquals(
            "WEBVTT\n\n00:00:08.000 --> 00:00:10.000\nOui &amp; non\n\n",
            bytes.toString(Charsets.UTF_8),
        )
        assertArrayEquals(bytes.copyOfRange(3, 8), resource.open(3, 7).use { it.readBytes() })
        assertNull(selection.forMedia(video.copy(id = "other")))
        assertNull(selection.forMedia(video.copy(uri = video.uri + "0")))
        assertNull(selection.forMedia(video.copy(missing = true)))
    }

    @Test
    fun temporaryCaptionsRejectUnrelatedDocumentsAndLocalRows() {
        val text = "1\n00:08,000 --> 00:10,000\nBonjour\n"
        assertThrows(KavaError::class.java) { CastCaptions.Session.parse(video, "other.txt", text) }
        assertThrows(KavaError::class.java) {
            CastCaptions.Session.parse(video, "track.vtt", "invalid")
        }
        assertThrows(KavaError::class.java) {
            CastCaptions.Session.parse(video.copy(uri = "content://media/13"), "local.srt", text)
        }
    }

    @Test
    fun singleFileEndpointIsBoundToThePrivateWifiAndExpectedVideoFormat() {
        val origin = "http://192.168.30.18:50050"
        fun valid(url: String, type: String = "video/mp4", prefix: Int = 24) =
            castDirectEndpoint(url, type, "video/mp4", phone, tv, prefix)
        assertTrue(valid(origin + path))
        assertFalse(valid(origin + path, type = "audio/mp4"))
        assertFalse(valid(origin + path, type = "video/webm"))
        assertFalse(valid(origin + path, prefix = 32))
        assertFalse(valid(origin + path, prefix = 0))
        for (uri in
            listOf(
                "http://192.168.30.18:443$path",
                "http://192.168.30.18:65536$path",
                "http://192.168.30.19:1025$path",
                "http://192.168.30.4:1234$path",
                "http://10.0.0.1:5044$path",
                "http://127.0.0.1:5044$path",
                "http://host.local:5044$path",
                "http://user@192.168.30.18:5044$path",
                "http://192.168.30.018:5044$path",
                "$origin/",
                "$origin$path?key=1",
                "$origin$path#x",
                "$origin$path/other",
                "$origin$path/",
                "$origin/../$path",
                "$origin/1234",
                origin + path.uppercase(),
            )) assertFalse(valid(uri))
    }

    private class Lease : CastDirectLease {
        override val url = "never logged"
        override val mime = "video/mp4"
        var stops = 0
        var renewals = 0
        var response: suspend () -> Boolean = { true }

        override suspend fun renew(): Boolean {
            renewals++
            return response()
        }

        override suspend fun stop() {
            stops++
        }
    }

    private fun monitor(check: (Lease, CastDirectSession, (Long) -> Unit, () -> Int) -> Unit) {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        val lease = Lease()
        var clock = 0L
        var lost = 0
        val session = CastDirectSession(lease, scope) { clock }
        try {
            check(
                lease,
                session,
                { ms ->
                    clock = ms
                    session.tick { lost++ }
                },
                { lost },
            )
        } finally {
            session.close()
            scope.cancel()
        }
        assertEquals(1, lease.stops)
    }

    @Test
    fun aSingleControllerRenewsWhileActiveAndStopsExactlyOnce() =
        monitor { lease, session, tick, lost ->
            tick(0)
            tick(4_999)
            assertEquals(0, lease.renewals)
            tick(5_000)
            tick(9_000)
            assertEquals(1, lease.renewals)
            tick(10_000)
            tick(15_000)
            assertEquals(3, lease.renewals)
            session.close()
            session.close()
            tick(25_000)
            assertEquals(3, lease.renewals)
            assertEquals(0, lost())
        }

    @Test
    fun expiryAfterSuspensionCannotRenewOrRestartTheReceiver() = monitor { lease, _, tick, lost ->
        tick(16_000)
        tick(30_000)
        assertEquals(1, lost())
        assertEquals(0, lease.renewals)
        assertEquals(1, lease.stops)
    }

    @Test
    fun refusalOrTransportFailureRevokesInsteadOfSwitchingSource() {
        for (failure in listOf(false, true)) monitor { lease, _, tick, lost ->
            lease.response = { if (failure) throw IOException() else false }
            tick(5_000)
            tick(10_000)
            assertEquals(1, lost())
            assertEquals(1, lease.renewals)
            assertEquals(1, lease.stops)
        }
    }

    @Test
    fun pendingRenewalDoesNotOverlapAndCannotInterruptAFollowingItem() =
        monitor { lease, session, tick, lost ->
            val answer = CompletableDeferred<Boolean>()
            lease.response = { answer.await() }
            tick(5_000)
            tick(10_000)
            assertEquals(1, lease.renewals)
            session.close()
            answer.complete(false)
            assertEquals(0, lost())
            assertEquals(1, lease.stops)
        }

    @Test
    fun successReturningAfterExpiryCannotReviveAnOldGrant() {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        val lease = Lease()
        var now = 0L
        val answer = CompletableDeferred<Boolean>()
        lease.response = { answer.await() }
        val session = CastDirectSession(lease, scope) { now }
        var losses = 0
        try {
            now = 5_000L
            session.tick { losses++ }
            now = 18_000L
            answer.complete(true)
            assertEquals(1, losses)
            assertEquals(1, lease.stops)
            session.tick { losses++ }
            assertEquals(1, losses)
        } finally {
            session.close()
            scope.cancel()
        }
    }

    @Test
    fun blockedRenewalCannotOutliveTheServerDeadline() = monitor { lease, _, tick, lost ->
        val answer = CompletableDeferred<Boolean>()
        lease.response = { answer.await() }
        tick(5_000)
        tick(16_001)
        assertEquals(1, lost())
        answer.complete(true)
        tick(20_000)
        assertEquals(1, lease.renewals)
        assertEquals(1, lease.stops)
    }
}
