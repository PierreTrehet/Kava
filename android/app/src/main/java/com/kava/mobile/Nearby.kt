@file:androidx.annotation.OptIn(androidx.media3.common.util.UnstableApi::class)

package com.kava.mobile

import android.net.Uri
import androidx.media3.common.MediaItem
import androidx.media3.common.Player
import java.io.IOException
import java.net.InetAddress
import java.util.concurrent.atomic.AtomicBoolean
import javax.net.ssl.SSLException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext
import org.json.JSONObject

internal enum class NearbyPage(val label: String) {
    DEVICE("Liaison"), PC("Mon PC"), RECEIVE("Réception"), SEND("Envoi"), SYNC("Suivi"), LOG("Journal")
}

internal data class NearbyUi(
    val visible: Boolean = false,
    val page: NearbyPage = NearbyPage.DEVICE,
    val devices: List<NearbyDevice> = emptyList(),
    val device: NearbyDevice? = null,
    val connected: Boolean = false,
    val checkedAt: Long = 0,
    val accessible: Boolean = true,
    val busy: String = "",
    val info: String = "",
    val error: String = "",
    val pending: NearbyPending? = null,
    val catalog: NearbyCatalog = NearbyCatalog(),
    val local: NearbyLocal = NearbyLocal(),
    val matches: Map<String, Media> = emptyMap(),
    val review: NearbyReview? = null,
    val transfer: NearbyStep? = null,
    val selected: List<Media> = emptyList(),
    val playlist: Playlist? = null,
    val queueRequest: Boolean = false,
    val queuePosition: Long? = null,
    val issues: List<NearbyDifference> = emptyList(),
    val unresolved: Int = 0,
    val ambiguousIds: Set<String> = emptySet(),
    val copiesDeferred: Boolean = false,
    val notice: String = "",
) {
    val working get() = busy.isNotEmpty() || transfer != null
}

private fun nearbyMessage(error: Throwable) = when (error) {
    is NearbyProblem, is NearbyHttp -> error.message.orEmpty()
    is SSLException -> "L’identité du PC ne correspond pas. Vérifie le QR affiché par Kava."
    is SecurityException -> "Accès refusé. Vérifie le Wi-Fi et les autorisations de Kava."
    is IllegalArgumentException -> "Données non valides. Utilise le QR ou les codes affichés sur le PC."
    is IOException -> "PC inaccessible. Vérifie le même réseau Wi-Fi, le partage actif et le pare-feu Windows."
    else -> "Échange interrompu. Relance la comparaison pour reprendre."
}

internal class Nearby(private val app: Kava) {
    val ui = MutableStateFlow(NearbyUi())
    val media = MutableStateFlow<List<Media>>(emptyList())
    private val vault by lazy { NearbyVault(app) }
    private val operations = Mutex()
    private val posters = Semaphore(2)
    private val checking = AtomicBoolean(false)
    @Volatile private var api: NearbyTransport? = null
    private var catalogTag: String? = null
    @Volatile private var profile: NearbyProfile? = null
    @Volatile private var activeId: String? = null
    private var pairing: Job? = null

    init {
        app.scope.launch(Dispatchers.IO) {
            operations.lock()
            try {
                val saved = vault.load()
                vault.clean(saved.mapTo(hashSetOf()) { it.id })
                ui.update { it.copy(devices = saved) }
                saved.firstOrNull()?.let { activate(it) }
            } catch (_: Exception) {
                ui.update { it.copy(
                    accessible = false, error = "Les identités locales sont inaccessibles. Réinitialise la liaison sur ce téléphone."
                ) }
            } finally { operations.unlock() }
        }
    }

