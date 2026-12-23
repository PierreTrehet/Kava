package com.kava.mobile

import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import android.content.Context
import android.net.NetworkCapabilities
import androidx.core.content.edit
import java.io.File
import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

private const val UPDATE_JOB = 8201
private val interval = TimeUnit.DAYS.toMillis(1)

data class EngineStatus(
    val version: String,
    val automatic: Boolean,
    val checked: Long,
    val checking: Boolean = false,
    val message: String = "",
)

/**
 * Never replace a running zipapp. Each validated release has its own immutable path and we switch
 * the pointer only after a successful probe. A failed download leaves the old path intact.
 */
class EngineUpdates
internal constructor(
    private val app: Kava,
    private val floor: String = BuildConfig.ENGINE_VERSION,
    private val namespace: String = "engine-updates",
) {
    private val prefs = app.getSharedPreferences(namespace, Context.MODE_PRIVATE)
    private val dir = File(app.noBackupFilesDir, namespace)
    private val release = EngineRelease(app)
    private val mutex = Mutex()
    private val initial =
        prefs.getString("version", "").orEmpty().takeIf { newerEngine(it, floor) } ?: floor
    val status =
        MutableStateFlow(
            EngineStatus(initial, prefs.getBoolean("automatic", true), prefs.getLong("checked", 0))
        )

    // Only clean up the previous process's files. An older engine may still be reading its
    // archive during an in-process upgrade or a manual rollback.
    internal suspend fun cleanPreviousVersions() =
        withContext(Dispatchers.IO) {
            mutex.withLock {
                val keep = "yt-dlp-${status.value.version}"
                dir.listFiles()
                    ?.filter {
                        it.name != keep &&
                            (it.name.startsWith("yt-dlp-") || it.name.startsWith("candidate-"))
                    }
                    ?.forEach { it.delete() }
            }
        }

    @Synchronized
    internal fun activeFile(): File? {
        val version = status.value.version
        if (!newerEngine(version, floor)) return null
        val file = File(dir, "yt-dlp-$version")
        val valid =
            runCatching {
                    file.isFile &&
                        file.length() in 1..(16 * 1024 * 1024L) &&
                        file.readBytes().sha256() == prefs.getString("digest", null)
                }
                .getOrDefault(false)
        if (valid) return file
        reset("Fichier incomplet. Version intégrée rétablie.")
        return null
    }

    fun onOpen() {
        if (!status.value.automatic) return
        schedule()
        app.scope.launch { check(manual = false) }
    }

    fun automatic(enabled: Boolean) {
        prefs.edit { putBoolean("automatic", enabled) }
        status.update { it.copy(automatic = enabled) }
        schedule()
        if (enabled) app.scope.launch { check(manual = false) }
    }

    internal fun schedule() {
        val jobs = app.getSystemService(JobScheduler::class.java)
        if (!status.value.automatic) {
            jobs.cancel(UPDATE_JOB)
            return
        }
        val network =
            if (app.options.value.unmetered) JobInfo.NETWORK_TYPE_UNMETERED
            else JobInfo.NETWORK_TYPE_ANY
        // If Android is restricting background jobs, the check on app open still runs.
        runCatching {
            val old = jobs.getPendingJob(UPDATE_JOB)
            if (
                old?.requiredNetwork?.hasCapability(
                    NetworkCapabilities.NET_CAPABILITY_NOT_METERED
                ) == app.options.value.unmetered
            )
                return
            jobs.schedule(
                JobInfo.Builder(UPDATE_JOB, ComponentName(app, EngineUpdateJob::class.java))
                    .setRequiredNetworkType(network)
                    .setPeriodic(interval)
                    .build()
            )
        }
    }

    suspend fun check(manual: Boolean) =
        withContext(Dispatchers.IO) {
            mutex.withLock {
                val now = System.currentTimeMillis()
                val current = status.value
                if (
                    !manual &&
                        (!current.automatic ||
                            now - current.checked in 0 until interval ||
                            now - prefs.getLong("attempt", 0) in 0 until TimeUnit.HOURS.toMillis(1))
                )
                    return@withLock
                if (!app.transfers.permittedNetwork()) {
                    if (manual) status.update { it.copy(message = Transfers.NETWORK_PAUSE) }
                    return@withLock
                }
                prefs.edit { putLong("attempt", now) }
                status.update { it.copy(checking = true, message = "") }
                try {
                    val active = activeFile()
                    val version = release.latest()
                    val newer = newerEngine(version, status.value.version)
                    if (newer) {
                        val bytes = release.download(version)
                        currentCoroutineContext().ensureActive()
                        if (!manual && !status.value.automatic) return@withLock
                        install(version, bytes)
                    } else if (manual && version == status.value.version) {
                        val expected = release.digest(version)
                        val actual =
                            active?.readBytes() ?: app.assets.open("yt-dlp").use { it.readBytes() }
                        require(actual.sha256() == expected)
                    }
                    prefs.edit { putLong("checked", now) }
                    status.update {
                        it.copy(
                            checked = now,
                            message =
                                when {
                                    newer -> "Mise à jour installée."
                                    manual && version == it.version ->
                                        "Moteur à jour · Signature vérifiée."
                                    else -> "Moteur à jour."
                                },
                        )
                    }
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    val reason =
                        if (e is IOException) "Vérification impossible. Vérifie la connexion."
                        else "Mise à jour non validée. Version actuelle conservée."
                    status.update { it.copy(message = reason) }
                } finally {
                    status.update { it.copy(checking = false) }
                }
            }
        }

    private suspend fun install(version: String, bytes: ByteArray) {
        dir.mkdirs()
        val pending = File.createTempFile("candidate-", ".zip", dir)
        try {
            pending.writeBytes(bytes)
            require(pending.setReadOnly())
            val actual = withTimeoutOrNull(30_000) { app.engine.probeVersion(pending) }
            require(actual == version)
            currentCoroutineContext().ensureActive()
            val destination = File(dir, "yt-dlp-$version")
            synchronized(this) {
                require(newerEngine(version, status.value.version))
                require(pending.renameTo(destination))
                prefs.edit(commit = true) {
                    putString("version", version)
                    putString("digest", bytes.sha256())
                }
                status.update { it.copy(version = version) }
            }
        } finally {
            pending.delete()
        }
    }

    fun restore() {
        app.scope.launch(Dispatchers.IO) {
            mutex.withLock {
                automatic(false)
                reset("Version intégrée rétablie. Mise à jour automatique désactivée.")
            }
        }
    }

    @Synchronized
    private fun reset(message: String) {
        prefs.edit {
            remove("version")
            remove("digest")
            remove("checked")
            remove("attempt")
        }
        status.update { it.copy(version = floor, checked = 0, message = message) }
    }
}

class EngineUpdateJob : JobService() {
    private var active: Job? = null

    override fun onStartJob(params: JobParameters): Boolean {
        val app = application as Kava
        active =
            app.scope.launch {
                app.updates.check(manual = false)
                jobFinished(params, false)
            }
        return true
    }

    override fun onStopJob(params: JobParameters): Boolean {
        active?.cancel()
        return false
    }
}
