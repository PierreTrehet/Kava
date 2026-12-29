package com.kava.mobile

import android.net.ConnectivityManager
import android.annotation.SuppressLint
import android.net.Network
import android.net.NetworkCapabilities
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.os.Build
import android.os.Looper
import java.io.IOException
import java.net.Inet4Address
import java.net.InetAddress
import java.net.Proxy
import java.net.SocketException
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference
import javax.net.ssl.SSLContext
import javax.net.ssl.X509TrustManager
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import okhttp3.Call
import okhttp3.ConnectionPool
import okhttp3.CookieJar
import okhttp3.Dns
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import org.json.JSONArray
import org.json.JSONObject

internal class NearbyHttp(val code: Int) : IOException(
    when (code) {
        401 -> "Le PC ne reconnaît plus ce téléphone. Renouvelle la liaison."
        403 -> "Le PC a refusé cet accès. Vérifie l’autorisation dans Mes appareils."
        404, 410 -> "Cette invitation, ce partage ou ce fichier n’est plus disponible."
        409, 412, 416 -> "La sélection a changé. Actualise le catalogue avant de reprendre."
        413 -> "Ce lot est trop grand. Choisis moins de titres."
        415 -> "Ce format n’est pas lisible sur l’autre appareil."
        422 -> "La copie est différente de l’original. Relance le transfert."
        423 -> "Ce titre est déjà ouvert. Ferme le lecteur sur l’appareil concerné avant de réessayer."
        424 -> "Le PC télécharge déjà ce titre. Vérifie ses transferts, puis reprends l’envoi pour comparer les copies."
        425 -> "Confirme aussi l’association sur le PC."
        428 -> "Le PC ne peut pas associer cette page à la même édition. Vérifie sa fiche ou annule l’envoi et propose le fichier seul."
        429 -> "Le PC traite déjà plusieurs demandes. Réessaie dans un instant."
        507 -> "Espace insuffisant ou dossier de réception inaccessible sur le PC."
        else -> "Échange interrompu. Vérifie que Kava reste ouvert sur le PC."
    }
)

// A Kava identity is a pinned, self-signed, single-certificate TLS endpoint.
// The manual path supplies its first 96 bits. Store the full verified pin before
// sending the first credential or attempting service rediscovery.
@SuppressLint("CustomX509TrustManager") // Single pinned device, never a permissive trust manager.
internal class NearbyPin(private val expected: String) : X509TrustManager {
    @Volatile var verified: String? = null
        private set

    init {
        require(expected.length == 24 || expected.length == 64)
        require(expected.all { it in '0'..'9' || it in 'a'..'f' })
    }

    override fun checkClientTrusted(chain: Array<out X509Certificate>?, authType: String?) {
        throw CertificateException("Kava client")
    }

    override fun checkServerTrusted(chain: Array<out X509Certificate>?, authType: String?) {
        val leaf = chain?.singleOrNull() ?: throw CertificateException("Kava TLS")
        leaf.checkValidity()
        val actual = nearbyHash(leaf.encoded)
        if (!actual.startsWith(expected)) throw CertificateException("Kava pin")
        verified = actual
    }

    override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
}

internal class NearbyDevice(
    val id: String,
    val name: String,
    val address: NearbyAddress,
    val pin: String,
    val secret: String,
    val remember: Boolean,
) {
    init {
        require(nearbyId.matches(id) && nearbyDigest.matches(pin) && nearbyDigest.matches(secret))
    }

    val artworkPeer: String by lazy { nearbyHash("art1/$id/$pin/$secret") }

    fun moved(next: NearbyAddress) = NearbyDevice(id, name, next, pin, secret, remember)
}

// Only endpoint discovery may be retried. Never replay a write after a
// disconnect, and never replace a pinned PC with an advertised identity.
internal suspend fun <T> nearbyReconnect(
    device: NearbyDevice,
    chosen: NearbyAddress?,
    discover: suspend () -> List<NearbyAddress>,
    hello: (NearbyDevice) -> T,
): T {
    try {
        return hello(if (chosen == null) device else device.moved(chosen))
    } catch (first: IOException) {
        if (first is NearbyHttp || first is NearbyProblem || chosen != null) throw first
        for (candidate in discover().distinct().filterNot { it == device.address }.take(4)) {
            try {
                return hello(device.moved(candidate))
            } catch (problem: IOException) {
                if (problem is NearbyHttp || problem is NearbyProblem) throw problem
            }
        }
        throw first
    }
}