    fun open(items: List<Media> = emptyList(), playlist: Playlist? = null) {
        val send = items.isNotEmpty() || playlist != null
        ui.update { screen ->
            screen.copy(
                visible = true, notice = "", selected = items, playlist = playlist,
                queueRequest = false, queuePosition = null,
                page = when {
                    screen.device == null -> NearbyPage.DEVICE
                    send -> NearbyPage.SEND
                    screen.catalog.batches.isNotEmpty() -> NearbyPage.RECEIVE
                    else -> NearbyPage.PC
                }
            )
        }
    }

    fun openQueue() {
        open()
        ui.update { it.copy(queueRequest = true) }
    }

    fun queue(model: KavaModel) {
        val player = model.player
        val rows = (model.media.value + media.value).associateBy { it.id }
        val ids = nearbyQueueIds(player)
        val items = ids.mapNotNull(rows::get)
        val valid = items.isNotEmpty() && items.size == ids.size
        ui.update { it.copy(
            selected = if (valid) items else emptyList(), queueRequest = false,
            queuePosition = if (valid) player?.currentPosition?.coerceAtLeast(0) else null,
            page = if (it.device != null) NearbyPage.SEND else NearbyPage.DEVICE,
            error = if (valid) "" else "Certains titres de la file ne sont plus disponibles."
        ) }
    }

    fun select(page: NearbyPage) = ui.update { it.copy(page = page, info = "", error = "") }
    fun close() = ui.update { it.copy(visible = false, review = null) }
    fun clearNotice() = ui.update { it.copy(notice = "") }
    fun active(id: String?) { activeId = id }
    fun clearMessage() = ui.update { it.copy(info = "", error = "") }
    fun dismissReview() = ui.update { it.copy(review = null) }

    private fun action(
        label: String,
        silent: Boolean = false,
        associating: Boolean = false,
        block: suspend () -> Unit,
    ): Job = app.scope.launch(Dispatchers.IO) {
        if (!operations.tryLock()) {
            if (silent || ui.value.working) return@launch
            // A background reconnect must not swallow an explicit tap.
            // Do not replay it against another device if the pairing changed.
            val expected = ui.value.device?.id
            operations.lock()
            if (expected != null && expected != ui.value.device?.id) {
                operations.unlock()
                return@launch
            }
        }
        val previous = ui.value.device
        try {
            if (ui.value.transfer != null) return@launch
            if (!silent) ui.update { it.copy(busy = label, error = "", info = "") }
            block()
        } catch (cancel: CancellationException) {
            throw cancel
        } catch (failure: Exception) {
            // Until activation, a new invitation cannot disconnect or revoke the current PC.
            val affectsCurrent = !associating || ui.value.device !== previous
            if (affectsCurrent && failure is NearbyHttp && failure.code == 401 && ui.value.pending == null) {
                runCatching { removeLocal() }
            }
            val networkError = affectsCurrent && failure is IOException && failure !is NearbyHttp &&
                (failure !is NearbyProblem || api?.usable() != true)
            ui.update { screen ->
                screen.copy(
                    connected = screen.connected && !networkError,
                    error = if (silent && failure !is NearbyHttp) screen.error else nearbyMessage(failure),
                )
            }
        } finally {
            ui.update { it.copy(busy = "", local = profile?.local?.value ?: it.local) }
            operations.unlock()
        }
    }

    private suspend fun activate(device: NearbyDevice) {
        api?.close()
        api = null
        catalogTag = null
        val selected = vault.profile(device)
        if (ui.value.device?.id != device.id) media.value = emptyList()
        profile = selected
        val snapshot = selected.readCatalog()
        ui.update {
            it.copy(
                devices = listOf(device) + it.devices.filterNot { old -> old.id == device.id },
                device = device, local = selected.local.value, catalog = snapshot,
                matches = emptyMap(), connected = false, checkedAt = 0, issues = emptyList(),
                review = null, pending = null, unresolved = 0, ambiguousIds = emptySet(), copiesDeferred = false,
            )
        }
        if (snapshot.items.isNotEmpty()) updateMatches()
    }

