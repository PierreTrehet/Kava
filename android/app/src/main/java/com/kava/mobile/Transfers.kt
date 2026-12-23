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

    internal var active: Pair<String, Job>? = null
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
    ): Int {
        require(items.isNotEmpty())
        app.recovered.await()
        val count =
            app.database.queueDownload(items, choice, folder, playlist, create, stream, automatic)
        if (stream != null) app.streams.sessions[stream.id]?.retain()
        if (count > 0) start()
        return count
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

    suspend fun cancel(id: String) {
        if (catalog.cancel(id) != 1) return
        interrupt(id, discard = true)
        app.streams.discard(id)
        withContext(Dispatchers.IO) { app.files.directory(id).deleteRecursively() }
    }

    private suspend fun start() {
        if (!permittedNetwork()) {
            pauseAll(NETWORK_PAUSE)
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