internal class NearbyPending(
    val phone: NearbyDevice,
    val expires: Long,
    val comparison: String,
)

private fun allowed(caps: NetworkCapabilities?, unmetered: Boolean): Boolean =
    caps != null && !caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) &&
        !caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN) &&
        (caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) ||
            caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)) &&
        (!unmetered || caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED))

// null means no usable IPv4 prefix. Zero means known prefixes, none matching.
internal class NearbyRoute<N>(val network: N, val matchingPrefix: Int?) {
    val outsideSubnet get() = matchingPrefix == 0
}

// Prefer the longest match. Ties and routed destinations keep the active network first.
internal fun <N> nearbyRoute(
    address: NearbyAddress,
    networks: List<N>,
    eligible: (N) -> Boolean,
    links: (N) -> List<Pair<InetAddress, Int>>,
): NearbyRoute<N>? = networks.filter(eligible).map { network ->
    val prefix = links(network)
        .filter { (ip, bits) ->
            ip is Inet4Address && ip != address.ip && bits in 1..32 && !ip.isAnyLocalAddress &&
                !ip.isLoopbackAddress && !ip.isMulticastAddress && !ip.isLinkLocalAddress
        }.maxOfOrNull { (ip, bits) ->
            if (sameCastNetwork(ip, address.ip, bits)) bits else 0
        }
    NearbyRoute(network, prefix)
}.maxByOrNull { it.matchingPrefix ?: 0 }

@Suppress("DEPRECATION")
private fun localNetwork(
    manager: ConnectivityManager, address: NearbyAddress, unmetered: Boolean,
): NearbyRoute<Network> {
    val networks = (listOfNotNull(manager.activeNetwork) + manager.allNetworks).distinct()
    return nearbyRoute(address, networks, { allowed(manager.getNetworkCapabilities(it), unmetered) }) {
        manager.getLinkProperties(it)?.linkAddresses.orEmpty().map { link -> link.address to link.prefixLength }
    } ?: throw NearbyProblem(
        if (unmetered) "Connecte-toi au même Wi-Fi non facturé que le PC."
        else "Connecte-toi au même Wi-Fi que le PC. La liaison n’utilise pas les données mobiles."
    )
}

// Only diagnose a failed socket during the initial exchange. Leave HTTP, TLS,
// permission errors and validation of the returned comparison code alone.
internal inline fun <T> nearbyPairRequest(
    address: NearbyAddress, outsideSubnet: Boolean, send: () -> T,
): T = try {
    send()
} catch (failure: IOException) {
    if (failure !is SocketException && failure !is SocketTimeoutException) throw failure
    throw NearbyProblem(
        if (outsideSubnet) "PC inaccessible (${address.host}). Sur le PC, ouvre « Changer d’adresse réseau », " +
            "choisis le Wi-Fi ou l’Ethernet puis scanne le nouveau QR ou saisis les nouveaux codes."
        else "PC inaccessible. Vérifie le partage dans Kava et le pare-feu Windows. " +
            "Évite les réseaux invités qui isolent les appareils."
    )
}

private val jsonType = "application/json".toMediaType()
private val binaryType = "application/octet-stream".toMediaType()