    fun choose(device: NearbyDevice) = action("Ouverture du catalogue") {
        activate(device)
        vault.save(ui.value.devices)
    }

    fun request(text: String, name: String, remember: Boolean) =
        action("Vérification du PC", associating = true) {
            pair(NearbyInvitation.parse(text), name, remember)
        }

    fun manual(address: String, pin: String, digits: String, name: String, remember: Boolean) =
        action("Vérification du PC", associating = true) {
            pair(NearbyInvitation.manual(address, pin, digits), name, remember)
        }

    private fun pair(invite: NearbyInvitation, name: String, remember: Boolean) {
        val call = NearbyTransport(app, invite.address, invite.pin)
        val pending = try { call.requestPair(invite, name, remember) } finally { call.close() }
        ui.update { it.copy(pending = pending, page = NearbyPage.DEVICE) }
    }

    fun cancelPair() {
        pairing?.cancel()
        ui.update { it.copy(pending = null) }
    }

    fun confirm() {
        pairing = action("En attente de l’accord sur Windows", associating = true) {
            val pending = ui.value.pending ?: return@action
            val device = pending.phone
            val client = NearbyTransport(app, device)
            var done = false
            try {
                while (System.currentTimeMillis() < pending.expires && ui.value.pending === pending) {
                    try {
                        val reply = client.post("confirm")
                        if (reply.getString("id") != device.id) throw NearbyHttp(401)
                        val devices = listOf(device) + ui.value.devices.filterNot { it.pin == device.pin }
                        vault.save(devices)
                        ui.update { it.copy(devices = devices) }
                        activate(device)
                        vault.clean(devices.mapTo(hashSetOf()) { it.id })
                        api = client
                        done = true
                        val here = currentProfile()
                        here.update { it.copy(prefs = it.prefs.copy(reconnect = device.remember))
                            .logged("Association confirmée") }
                        refresh(client)
                        ui.update { it.copy(
                            page = if (it.selected.isNotEmpty()) NearbyPage.SEND else NearbyPage.PC,
                            info = "PC associé. Sur Windows, choisis les titres à partager.",
                        ) }
                        return@action
                    } catch (error: NearbyHttp) {
                        if (error.code != 425) throw error
                        delay(1_000)
                    }
                }
                throw NearbyProblem("Invitation expirée. Affiche un nouveau QR sur le PC.")
            } finally {
                if (!done) client.close()
                ui.update { it.copy(pending = null) }
            }
        }
    }

    private fun currentProfile() = profile ?: throw NearbyProblem("Associe d’abord un PC.")
    private fun device() = ui.value.device ?: throw NearbyProblem("Associe d’abord un PC.")

    private suspend fun connect(address: String? = null): NearbyTransport {
        val device = device()
        val requested = address?.let(NearbyAddress::parse)
        return nearbyReconnect(device, requested, { discoverNearby(app) }) { moved ->
            val previous = api
            val client = previous?.takeIf {
                ui.value.connected && device.address == moved.address && it.usable()
            } ?: NearbyTransport(app, moved)
            try {
                val reply = client.get("hello")
                if (reply.getString("id") != device.id) throw NearbyHttp(401)
                val all = listOf(moved) + ui.value.devices.filterNot { it.id == device.id }
                if (moved.address != device.address) vault.save(all)
                ui.update { it.copy(device = moved, devices = all, connected = true) }
                if (previous !== client) previous?.close()
                api = client
                client
            } catch (failure: Exception) {
                if (previous !== client) client.close()
                throw failure
            }
        }
    }

    private suspend fun connected(): NearbyTransport =
        api?.takeIf { ui.value.connected && it.usable() } ?: connect()

