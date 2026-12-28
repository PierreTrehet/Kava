package com.kava.mobile

import java.net.Inet4Address
import java.net.InetAddress
import java.util.concurrent.atomic.AtomicBoolean
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.withContext
import org.json.JSONObject

// Only the controller speaks the pinned TLS protocol. The TV sees an independent,
// single-file capability. Never add these objects or their URLs to the log or Room.
internal typealias NearbyCastPost = (String, JSONObject) -> JSONObject

internal class NearbyCastLease(
    override val url: String,
    override val mime: String,
    private val session: String,
    private val active: () -> Boolean,
    private val post: NearbyCastPost,
) : CastDirectLease {
    private val closed = AtomicBoolean()

    override suspend fun renew(): Boolean = withContext(Dispatchers.IO) {
        try {
            if (closed.get() || !active()) return@withContext false
            post("cast/renew", JSONObject().put("session", session))
            !closed.get() && active()
        } catch (error: CancellationException) {
            throw error
        } catch (_: Exception) {
            false
        }
    }

    override suspend fun stop() {
        if (closed.compareAndSet(false, true)) closeCast(session, post)
    }
}

private suspend fun closeCast(session: String, post: NearbyCastPost) {
    withContext(Dispatchers.IO + NonCancellable) {
        // If the network has gone down, the PC also closes the listener on expiry.
        runCatching { post("cast/stop", JSONObject().put("session", session)) }
    }
}

internal suspend fun nearbyStartCast(
    item: NearbyItem,
    pc: NearbyDevice,
    receiver: InetAddress,
    active: () -> Boolean,
    post: NearbyCastPost,
): NearbyCastLease? {
    if (!item.castableFromPc ||
        receiver !is Inet4Address || !receiver.isSiteLocalAddress) return null
    val target = receiver.hostAddress ?: return null
    if (target == pc.address.host) return null
    var session: String? = null
    var pending: NearbyCastLease? = null
    try {
        val result = withContext(Dispatchers.IO) {
            if (!active()) return@withContext null
            val response = post(
                "cast", JSONObject().put("id", item.id).put("version", item.version).put("receiver", target)
            )
            val id = response.getString("session").also { require(nearbyId.matches(it)) }
            session = id
            val token = response.getString("token")
            require(nearbyDigest.matches(token) && token != pc.secret && token != pc.pin)
            val mime = response.getString("mime")
            require(mime == nearbyMime(item.kind, item.format))
            // Construct the origin locally. Neither a redirect, a URL nor a host
            // sent by a peer is an acceptable destination for the receiver.
            val address = NearbyAddress(pc.address.host, response.get("port") as Int)
            require(address.port != pc.address.port && active())
            NearbyCastLease("http://$address/$token", mime, id, active, post)
                .also { pending = it }
        }
        session = null
        pending = null
        return result
    } catch (error: CancellationException) {
        throw error
    } catch (_: Exception) {
        return null
    } finally {
        // withContext may discard its result if the Cast item changed in flight.
        val opened = pending
        if (opened != null) opened.stop() else session?.let { closeCast(it, post) }
    }
}