internal class NearbyTransport(
    private val app: Kava,
    private val address: NearbyAddress,
    private val pin: String,
    private val secret: String? = null,
) {
    constructor(app: Kava, device: NearbyDevice) : this(app, device.address, device.pin, device.secret)

    private val manager = app.getSystemService(ConnectivityManager::class.java)
    private val route = localNetwork(manager, address, app.options.value.unmetered)
    private val network = route.network
    private val trust = NearbyPin(pin)
    private val phoneCall = AtomicReference<Call?>()
    private val tls = SSLContext.getInstance("TLS").apply { init(null, arrayOf(trust), null) }
    private val client = OkHttpClient.Builder()
        .socketFactory(network.socketFactory)
        .dns(object : Dns {
            override fun lookup(hostname: String): List<InetAddress> {
                if (hostname != address.host) throw UnknownHostException()
                return listOf(address.ip)
            }
        })
        .sslSocketFactory(tls.socketFactory, trust)
        .hostnameVerifier { hostname, session ->
            hostname == address.host && session.peerCertificates.singleOrNull()?.let {
                nearbyHash(it.encoded).startsWith(pin)
            } == true
        }
        .proxy(Proxy.NO_PROXY)
        .cookieJar(CookieJar.NO_COOKIES)
        .followRedirects(false)
        .followSslRedirects(false)
        // End idle sockets before the PC's 15 s HTTP header deadline. A
        // controller can remain active while a separate media reader sleeps.
        .connectionPool(ConnectionPool(4, 8, TimeUnit.SECONDS))
        .retryOnConnectionFailure(false)
        .connectTimeout(4, TimeUnit.SECONDS)
        .readTimeout(20, TimeUnit.SECONDS)
        .writeTimeout(20, TimeUnit.SECONDS)
        .build()

    init {
        require(secret == null || nearbyDigest.matches(pin) && nearbyDigest.matches(secret))
    }

    fun usable() = allowed(manager.getNetworkCapabilities(network), app.options.value.unmetered)

    fun forDevice(device: NearbyDevice) =
        address == device.address && pin == device.pin && secret == device.secret

    private fun request(action: String): Request.Builder {
        if (!usable())
            throw NearbyProblem("Le réseau local a changé. Reconnecte le PC pour reprendre.")
        require(action.length in 1..180 && action.all { it in 'a'..'z' || it in '0'..'9' || it == '/' })
        return Request.Builder()
            .url("https://$address/v1/$action")
            .header("Accept-Encoding", "identity")
            .apply { secret?.let { header("Authorization", "Bearer $it") } }
    }

    private fun execute(
        req: Request.Builder, long: Boolean = false, unchanged: Boolean = false,
    ): Response {
        val transport =
            if (long) client.newBuilder().readTimeout(5, TimeUnit.MINUTES).build()
            else client
        val response = transport.newCall(req.build()).execute()
        if (!response.isSuccessful && !(unchanged && response.code == 304)) {
            response.close()
            throw NearbyHttp(response.code)
        }
        return response
    }

    private fun Response.content(limit: Int): ByteArray {
        val result = body ?: throw IOException()
        if (result.contentLength() > limit) throw IOException()
        val source = result.source()
        if (source.request(limit.toLong() + 1)) throw IOException()
        return source.readByteArray()
    }

    private fun Response.json() = JSONObject(String(content(NEARBY_JSON_LIMIT), Charsets.UTF_8))

    fun get(action: String): JSONObject {
        if (action == "catalog") return fetchCatalog(null).use { it.json() }
        return execute(request(action)).use { it.json() }
    }

    private fun fetchCatalog(previous: String?): Response {
        require(previous == null || nearbyDigest.matches(previous))
        fun fetch(): Response {
            val req = request("catalog").header("X-Kava-Web-Streaming", "1")
            if (previous != null) req.header("If-None-Match", "\"$previous\"")
            return execute(req, unchanged = previous != null)
        }
        // A grant may change between reading a catalog and sending its
        // response. Refresh a stale read once, never retry a mutation.
        return try { fetch() } catch (problem: NearbyHttp) {
            if (problem.code != 409) throw problem
            fetch()
        }
    }

    fun freshCatalog() = requireNotNull(catalog(null).second)

    fun catalog(previous: String?, profile: NearbyProfile? = null): Pair<String?, NearbyCatalog?> =
        fetchCatalog(previous).use { reply ->
            val digest = reply.header("ETag")?.removeSurrounding("\"")?.takeIf(nearbyDigest::matches)
            if (reply.code == 304) {
                if (digest == null || digest != previous) throw IOException()
                digest to null
            } else {
                val body = reply.body ?: throw IOException()
                if (body.contentLength() > NEARBY_JSON_LIMIT) throw IOException()
                val input = body.byteStream()
                digest to (profile?.receiveCatalog(input) ?: readNearbyCatalog(input))
            }
        }

    fun post(action: String, value: Any = JSONObject()): JSONObject {
        val body = value.toString().toRequestBody(jsonType)
        val long = action == "check" || action == "sync" ||
            action.startsWith("finish/") || action.startsWith("complete/")
        return execute(request(action).post(body), long).use { it.json() }
    }

    // A publication owns a dedicated transport. Register before checking the
    // grant, so stopping also cancels a PUT that has not yet reached execute().
    fun phone(
        action: String, data: JSONObject, allowed: () -> Boolean,
        read: NearbyPhoneRead? = null, bytes: ByteArray? = null,
    ): JSONObject {
        require(secret != null)
        val session = data.getString("session")
        require(nearbyId.matches(session))
        val req = if (read == null) {
            require(action in setOf("publish", "wait", "fail", "stop"))
            request("phone/$action").post(data.toString().toRequestBody(jsonType))
        } else {
            require(action == "reply" && bytes != null && read.accepts(bytes))
            request("phone/$session/${read.request}")
                .header("If-Range", "\"${read.file.version}\"")
                .apply {
                    if (!read.artwork) header("Content-Range", "bytes ${read.start}-${read.end}/${read.file.size}")
                }
                .put(bytes.toRequestBody(if (read.artwork) "image/jpeg".toMediaType() else binaryType))
        }
        val call = client.newCall(req.build())
        call.timeout().timeout(if (action == "stop") 4 else 15, TimeUnit.SECONDS)
        check(phoneCall.compareAndSet(null, call))
        try {
            if (!allowed()) throw NearbyHttp(410)
            return call.execute().use {
                if (!it.isSuccessful) throw NearbyHttp(it.code)
                JSONObject(String(it.content(4096), Charsets.UTF_8))
            }
        } finally { phoneCall.compareAndSet(call, null) }
    }

    fun castCommand(action: String, payload: JSONObject): JSONObject {
        require(secret != null && action in setOf("cast", "cast/renew", "cast/stop"))
        val request = request(action).post(payload.toString().toRequestBody(jsonType)).build()
        val call = client.newCall(request)
        call.timeout().timeout(4, TimeUnit.SECONDS)
        return call.execute().use {
            if (!it.isSuccessful) throw NearbyHttp(it.code)
            JSONObject(String(it.content(1024), Charsets.UTF_8))
        }
    }

    fun requestPair(invite: NearbyInvitation, name: String, remember: Boolean): NearbyPending {
        require(secret == null && invite.address == address && invite.pin == pin)
        if (invite.expires <= System.currentTimeMillis()) throw NearbyProblem("Ce QR a expiré.")
        val secret = nearbyRandom(32)
        val proof = nearbyHash(secret)
        val data = JSONObject().put("token", invite.token)
            .put("proof", proof).put("name", name.nearbyPublicText(48).ifEmpty { "Android" })
            .put("remember", remember)
        val req = request("pair").post(data.toString().toRequestBody(jsonType))
        return nearbyPairRequest(address, route.outsideSubnet) { execute(req) }.use { response ->
            // OkHttp may omit the cleaned peer chain for a self-signed leaf.
            // The TLS trust manager saw the original chain before sending data.
            val fullPin = trust.verified ?: throw IOException()
            val reply = response.json()
            val id = reply.getString("id")
            val comparison = nearbyHash("KAVA1|$id|$proof").take(8).uppercase()
            if (comparison != reply.getString("comparison")) throw IOException()
            NearbyPending(
                NearbyDevice(id, reply.getString("name").take(48), address, fullPin, secret, remember),
                invite.expires, comparison,
            )
        }
    }

    fun checkedSizes(items: List<NearbyItem>): Map<String, String> {
        val checks = JSONArray()
        for (item in items) checks.put(JSONObject().put("id", item.id).put("version", item.version))
        val reply = post("check", checks).getJSONArray("files")
        require(reply.length() == items.size)
        return items.mapIndexed { index, item ->
            val pair = reply.getJSONObject(index)
            val digest = pair.getString("digest")
            require(pair.getString("id") == item.id && pair.getString("version") == item.version &&
                pair.getLong("size") == item.size && nearbyDigest.matches(digest))
            item.id to digest
        }.toMap()
    }

    fun range(item: NearbyItem, start: Long, end: Long, streaming: Boolean): ByteArray {
        require(start in 0..end && end < item.size && end - start < NEARBY_CHUNK)
        if (streaming && !item.stream) throw NearbyHttp(403)
        val req = request("file/${item.id}")
            .header("Range", "bytes=$start-$end")
            .header("If-Range", "\"${item.version}\"")
            .header("X-Kava-Mode", if (streaming) "stream" else "copy")
        val response = try { execute(req) } catch (error: NearbyHttp) {
            // A grant revision (e.g. a different selection was withdrawn)
            // invalidates the PC's cached projection. Retry once, and only
            // when the exact edition and requested access still exist.
            if (error.code != 409) throw error
            val current = freshCatalog().items[item.id]
            if (current == null || !current.file || streaming && !current.stream)
                throw NearbyHttp(410)
            if (current.version != item.version || current.size != item.size) throw NearbyHttp(412)
            execute(req)
        }
        return response.use { reply ->
            if (!nearbyRangeValid(
                    reply.code, reply.header("ETag"), reply.header("Content-Range"),
                    reply.body?.contentLength() ?: -1L, item.version, start, end, item.size
                )
            ) throw NearbyHttp(412)
            val data = reply.content(NEARBY_CHUNK)
            if (data.size.toLong() != end - start + 1) throw IOException()
            data
        }
    }

    fun put(batch: String, id: String, digest: String, start: Long, total: Long, bytes: ByteArray) {
        val end = start + bytes.size - 1
        val req = request("upload/$batch/$id")
            .header("If-Match", "\"$digest\"")
            .header("Content-Range", "bytes $start-$end/$total")
            .put(bytes.toRequestBody(binaryType))
        val written = execute(req).use { it.json().getLong("bytes") }
        if (written != end + 1) throw NearbyHttp(412)
    }

    fun art(id: String) = execute(request("art/$id")).use { it.content(NEARBY_CHUNK) }

    fun close() {
        // The caller revokes the grant synchronously. Conscrypt may send a
        // TLS close alert even for an idle socket. Never do that on the UI
        // thread, and never cancel calls started by a later publication.
        val active = phoneCall.getAndSet(null)
        if (Looper.getMainLooper().isCurrentThread) {
            val pending = client.dispatcher.queuedCalls() + client.dispatcher.runningCalls()
            app.scope.launch(Dispatchers.IO) {
                active?.cancel()
                pending.forEach { it.cancel() }
                client.connectionPool.evictAll()
            }
        } else {
            active?.cancel()
            client.dispatcher.cancelAll()
            client.connectionPool.evictAll()
        }
    }
}