    private suspend fun refresh(client: NearbyTransport, silent: Boolean = false) {
        val here = currentProfile()
        for ((id, count) in here.local.value.receipts) {
            try {
                client.post("receipt", JSONObject().put("id", id).put("status", "received").put("count", count.toInt()))
            } catch (failure: NearbyHttp) {
                if (failure.code != 409) throw failure
            }
            here.update { it.copy(receipts = it.receipts - id) }
        }
        val (tag, data) = client.catalog(catalogTag)
        val latest = if (data != null) {
            val parsed = NearbyCatalog.parse(data)
            here.storeCatalog(data)
            catalogTag = tag
            parsed
        } else ui.value.catalog
        val previous = ui.value.catalog.batches.mapTo(hashSetOf()) { it.id }
        val offers = latest.batches.count { it.id !in previous }
        ui.update { it.copy(
            catalog = latest, connected = true, checkedAt = System.currentTimeMillis(), local = here.local.value,
            notice = if (offers > 0 && !it.visible) "PC · ${nearbyCount(offers, "sélection")} à recevoir" else it.notice,
            info = if (silent) it.info else "Catalogue du PC actualisé.",
        ) }
        updateMatches()
    }

    private fun merger(client: NearbyTransport) =
        NearbySync(app, currentProfile(), client, ui.value.catalog) { activeId }

    private suspend fun updateMatches() {
        val here = profile ?: return
        val rows = app.catalog.allMedia()
        val matched = nearbyMatched(rows, here.local.value, ui.value.catalog)
        val blocked = NearbyBindings(ui.value.catalog, matched).blocked
        ui.update { it.copy(matches = matched, local = here.local.value, ambiguousIds = blocked) }
    }

    fun reconnect(address: String? = null) = action("Connexion au PC") {
        val client = connect(address)
        refresh(client)
        synchronize(client)
    }

    fun foreground() {
        val screen = ui.value
        if (screen.device == null || screen.working || screen.review != null || screen.pending != null) return
        if (!screen.local.prefs.reconnect && !(screen.visible && screen.connected)) return
        action("", silent = true) {
            val client = connect()
            refresh(client, silent = true)
            if (screen.local.prefs.reconnect && screen.local.receiving.isEmpty()) synchronize(client)
        }
    }

    private suspend fun removeLocal() {
        val removed = device()
        val keep = ui.value.devices.filterNot { it.id == removed.id }
        api?.close()
        api = null
        vault.save(keep)
        vault.clean(keep.mapTo(hashSetOf()) { it.id })
        media.value = emptyList()
        profile = null
        ui.update { NearbyUi(visible = it.visible, devices = keep) }
        keep.firstOrNull()?.let { activate(it) }
    }

    fun forget() = action("Suppression de la liaison") {
        val revoked = runCatching {
            val client = api ?: NearbyTransport(app, device())
            try { client.post("forget") } finally { client.close() }
        }.isSuccess
        removeLocal()
        ui.update { it.copy(info =
            if (revoked) "Liaison supprimée. Les copies sont conservées."
            else "Liaison oubliée sur le téléphone. Retire aussi cet appareil sur le PC hors ligne."
        ) }
    }

    fun reset() = action("Réinitialisation") {
        vault.forgetCredentials()
        vault.clean(emptySet())
        api?.close()
        api = null
        media.value = emptyList()
        profile = null
        ui.update { NearbyUi(visible = it.visible, info = "Identités supprimées sur ce téléphone.") }
    }
    private fun receiver(client: NearbyTransport, progress: (NearbyStep) -> Unit) =
        NearbyReceive(app, currentProfile(), client, ui.value.catalog, progress)

    fun review(selection: NearbySelection) = action("Comparaison des copies") {
        val client = connected()
        refresh(client)
        val plan = receiver(client) { step ->
            ui.update { it.copy(busy = "${step.title} · ${step.detail}") }
        }.review(selection)
        ui.update { it.copy(review = plan, info = "") }
    }

