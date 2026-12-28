@file:androidx.annotation.OptIn(androidx.media3.common.util.UnstableApi::class)

package com.kava.mobile

import android.net.ConnectivityManager
import android.net.LinkProperties
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.os.Handler
import android.os.Looper
import androidx.mediarouter.media.MediaRouter
import com.google.android.gms.cast.CastDevice
import com.google.android.gms.cast.CastStatusCodes
import com.google.android.gms.cast.framework.CastContext
import com.google.android.gms.cast.framework.CastReasonCodes
import com.google.android.gms.cast.framework.CastSession
import com.google.android.gms.cast.framework.SessionManagerListener
import com.google.android.gms.common.ConnectionResult
import com.google.android.gms.common.GoogleApiAvailability
import java.net.InetAddress
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.asExecutor
import kotlinx.coroutines.channels.BufferOverflow
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

internal data class CastTarget(val route: String, val name: String, val model: String)

internal data class CastText(val id: Long, val name: String, val enabled: Boolean)

internal data class CastStatus(
    val devices: List<CastTarget> = emptyList(),
    val name: String = "",
    val scanning: Boolean = false,
    val connecting: Boolean = false,
    val phase: CastPhase? = null,
    val problem: String = "",
    val subtitles: List<CastText> = emptyList(),
    val shared: Boolean = false,
    val fromPc: Boolean = false,
    val direct: Boolean = false,
    val offerRelay: Boolean = false,
    val volume: Int? = null,
    val muted: Boolean = false,
)

private data class Destination(
    val mediaId: String,
    val device: String?,
    val route: String,
    val video: Boolean,
    val queue: Boolean,
    val captions: CastCaptions?,
    val direct: CastDirectSelection?,
)

private const val NO_WIFI = "Connecte le téléphone et la TV au même réseau Wi-Fi."
private const val NO_CAST = "Google Cast est indisponible. Vérifie les services Google Play."
private const val LOST =
    "Connexion à la TV interrompue. La lecture reste en pause sur le téléphone."
private const val PRIVATE_TV =
    "Sélectionne une seule TV sur le même Wi-Fi privé que le téléphone et le PC."

internal fun CastDevice.singleVideoReceiver() =
    isOnLocalNetwork &&
        hasCapability(CastDevice.CAPABILITY_VIDEO_OUT) &&
        !hasCapability(CastDevice.CAPABILITY_MULTIZONE_GROUP)

/** Discovery runs while the user chooses an output. Never join or feed a receiver implicitly. */
internal class CastOutput(private val app: Kava) : SessionManagerListener<CastSession> {
    val active = MutableStateFlow(false)
    private val ui = MutableStateFlow(CastStatus())
    val status = ui.asStateFlow()
    private val events =
        MutableSharedFlow<String>(
            extraBufferCapacity = 1,
            onBufferOverflow = BufferOverflow.DROP_OLDEST,
        )
    val notices = events.asSharedFlow()
    private var player: CastPlayer? = null
    private var cast: CastContext? = null
    private var visible = false
    private var monitoring = false
    private var timeout: Job? = null
    private var pending: Destination? = null
    private var joining: CastSession? = null
    private var connected: CastSession? = null
    private var link: CastNetwork? = null
    private val router by lazy { MediaRouter.getInstance(app) }
    private val connectivity by lazy {
        requireNotNull(app.getSystemService(ConnectivityManager::class.java))
    }
    private val wifi = mutableMapOf<Network, LinkProperties>()
    private val networks =
        object : ConnectivityManager.NetworkCallback() {
            override fun onLinkPropertiesChanged(network: Network, properties: LinkProperties) {
                if (!monitoring) return
                wifi[network] = properties
                val current = link ?: return
                if (
                    current.wifi == network &&
                        properties.linkAddresses.none {
                            it.address == current.local &&
                                (!status.value.direct || it.prefixLength == current.prefix)
                        }
                )
                    player?.remote?.connectionLost(LOST)
            }

            override fun onLost(network: Network) {
                wifi.remove(network)
                if (link?.wifi == network) player?.remote?.connectionLost(LOST)
            }
        }
    private val routes =
        object : MediaRouter.Callback() {
            override fun onRouteAdded(router: MediaRouter, route: MediaRouter.RouteInfo) = refresh()

            override fun onRouteChanged(router: MediaRouter, route: MediaRouter.RouteInfo) =
                refresh()

            override fun onRouteRemoved(router: MediaRouter, route: MediaRouter.RouteInfo) =
                refresh()
        }

    // Keep inline errors only while the sheet is visible. Outside the sheet a notice is a
    // one-off event, never part of the state restored by a new player or activity.
    private fun display(next: CastStatus) {
        val offer = next.offerRelay && !ui.value.offerRelay
        ui.value = if (visible || next.problem.isEmpty()) next else next.copy(problem = "")
        if (visible) return
        if (offer) events.tryEmit("Direct indisponible. Ouvre Google Cast pour choisir le relais.")
        else if (next.problem.isNotBlank()) events.tryEmit(next.problem)
    }