// Resolve only Kava service announcements. Every candidate must still prove
// possession of the previously pinned TLS key before any header is transmitted.
@Suppress("DEPRECATION")
internal suspend fun discoverNearby(app: Kava): List<NearbyAddress> {
    val manager = app.getSystemService(NsdManager::class.java)
    val found = Channel<NsdServiceInfo>(16)
    val listener = object : NsdManager.DiscoveryListener {
        override fun onDiscoveryStarted(type: String) = Unit
        override fun onDiscoveryStopped(type: String) = Unit
        override fun onServiceLost(info: NsdServiceInfo) = Unit
        override fun onStartDiscoveryFailed(type: String, code: Int) { found.close() }
        override fun onStopDiscoveryFailed(type: String, code: Int) = Unit
        override fun onServiceFound(info: NsdServiceInfo) {
            if (info.serviceName.startsWith("Kava-")) found.trySend(info)
        }
    }
    val results = mutableSetOf<NearbyAddress>()
    try {
        manager.discoverServices("_kava._tcp.", NsdManager.PROTOCOL_DNS_SD, listener)
        withTimeoutOrNull(3_500) {
            while (results.size < 4) {
                val info = found.receiveCatching().getOrNull() ?: break
                val resolved = Channel<List<NearbyAddress>>(1)
                manager.resolveService(info, object : NsdManager.ResolveListener {
                    override fun onResolveFailed(info: NsdServiceInfo, code: Int) { resolved.close() }
                    override fun onServiceResolved(info: NsdServiceInfo) {
                        val hosts = if (Build.VERSION.SDK_INT >= 34) info.hostAddresses else listOfNotNull(info.host)
                        resolved.trySend(hosts.filterIsInstance<Inet4Address>().mapNotNull { host ->
                            val ip = host.hostAddress ?: return@mapNotNull null
                            runCatching { NearbyAddress(ip, info.port) }.getOrNull()
                        })
                        resolved.close()
                    }
                })
                withTimeoutOrNull(750) { resolved.receiveCatching().getOrNull() }?.let(results::addAll)
            }
        }
    } catch (_: SecurityException) {
        // Manual private address entry remains available.
    } catch (_: IllegalArgumentException) {
        // Service discovery is not available on every Android build.
    } finally {
        runCatching { manager.stopServiceDiscovery(listener) }
        found.close()
    }
    return results.toList()
}