    private fun start(
        title: String, follow: Boolean = false,
        work: suspend (NearbyTransport, (NearbyStep) -> Unit) -> Unit,
    ) {
        val current = device()
        val paused = AtomicBoolean(false)
        var job: Job? = null
        val client = NearbyTransport(app, current)
        val task = NearbyWork(
            run = { notify ->
                job = currentCoroutineContext()[Job]
                if (paused.get()) throw CancellationException()
                work(client) { step ->
                    ui.update { it.copy(transfer = step) }
                    notify(step)
                }
            },
            stop = {
                paused.set(true)
                job?.cancel()
                client.close()
            },
            finished = { error ->
                client.close()
                val interrupted = paused.get() || error is CancellationException
                val message = when {
                    interrupted -> "Échange suspendu. Les données vérifiées sont conservées."
                    error == null && follow && ui.value.copiesDeferred ->
                        "Liens enregistrés. Les copies attendent de l’espace ou un budget plus élevé."
                    error == null -> "Échange terminé."
                    else -> nearbyMessage(error)
                }
                ui.update { screen ->
                    screen.copy(
                        transfer = null, review = null, local = profile?.local?.value ?: screen.local,
                        error = if (error == null || interrupted) "" else message,
                        info = if (error == null || interrupted) message else "",
                        notice = if (screen.visible) "" else message,
                        connected = screen.connected && (error == null || interrupted || error is NearbyHttp),
                    )
                }
                app.scope.launch(Dispatchers.IO) {
                    operations.lock()
                    try {
                        if (profile != null && ui.value.device?.id == current.id) {
                            updateMatches()
                            if (error == null) runCatching {
                                val active = connected()
                                refresh(active, silent = true)
                                if (follow) reconcile(active)
                            }
                        }
                    } finally { operations.unlock() }
                }
            }
        )
        ui.update { it.copy(transfer = NearbyStep(title), review = null, error = "", info = "") }
        try { NearbyTransferService.start(app, task) }
        catch (failure: Exception) {
            client.close()
            ui.update { it.copy(transfer = null) }
            throw failure
        }
    }

    private fun receive(plan: NearbyReview, pages: NearbyReview? = null) {
        currentProfile().update {
            if (!plan.selection.canReplace(it.receiving)) throw NearbyHttp(409)
            it.copy(receiving = plan.selection.encoded())
        }
        start("Réception du PC", follow = plan.selection.automatic) { client, progress ->
            val incoming = receiver(client, progress)
            incoming.receive(plan)
            if (pages != null) {
                currentCoroutineContext().ensureActive()
                incoming.receive(pages)
            }
        }
    }

    fun accept() = action("Préparation de la réception") {
        val plan = ui.value.review ?: return@action
        if (!plan.possible) throw NearbyProblem("Vérifie la sélection et l’espace disponible.")
        receive(plan)
    }

    fun decline(batch: NearbyBatch) = action("Refus de la sélection") {
        val client = connected()
        receiver(client) {}.receipt(batch.id, "declined", 0)
        val here = currentProfile()
        val paused = here.local.value.receiving
        if (paused.isNotEmpty() && NearbySelection.decode(paused).batch == batch.id) {
            here.removeParts()
            here.update { it.copy(receiving = "") }
        }
        refresh(client)
    }

    fun finishHandoff(batch: NearbyBatch) = action("Confirmation de la reprise") {
        if (batch.queuePosition == null || batch.status != "accepted") throw NearbyHttp(409)
        val client = connected()
        receiver(client) {}.receipt(batch.id, "received", batch.ids.size)
        refresh(client)
        ui.update { it.copy(info = "Reprise confirmée au PC.") }
    }

    fun send(ids: List<String>, playlist: String?, queue: Long?, mode: NearbyMode) =
        action("Préparation de l’envoi") {
            val plan = NearbySendPlan(ids, playlist, queue, mode)
            val here = currentProfile()
            if (here.local.value.sending.isNotEmpty())
                throw NearbyProblem("Reprends ou annule d’abord l’envoi suspendu.")
            here.update { it.copy(sending = plan.encode()) }
            val client = connected()
            refresh(client)
            start("Envoi au PC") { transfer, progress -> NearbySend(app, here, transfer, progress).run(plan) }
        }

