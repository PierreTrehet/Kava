package com.kava.mobile

import java.io.Closeable
import java.net.Inet4Address
import java.net.InetAddress
import java.util.concurrent.atomic.AtomicBoolean
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

/** A single receiver can read one PC video. No pairing token is exposed to the receiver. */
internal interface CastDirectLease {
    val url: String
    val mime: String

    suspend fun renew(): Boolean

    suspend fun stop()
}

/** Keep the user's approval separate from the queue and from any subsequent Cast session. */
internal class CastDirectSelection
private constructor(
    private val mediaId: String,
    private val uri: String,
    private val device: String,
    private val address: InetAddress,
) {
    fun matches(id: String, source: String?) = mediaId == id && source == uri

    fun receiver(id: String?, ip: InetAddress?) = device == id && address == ip

    companion object {
        fun supports(item: Media): Boolean {
            if (
                item.kind != Kind.VIDEO ||
                    !item.ready ||
                    item.missing ||
                    item.size <= 0 ||
                    item.format !in setOf("MP4", "M4V", "WEBM")
            )
                return false
            val parts = item.id.split('-')
            if (
                parts.size != 3 ||
                    parts[0] != "pc" ||
                    !nearbyId.matches(parts[1]) ||
                    !nearbyDigest.matches(parts[2])
            )
                return false
            return item.uri == "$NEARBY_SCHEME://media/" + parts[1] + "/" + parts[2]
        }

        fun choose(item: Media, deviceId: String?, receiver: InetAddress?): CastDirectSelection? {
            if (
                !supports(item) ||
                    deviceId.isNullOrBlank() ||
                    receiver !is Inet4Address ||
                    !receiver.isSiteLocalAddress
            )
                return null
            return CastDirectSelection(item.id, requireNotNull(item.uri), deviceId, receiver)
        }
    }
}

private val directAddress = Regex("""http://([0-9.]{7,15}):([1-9][0-9]{3,4})/[a-f0-9]{64}""")

/**
 * Nearby verifies the paired PC. Also require a literal address on the selected TV's Wi-Fi here.
 */
internal fun castDirectEndpoint(
    url: String,
    mime: String,
    expected: String,
    phone: InetAddress,
    receiver: InetAddress,
    prefix: Int,
): Boolean {
    if (mime != expected || mime !in setOf("video/mp4", "video/webm")) return false
    if (
        phone !is Inet4Address ||
            receiver !is Inet4Address ||
            !phone.isSiteLocalAddress ||
            !receiver.isSiteLocalAddress ||
            !sameCastNetwork(phone, receiver, prefix)
    )
        return false
    val (ip, port) = directAddress.matchEntire(url)?.destructured ?: return false
    if (port.toInt() !in 1024..65535) return false
    val octets = ip.split('.')
    if (octets.size != 4) return false
    val bytes = ByteArray(4)
    for (index in bytes.indices) {
        val value = octets[index].toIntOrNull() ?: return false
        if (value !in 0..255 || value.toString() != octets[index]) return false
        bytes[index] = value.toByte()
    }
    val pc = InetAddress.getByAddress(bytes)
    return pc.isSiteLocalAddress && pc != receiver && sameCastNetwork(phone, pc, prefix)
}

private const val RENEW_MS = 5_000L
private const val EXPIRE_MS = 16_000L

/**
 * Called by the receiver's main-thread watchdog. Never block it on an outstanding TLS call. The
 * application scope also revokes the lease when the playback service is already closing.
 */
internal class CastDirectSession(
    private val lease: CastDirectLease,
    private val scope: CoroutineScope,
    private val clock: () -> Long,
) : Closeable {
    val url = lease.url
    private val closed = AtomicBoolean()
    private var issued = clock()
    private var pending: Job? = null

    fun tick(lost: () -> Unit) {
        if (closed.get()) return
        val sent = clock()
        if (sent - issued >= EXPIRE_MS) return revoke(lost)
        if (sent - issued < RENEW_MS || pending?.isActive == true) return
        pending =
            scope.launch {
                val ok = runCatching { lease.renew() }.getOrDefault(false)
                if (!closed.get()) {
                    if (!ok || clock() - issued >= EXPIRE_MS) revoke(lost) else issued = sent
                }
            }
    }

    private fun revoke(lost: () -> Unit) {
        close()
        lost()
    }

    override fun close() {
        if (!closed.compareAndSet(false, true)) return
        pending?.cancel()
        scope.launch { runCatching { lease.stop() } }
    }
}
