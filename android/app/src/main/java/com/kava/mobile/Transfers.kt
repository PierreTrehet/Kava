package com.kava.mobile

import android.content.Intent
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import androidx.core.content.ContextCompat
import androidx.room.withTransaction
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.withContext

data class Running(val id: String, val progress: Progress)

/**
 * UI and service commands run on Main. Persist state changes before interrupting a child process so
 * late progress/exit events cannot resurrect a cancelled job.
 */
class Transfers(private val app: Kava) {
    private val catalog
        get() = app.catalog

    internal val pump = kotlinx.coroutines.sync.Mutex()
    internal var active: Pair<String, Job>? = null

    internal fun blocked(): String {
        val charging = app.getSystemService(android.os.BatteryManager::class.java).isCharging
        return app.options.value.window.blockReason(minuteOfDay(), permittedNetwork(), charging)
    }

    suspend fun move(id: String, offset: Int? = null) {
        app.database.withTransaction {
            val ordered = prioritizeTransfers(catalog.pending(), id, offset)
            ordered.forEach { catalog.rankTransfer(it.id, it.queueRank) }
        }
    }

    internal suspend fun scheduleIfNeeded() {
        if (catalog.deferredCount() > 0) TransferWakeJob.schedule(app)
    }

    internal suspend fun recheck() {
        app.recovered.await()
        val reason = blocked()
        if (reason.isNotEmpty()) {
            defer(reason)
            if (catalog.deferredCount() > 0) TransferWakeJob.schedule(app, replace = true)
        }
        else if (catalog.resumeScheduled() > 0) start()
    }

    internal suspend fun defer(reason: String) {
        if (catalog.defer(reason) == 0) return
        val task = active
        if (task != null && catalog.get(task.first)?.scheduled == true) interrupt(task.first)
        scheduleIfNeeded()
    }

    internal suspend fun queueInBackground(items: List<Candidate>, choice: DownloadChoice, folder: String,
        playlist: Playlist?) {
        if (items.isEmpty()) return
        app.recovered.await()
        app.database.withTransaction {
            val before = catalog.pending().mapTo(hashSetOf()) { it.id }
            app.database.queueDownload(items, choice, folder, playlist)
            for (row in catalog.pending().filter { it.id !in before && it.phase == Phase.QUEUED })
                catalog.update(row.copy(phase = Phase.PAUSED, scheduled = true,
                    error = blocked().ifEmpty { "En attente d’Android." }))
        }
        scheduleIfNeeded()
    }
    val progress = MutableStateFlow<Running?>(null)

    fun permittedNetwork(): Boolean {
        if (!app.options.value.unmetered) return true
        val manager = app.getSystemService(ConnectivityManager::class.java)
        return manager
            .getNetworkCapabilities(manager.activeNetwork)
            ?.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED) == true
    }

    suspend fun enqueue(
        items: List<Candidate>,
        choice: DownloadChoice,
        folder: String,
        playlist: Playlist?,
        create: Boolean,
        stream: Media? = null,
        automatic: Boolean = false,
        newEdition: Boolean = false,
    ): Int {
        require(items.isNotEmpty())
        app.recovered.await()
        val free = withContext(Dispatchers.IO) { app.filesDir.freeForWork.takeIf { it > 0 } ?: -1 }
        val count = app.database.queueDownload(items, choice, folder, playlist, create, stream,
            automatic, newEdition, freeBytes = free)
        if (stream != null && count > 0) app.streams.sessions[stream.id]?.retain()
        if (count > 0) start()
        return count
    }

    suspend fun retry(previous: Media, candidate: Candidate, choice: DownloadChoice,
        folder: String, playlist: Playlist?, create: Boolean) {
        app.recovered.await()
        if (app.streams.sessions[previous.id]?.attached == true)
            throw KavaError("Ferme cette lecture avant de changer sa piste.")
        val fresh = Media.queued(candidate, choice, safeName(folder, 80), System.currentTimeMillis())
        app.database.withTransaction {
            val item = catalog.get(previous.id) ?: throw KavaError("Le transfert a été supprimé.")
            if (item.phase !in setOf(Phase.ERROR, Phase.PAUSED) || item.url != previous.url ||
                item.kind != choice.kind) throw KavaError("Le transfert a changé. Rouvre ses options.")
            if (create && playlist != null) catalog.create(playlist)
            if (playlist != null)
                catalog.addMembers(listOf(Member(playlist.id, item.id, catalog.nextRank(playlist.id))))
            // Existing fragments may belong to the old representation. Never append a new one to them.
            withContext(Dispatchers.IO) {
                val staging = app.files.directory(item.id)
                if (staging.exists() && !staging.deleteRecursively()) throw KavaError("Fichier temporaire encore utilisé.")
            }
            catalog.update(item.copy(phase = Phase.QUEUED, progress = -1, error = "", progressive = false,
                audioExt = choice.audioExt, quality = choice.quality, videoTrack = choice.videoTrack,
                audioTrack = choice.audioTrack, folder = fresh.folder, estimatedBytes = fresh.estimatedBytes,
                sourceHeight = fresh.sourceHeight, sourceBitrate = fresh.sourceBitrate, sourceSound = fresh.sourceSound))
        }
        app.streams.discard(previous.id)
        start()
    }

    suspend fun resume(ids: List<String>) {
        app.recovered.await()
        val resumed = app.database.withTransaction { ids.sumOf { catalog.resume(it) } }
        if (resumed > 0) start()
    }

    suspend fun pause(id: String) {
        if (catalog.pause(id) == 1) interrupt(id)
    }

    private suspend fun interrupt(id: String, discard: Boolean = false) {
        val job = active?.takeIf { it.first == id }?.second ?: return
        job.cancel()
        app.streams.sessions[id]?.takeIf { discard || !it.attached }?.stopNetwork()
        job.join()
    }

    suspend fun pauseAll(reason: String = "") {
        catalog.pauseAll(reason)
        val task = active ?: return
        if (catalog.get(task.first)?.phase == Phase.PAUSED) interrupt(task.first)
    }

    suspend fun cancel(id: String, failedLink: Media? = null) {
        val result = if (failedLink == null) catalog.cancel(id)
        else app.database.withTransaction {
            val row = catalog.get(id) ?: throw KavaError("Ce titre n’est plus disponible.")
            if (row.id != failedLink.id || row.phase != Phase.ERROR || !row.savedLink ||
                row.imported || row.url != failedLink.url || row.identity != failedLink.identity)
                throw KavaError("Le transfert a changé. Rouvre sa fiche.")
            catalog.cancel(id)
        }
        if (result != 1) return
        val keepPlaying = catalog.get(id)?.savedLink == true && app.streams.sessions[id]?.attached == true
        interrupt(id, discard = !keepPlaying)
        if (keepPlaying) app.streams.sessions[id]?.unretain() else app.streams.discard(id)
        withContext(Dispatchers.IO) { app.files.directory(id).deleteRecursively() }
    }

    private suspend fun start() {
        val reason = blocked()
        if (reason.isNotEmpty()) {
            defer(reason)
            return
        }
        try {
            ContextCompat.startForegroundService(app, Intent(app, TransferService::class.java))
        } catch (_: IllegalStateException) {
            pauseAll("Android a suspendu la file. Reprends depuis Kava.")
        }
    }

    companion object {
        const val NETWORK_PAUSE =
            "Réseau limité. Reprends sur un réseau non facturé ou modifie les réglages."
    }
}