    fun resumeReceive() {
        val stored = ui.value.local.receiving
        if (stored.isNotEmpty()) review(NearbySelection.decode(stored))
    }

    fun resumeSend() = action("Reprise de l’envoi") {
        val here = currentProfile()
        val plan = NearbySendPlan.parse(here.local.value.sending)
        val client = connected()
        refresh(client)
        start("Reprise de l’envoi") { transfer, progress -> NearbySend(app, here, transfer, progress).run(plan) }
    }

    fun pause() = NearbyTransferService.pause()

    fun cancelReceive() = action("Annulation de la réception") {
        val here = currentProfile()
        val previous = NearbySelection.decode(here.local.value.receiving)
        if (previous.batch.isNotEmpty()) {
            runCatching { receiver(connected()) {}.receipt(previous.batch, "declined", 0) }
        }
        here.removeParts()
        here.update { it.copy(receiving = "").logged("Réception annulée") }
        ui.update { it.copy(info = "Réception annulée. Les fichiers terminés restent dans Kava.") }
    }

    fun cancelSend() = action("Annulation de l’envoi") {
        val here = currentProfile()
        val plan = NearbySendPlan.parse(here.local.value.sending)
        val sent = runCatching { NearbySend(app, here, connected()) {}.cancel(plan) }.isSuccess
        here.update { it.copy(sending = "") }
        ui.update { it.copy(info = if (sent) "Envoi annulé."
            else "Envoi arrêté sur le téléphone. Annule aussi le lot sur le PC hors ligne."
        ) }
    }

    fun clearLog() = action("Effacement du journal") {
        currentProfile().update { it.copy(journal = emptyList()) }
    }

    fun preferences(prefs: NearbyPrefs) = action("Enregistrement") {
        currentProfile().update { it.copy(prefs = prefs) }
        ui.update { it.copy(issues = emptyList(), unresolved = 0, copiesDeferred = false) }
    }

    private suspend fun reconcile(client: NearbyTransport) {
        val here = currentProfile()
        val result = merger(client).run()
        ui.update { it.copy(
            issues = result.issues, unresolved = result.pendingLists, local = here.local.value,
            ambiguousIds = result.blocked,
            notice = if (result.issues.isNotEmpty() && !it.visible) "PC · Des choix de synchronisation t’attendent." else it.notice,
        ) }
        if (result.applied > 0) refresh(client, silent = true)
    }

    private suspend fun synchronize(client: NearbyTransport) {
        val here = currentProfile()
        val prefs = here.local.value.prefs
        if (!prefs.favorites && !prefs.positions && !prefs.metadata &&
            prefs.following.isEmpty() && !prefs.links) return
        reconcile(client)
        if (here.local.value.receiving.isNotEmpty() || here.local.value.sending.isNotEmpty()) return
        val follow = NearbyFollowPlan(ui.value)
        val incoming = receiver(client) {}
        val copies = follow.copies?.let { incoming.review(it) }?.takeIf(follow::canCopy)
        val deferred = follow.copies != null && copies == null
        ui.update { it.copy(copiesDeferred = deferred) }
        // A page-only grant must never add its file to the offline list.
        // If the copies do not fit, links still have their own authorization.
        val pages = follow.pages(copies != null)?.let { incoming.review(it) }?.takeIf { it.possible }
        if (ui.value.transfer != null) return
        when {
            copies != null -> receive(copies, pages)
            pages != null -> receive(pages)
            deferred -> ui.update { it.copy(info = "Mise hors connexion en attente. Vérifie la limite et l’espace libre.") }
        }
    }

