package com.kava.mobile

import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import androidx.room.withTransaction
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import okhttp3.Request

internal class Subscriptions(private val app: Kava) {
    private val dao
        get() = app.database.feeds()

    private val lock = Mutex()
    val busy = MutableStateFlow(false)

    private suspend fun fetch(feed: Feed): PodcastPage {
        if (!app.transfers.permittedNetwork()) throw KavaError(Transfers.NETWORK_PAUSE)
        val page = Links.stable(feed.url) ?: throw KavaError(TEMPORARY_LINK)
        if (feed.channel) {
            val result = app.engine.analyze(page)
            if (!result.playlist)
                throw KavaError("Choisis la page d’une chaîne ou d’une collection.")
            val now = System.currentTimeMillis()
            val rows =
                result.selectable.mapNotNull { candidate ->
                    val link =
                        Links.stable(candidate.url)?.takeIf { candidate.playlistIndex == 0 }
                            ?: return@mapNotNull null
                    Episode(
                        (page + "\n" + Links.key(link)).encodeToByteArray().sha256(),
                        page,
                        link,
                        candidate.title,
                        candidate.creator,
                        candidate.seconds,
                        Kind.VIDEO,
                        now,
                        bytes = candidate.estimatedBytes,
                        thumbnail = Links.stable(candidate.thumbnail).orEmpty(),
                    )
                }
            if (rows.isEmpty())
                throw KavaError("Cette chaîne ne propose pas de liens individuels stables.")
            return PodcastPage(result.title, rows)
        }
        return withContext(Dispatchers.IO) {
            val call =
                app.streams.cache.client.newCall(
                    Request.Builder()
                        .url(page)
                        .header(
                            "Accept",
                            "application/rss+xml, application/atom+xml, application/xml, text/xml",
                        )
                        .build()
                )
            call.execute().use { response ->
                if (!response.isSuccessful)
                    throw KavaError("Le flux n’est pas accessible. Vérifie son adresse.")
                val source = response.body?.source() ?: throw KavaError("Flux vide.")
                val max = 4 * 1024 * 1024L
                if (source.request(max + 1)) throw KavaError("Flux trop volumineux.")
                currentCoroutineContext().ensureActive()
                readPodcast(page, source.readUtf8())
            }
        }
    }

    suspend fun refresh(feed: Feed, create: Boolean = false): Int =
        lock.withLock {
            busy.value = true
            try {
                val page = fetch(feed)
                currentCoroutineContext().ensureActive()
                val fresh =
                    app.database.withTransaction {
                        val previous = dao.get(feed.url)
                        if (previous == null && !create) return@withTransaction emptyList()
                        val source =
                            (previous ?: feed).copy(
                                title = page.title,
                                checked = System.currentTimeMillis(),
                                error = "",
                            )
                        dao.put(source)
                        val additions = page.entries.newFor(dao.entries(feed.url))
                        dao.add(additions)
                        additions
                    }
                // Never backfill the entire catalog. A new subscription begins in review-only mode.
                val current = dao.get(feed.url)
                if (!create && current != null && current.automatic && current.limit > 0) {
                    val known = app.catalog.allMedia().mapNotNullTo(hashSetOf()) { it.identity }
                    val selected =
                        fresh
                            .filterNot { it.candidate().identity(it.kind) in known }
                            .take(current.limit)
                    for ((kind, episodes) in selected.groupBy { it.kind }) {
                        val options = app.options.value
                        app.transfers.queueInBackground(
                            episodes.map { it.candidate() },
                            options.choice().copy(kind = kind),
                            options.folder,
                            null,
                        )
                    }
                }
                fresh.size
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                val message =
                    if (e is KavaError) e.userMessage()
                    else "Actualisation impossible. Vérifie l’adresse et la connexion."
                dao.error(feed.url, message)
                throw KavaError(message)
            } finally {
                busy.value = false
            }
        }

    suspend fun schedule() {
        val system = app.getSystemService(JobScheduler::class.java)
        if (dao.automatic().isEmpty()) {
            system.cancel(JOB_ID)
            return
        }
        val network =
            if (app.options.value.unmetered) JobInfo.NETWORK_TYPE_UNMETERED
            else JobInfo.NETWORK_TYPE_ANY
        val job =
            JobInfo.Builder(JOB_ID, ComponentName(app, FeedJob::class.java))
                .setRequiredNetworkType(network)
                .setPeriodic(24 * 60 * 60 * 1000L)
                .build()
        if (system.getPendingJob(JOB_ID) != job) system.schedule(job)
    }

    companion object {
        const val JOB_ID = 7231
    }
}

class FeedJob : JobService() {
    private var task: Job? = null

    override fun onStartJob(params: JobParameters): Boolean {
        val app = application as Kava
        task =
            app.scope.launch {
                for (source in app.database.feeds().automatic()) {
                    try {
                        app.subscriptions.refresh(source)
                    } catch (e: CancellationException) {
                        throw e
                    } catch (_: KavaError) {
                        // Each feed retains the failure and all of its earlier entries.
                    }
                }
                jobFinished(params, false)
            }
        return true
    }

    override fun onStopJob(params: JobParameters): Boolean {
        task?.cancel()
        return true
    }
}