    fun publish(session: CastSession, next: CastStatus) {
        if (connected === session) display(next)
    }

    fun attach(owner: CastPlayer) {
        player = owner
    }

    fun detach(owner: CastPlayer) {
        if (player !== owner) return
        owner.remote?.interrupted("")
        if (pending != null) cancel("")
        player = null
        hide()
    }

    fun show() {
        visible = true
        if (connected != null || pending != null || status.value.scanning) return
        val scan = CastStatus(scanning = true)
        ui.value = scan
        runCatching {
                if (
                    GoogleApiAvailability.getInstance().isGooglePlayServicesAvailable(app) !=
                        ConnectionResult.SUCCESS
                ) {
                    ui.value = CastStatus(problem = NO_CAST)
                    return
                }
                CastContext.getSharedInstance(app, Dispatchers.IO.asExecutor())
                    .addOnSuccessListener { context ->
                        if (ui.value === scan) {
                            runCatching { discover(context) }.onFailure { cancel(NO_CAST) }
                        }
                    }
                    .addOnFailureListener { if (ui.value === scan) cancel(NO_CAST) }
            }
            .onFailure { cancel(NO_CAST) }
    }

    private fun discover(context: CastContext) {
        val selector = context.mergedSelector ?: throw KavaError(NO_CAST)
        if (!monitoring) {
            val request =
                NetworkRequest.Builder()
                    .addTransportType(NetworkCapabilities.TRANSPORT_WIFI)
                    .addCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN)
                    .build()
            connectivity.registerNetworkCallback(request, networks, Handler(Looper.getMainLooper()))
            monitoring = true
            cast = context
            context.sessionManager.addSessionManagerListener(this, CastSession::class.java)
        }
        router.addCallback(selector, routes, MediaRouter.CALLBACK_FLAG_PERFORM_ACTIVE_SCAN)
        refresh()
    }

    private fun available(): List<MediaRouter.RouteInfo> {
        val selector = cast?.mergedSelector ?: return emptyList()
        return router.routes.filter {
            it.isEnabled && !it.isDefault && !it.isBluetooth && it.matchesSelector(selector)
        }
    }

    private fun refresh() {
        if (!visible || connected != null || pending != null) return
        val targets =
            available()
                .map { route ->
                    val device = CastDevice.getFromBundle(route.extras)
                    CastTarget(route.id, route.name.take(80), device?.modelName.orEmpty().take(80))
                }
                .sortedBy { it.name.lowercase() }
        ui.value = status.value.copy(devices = targets)
    }

    fun hide() {
        visible = false
        if (ui.value.problem.isNotEmpty()) ui.value = ui.value.copy(problem = "")
        stopDiscovery()
    }

    private fun stopDiscovery() {
        if (monitoring) runCatching { router.removeCallback(routes) }
        if (status.value.scanning)
            ui.value = status.value.copy(scanning = false, devices = emptyList())
        if (connected != null || pending != null || !monitoring) return
        monitoring = false
        runCatching { connectivity.unregisterNetworkCallback(networks) }
        runCatching {
            cast?.sessionManager?.removeSessionManagerListener(this, CastSession::class.java)
        }
        wifi.clear()
        cast = null
    }

    fun select(
        target: CastTarget,
        item: Media,
        queue: Boolean,
        captions: CastCaptions?,
        direct: Boolean,
    ) {
        if (pending != null || connected != null) return
        val route =
            available().firstOrNull { it.id == target.route }
                ?: return cancel("Cet appareil n’est plus visible.")
        if (wifi.isEmpty()) return cancel(NO_WIFI)
        val device = CastDevice.getFromBundle(route.extras)
        val approved =
            if (direct) {
                if (device == null || !device.singleVideoReceiver()) return cancel(PRIVATE_TV)
                CastDirectSelection.choose(item, device.deviceId, device.inetAddress)
                    ?: return cancel(PRIVATE_TV)
            } else null
        val request =
            Destination(
                item.id,
                device?.deviceId,
                route.id,
                item.kind == Kind.VIDEO,
                queue && !direct,
                captions,
                approved,
            )
        pending = request
        ui.value = CastStatus(name = target.name, connecting = true)
        stopDiscovery()
        timeout =
            app.scope.launch {
                delay(25_000)
                if (pending === request)
                    cancel("La TV ne répond pas. Vérifie le réseau, puis réessaie.")
            }
        runCatching {
                val current = cast?.sessionManager?.currentCastSession
                if (current != null && current.isConnected && router.selectedRoute.id == route.id)
                    start(current)
                else route.select()
            }
            .onFailure { cancel("Impossible de joindre cette TV.") }
    }

    fun cancel(problem: String = "") {
        if (connected != null) return
        val request = pending
        pending = null
        joining = null
        timeout?.cancel()
        display(CastStatus(problem = problem))
        if (request != null && router.selectedRoute.id == request.route)
            runCatching { cast?.sessionManager?.endCurrentSession(false) }
        stopDiscovery()
    }

    private fun wifiRoute(remote: InetAddress): CastNetwork? {
        if (remote.isLoopbackAddress || remote.isAnyLocalAddress || remote.isMulticastAddress)
            return null
        for ((network, properties) in wifi) {
            val local =
                properties.linkAddresses.firstOrNull {
                    sameCastNetwork(it.address, remote, it.prefixLength)
                } ?: continue
            return CastNetwork(network, local.address, remote, local.prefixLength)
        }
        return null
    }

    private fun start(session: CastSession) {
        val request = pending ?: return
        if ((joining ?: cast?.sessionManager?.currentCastSession) !== session) return
        val owner = player
        if (owner == null || owner.currentMediaItem?.mediaId != request.mediaId)
            return cancel("Le titre a changé. Choisis à nouveau la TV.")
        val device = session.castDevice ?: return cancel(NO_CAST)
        if (
            request.device?.let { it != device.deviceId }
                ?: (request.route != router.selectedRoute.id)
        )
            return cancel("L’appareil sélectionné a changé.")
        if (request.video && !device.hasCapability(CastDevice.CAPABILITY_VIDEO_OUT))
            return cancel("Choisis une TV compatible avec la vidéo.")
        val network = device.inetAddress?.let(::wifiRoute) ?: return cancel(NO_WIFI)
        if (request.direct != null) {
            val media = owner.currentMediaItem
            if (
                media == null ||
                    !request.direct.matches(
                        media.mediaId,
                        media.localConfiguration?.uri?.toString(),
                    )
            )
                return cancel("La vidéo a changé. Sélectionne-la de nouveau.")
            if (
                !device.singleVideoReceiver() ||
                    !request.direct.receiver(device.deviceId, device.inetAddress) ||
                    !network.local.isSiteLocalAddress ||
                    router.selectedRoute.id != request.route
            )
                return cancel(PRIVATE_TV)
        }
        if (session.remoteMediaClient == null) return cancel(NO_CAST)
        timeout?.cancel()
        pending = null
        joining = null
        connected = session
        link = network
        active.value = true
        ui.value =
            CastStatus(
                name = device.friendlyName.take(80),
                phase = CastPhase.LOADING,
                direct = request.direct != null,
            )
        runCatching {
                owner.startRemote(session, network, request.queue, request.captions, request.direct)
            }
            .onFailure {
                owner.remote?.interrupted(NO_CAST)
                if (connected === session) disconnected(session, false, NO_CAST)
            }
    }

    fun disconnected(session: CastSession, endReceiver: Boolean, problem: String) {
        if (connected !== session) return
        connected = null
        link = null
        active.value = false
        display(CastStatus(problem = problem))
        runCatching {
            val manager = cast?.sessionManager
            if (manager?.currentCastSession === session) manager.endCurrentSession(endReceiver)
        }
        stopDiscovery()
    }

    fun returnToPhone() {
        player?.remote?.returnToPhone()
    }

    fun useRelay() {
        player?.remote?.useRelay()
    }

    fun stop() {
        player?.remote?.interrupted("")
    }

    fun text(id: Long?) {
        player?.remote?.text(id)
    }

    private fun stopped(code: Int): Boolean {
        if (code == CastStatusCodes.SUCCESS || code == CastStatusCodes.CANCELED) return true
        // CAF can report a private status. It is not itself a CastReasonCodes value.
        val reason = runCatching { cast?.getCastReasonCodeForCastStatusCode(code) }.getOrNull()
        return reason == CastReasonCodes.CASTING_STOPPED || reason == CastReasonCodes.CAST_CANCELLED
    }

    override fun onSessionStarting(session: CastSession) {
        if (pending != null) joining = session
    }

    override fun onSessionStarted(session: CastSession, id: String) = start(session)

    override fun onSessionStartFailed(session: CastSession, code: Int) {
        if (joining === session)
            cancel(
                if (stopped(code)) ""
                else "La TV a refusé la connexion. Vérifie Google Cast et le Wi-Fi."
            )
    }

    override fun onSessionEnding(session: CastSession) {
        if (connected === session) player?.remote?.ending()
    }

    override fun onSessionEnded(session: CastSession, code: Int) {
        if (connected === session)
            player?.remote?.interrupted(if (stopped(code)) "" else LOST, endReceiver = false)
    }

    override fun onSessionResuming(session: CastSession, id: String) = onSessionStarting(session)

    override fun onSessionResumed(session: CastSession, suspended: Boolean) = start(session)

    override fun onSessionResumeFailed(session: CastSession, code: Int) {
        if (joining === session)
            cancel(if (stopped(code)) "" else "La reconnexion à la TV a échoué. Vérifie le Wi-Fi.")
    }

    override fun onSessionSuspended(session: CastSession, reason: Int) {
        if (connected !== session) return
        if (stopped(reason)) player?.remote?.interrupted("", endReceiver = false)
        else player?.remote?.connectionLost(LOST)
    }
}