    fun sync() = action("Comparaison des modifications") {
        val client = connected()
        refresh(client)
        synchronize(client)
        if (ui.value.transfer == null && ui.value.issues.isEmpty() && !ui.value.copiesDeferred)
            ui.update { it.copy(info = if (it.ambiguousIds.isEmpty()) "Comparaison terminée."
                else "Certaines fiches du PC partagent la même copie. Vérifie les correspondances dans Suivi."
            ) }
    }

    fun resolve(change: NearbyDifference, keepPc: Boolean) = action("Mise à jour du choix") {
        val client = connected()
        refresh(client)
        val current = ui.value.catalog.items[change.id]
        if (change.version.isNotEmpty() && change.version != current?.version) throw NearbyHttp(412)
        merger(client).resolve(change, keepPc)
        refresh(client, silent = true)
        val result = merger(client).run()
        ui.update { it.copy(
            issues = result.issues, unresolved = result.pendingLists, ambiguousIds = result.blocked,
        ) }
    }

    suspend fun art(item: NearbyItem): ByteArray? = withContext(Dispatchers.IO) {
        posters.withPermit {
            val screen = ui.value
            if (screen.connected && item.artwork && screen.catalog.items[item.id]?.version == item.version)
                runCatching { api?.art(item.id) }.getOrNull()
            else null
        }
    }
    fun play(model: KavaModel, ids: List<String>, position: Long? = null, batch: String? = null) =
        action("Préparation de la lecture") {
            val client = connected()
            refresh(client)
            val screen = ui.value
            val here = currentProfile()
            val tracks = ids.map { key ->
                val card = screen.catalog.items[key] ?: throw NearbyHttp(410)
                val local = screen.localPlayback(card)
                if (local != null && ids.size > 1) return@map local
                if (!card.stream || !card.file) return@map local ?: throw NearbyProblem(
                    "Un titre de la file n’est pas lisible depuis le PC. Copie-le d’abord."
                )
                val resume = screen.remoteBookmark(card)?.takeIf { it.updatedAt > 0 || it.millis > 0 }?.millis
                    ?: card.position.takeIf { here.local.value.prefs.positions } ?: 0L
                card.asMedia(resume)
            }
            if (tracks.isEmpty()) return@action
            fun checkPlayer(): Player {
                val player = model.player ?: throw NearbyProblem("Le lecteur démarre. Réessaie dans un instant.")
                if (position != null && player.currentMediaItem?.mediaId == tracks.first().id && player.isPlaying)
                    throw NearbyProblem("Mets ce titre en pause avant de choisir une autre position.")
                return player
            }
            withContext(Dispatchers.Main.immediate) { checkPlayer() }
            if (batch != null) receiver(client) {}.receipt(batch, "accepted", tracks.size)
            val first = tracks.first().let { it.copy(position = position ?: it.position) }
            val from = listOf(first) + tracks.drop(1)
            withContext(Dispatchers.Main.immediate) {
                val player = checkPlayer()
                val explicitResume = position != null && player.currentMediaItem?.mediaId == first.id
                replacePlayback(player, from)
                model.play(first, from)
                // Normal play() intentionally preserves the current position.
                // A chosen bookmark may be earlier, including the beginning.
                if (explicitResume) player.seekTo(first.position)
                close()
            }
        }

    internal fun replacePlayback(player: Player, tracks: List<Media>) {
        val next = tracks.filter { it.uri?.startsWith("$NEARBY_SCHEME:") == true }
        val previous = player.currentMediaItem?.mediaId
        // Media3 notifies the service about the old position after setMediaItems.
        // If the PC item is leaving the queue, remember it before losing its ID.
        if (previous != null && previous.startsWith("pc-") && next.none { it.id == previous }) {
            remember(previous, app.memory.position(player), player.playbackState == Player.STATE_ENDED)
        }
        media.value = next
    }

    fun source(item: MediaItem) = nearbySource(item, ::openRange)

    suspend fun beginCast(uri: Uri, receiver: InetAddress): NearbyCastLease? {
        val client = api ?: return null
        val current = ui.value
        val pc = current.device ?: return null
        if (uri.scheme != NEARBY_SCHEME || uri.host != "media" || uri.pathSegments.size != 2) return null
        val (id, version) = uri.pathSegments
        val item = current.catalog.items[id]?.takeIf { it.version == version } ?: return null
        if (uri.toString() != "$NEARBY_SCHEME://media/$id/$version") return null
        return nearbyStartCast(item, pc, receiver, active = {
            val screen = ui.value
            val selected = screen.catalog.items[id]
            api === client && client.forDevice(pc) && client.usable() &&
                screen.connected && screen.device?.id == pc.id && screen.catalog.policy.stream &&
                selected?.castableFromPc == true && selected.version == version
        }, post = client::castCommand)
    }

    fun openRange(uri: Uri, start: Long, endInclusive: Long?): NearbyRange {
        if (uri.scheme != NEARBY_SCHEME || uri.host != "media" || uri.pathSegments.size != 2)
            throw IOException()
        val (id, version) = uri.pathSegments
        val item = ui.value.catalog.items[id]?.takeIf { it.version == version } ?: throw NearbyHttp(410)
        return nearbyRange(item, start, endInclusive) {
            val selected = ui.value.catalog.items[id]
            if (selected?.stream != true || selected.version != version) throw NearbyHttp(410)
            api ?: throw IOException()
        }
    }

    fun remember(id: String, position: Long, ended: Boolean): Boolean {
        if (!id.startsWith("pc-")) return false
        if (!app.memory.visible(id)) return true
        val here = profile ?: return true
        val item = media.value.firstOrNull { it.id == id } ?: return true
        val card = ui.value.catalog.items[id.removePrefix("pc-").substringBefore('-')]
            ?.takeIf { it.playbackId == id }
        val time = System.currentTimeMillis()
        val resume = if (ended || position < 1_500L ||
            item.seconds > 0 && position >= item.seconds * 1000 - 1_500) 0L else position
        app.scope.launch(Dispatchers.IO) {
            if (here === profile) runCatching {
                here.update { it.withPlayback(id, resume, time) }
                ui.update { if (here === profile) it.copy(local = here.local.value) else it }
                if (card != null && here === profile)
                    app.database.adoptNearbyBookmark(card, here.local.value, ui.value.catalog)
            }
        }
        return true
    }

    // Periodically recheck even when Media3 has already buffered the remainder.
    // Do not let a delayed failure interrupt a later, unrelated local item.
    fun checkPlayback(player: Player) {
        val id = player.currentMediaItem?.mediaId ?: return
        if (!id.startsWith("pc-") || !checking.compareAndSet(false, true)) return
        app.scope.launch(Dispatchers.IO) {
            try {
                val item = ui.value.catalog.items.values.firstOrNull { it.playbackId == id && it.stream }
                    ?: throw NearbyHttp(410)
                val client = api ?: throw IOException()
                val action = "playing/${item.id}"
                val reply = try { client.get(action) }
                catch (error: NearbyHttp) {
                    if (error.code != 409) throw error
                    val matched = NearbyCatalog.parse(client.get("catalog")).items[item.id]
                    if (matched?.stream != true || matched.version != item.version) throw NearbyHttp(410)
                    client.get(action)
                }
                if (reply.getString("version") != item.version) throw NearbyHttp(412)
            } catch (_: Exception) {
                withContext(Dispatchers.Main.immediate) {
                    if (player.currentMediaItem?.mediaId == id) {
                        remember(id, player.currentPosition, false)
                        player.pause()
                        player.stop()
                        val message = "Lecture PC interrompue. Vérifie la liaison pour reprendre."
                        ui.update { it.copy(error = message, notice = message, connected = false) }
                    }
                }
            } finally { checking.set(false) }
        }
    }
}
