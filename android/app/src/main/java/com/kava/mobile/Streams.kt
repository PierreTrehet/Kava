package com.kava.mobile

import android.os.SystemClock
import androidx.compose.runtime.mutableStateMapOf
import java.io.File
import java.io.IOException
import java.io.InterruptedIOException
import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.Job
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext

/** A session has two independent owners: the Media3 queue and, optionally, the FIFO transfer. */
class Streams(private val app: Kava) {
    internal val cache = StreamCache(app)
    internal val sessions = mutableStateMapOf<String, StreamSession>()
    private val retiring = ConcurrentHashMap<String, Job>()

    internal suspend fun prepare(
        media: Media,
        plan: StreamPlan,
        playlist: Playlist?,
        create: Boolean,
    ): StreamSession {
        app.recovered.await()
        retiring[media.id]?.join()
        val session = StreamSession(app, media, plan, playlist, create)
        try {
            if (!plan.adaptive) session.prime()
        } catch (e: Exception) {
            retire(media.id, session.release())
            throw e
        }
        sessions[media.id] = session
        return session
    }

    internal suspend fun open(id: String): StreamSession {
        val remote = id.startsWith("pc-")
        val pcMedia = if (remote) app.nearby.ui.value.webMedia(id)
            ?: throw KavaError("Ce lien n’est plus disponible depuis le PC.") else null
        sessions[id]?.let {
            if (pcMedia != null) app.nearby.checkPage(it.media)
            it.attached = true
            return it
        }
        val media = pcMedia ?: app.catalog.get(id) ?: throw KavaError("Ce lien ne figure plus dans la bibliothèque.")
        if (!media.savedLink) throw KavaError("Le lien n’est plus disponible.")
        val plan = resolve(app, media)
        retiring[id]?.join()
        val latest = if (remote) app.nearby.ui.value.webMedia(id) else app.catalog.get(id)
        if (latest == null || !latest.savedLink || latest.url != media.url || latest.identity != media.identity)
            throw KavaError("Le lien a changé.")
        return sessions.getOrPut(id) {
            StreamSession(app, media, plan, null, false).apply {
                if (!latest.ready) retain()
            }
        }.also { it.attached = true }
    }

    internal suspend fun restore(media: Media): StreamSession {
        sessions[media.id]?.let {
            return it
        }
        val plan = resolve(app, media)
        val current = app.catalog.get(media.id) ?: throw KavaError("Transfert annulé.")
        if (current.ready) throw KavaError("Le fichier est disponible dans ta bibliothèque.")
        retiring[media.id]?.join()
        return sessions.getOrPut(media.id) {
            StreamSession(app, media, plan, null, false).apply { retain() }
        }
    }

    internal fun detached(id: String) {
        val session = sessions[id] ?: return
        session.attached = false
        if (!session.retained || session.published) discard(id)
    }

    internal fun published(id: String) {
        val session = sessions[id] ?: return
        session.published = true
        if (!session.attached) discard(id)
    }

    // Cache keys survive transfer interruption. When the same card receives a new source,
    // wait for the old writer to stop and its bytes to be removed before reusing those keys.
    private fun retire(id: String, job: Job) {
        retiring[id] = job
        job.invokeOnCompletion { retiring.remove(id, job) }
    }

    internal fun discard(id: String) {
        val session = sessions.remove(id)
        if (session != null) retire(id, session.release())
        else if (retiring[id] == null) retire(id, app.scope.launch(Dispatchers.IO) { cache.remove(id) })
    }

    internal fun checkNetwork() {
        if (!app.transfers.permittedNetwork())
            sessions.values.filter { it.attached }.forEach { it.stopNetwork() }
    }
}

private suspend fun resolve(app: Kava, media: Media): StreamPlan {
    if (!app.transfers.permittedNetwork()) throw KavaError(Transfers.NETWORK_PAUSE)
    if (media.fromPc) app.nearby.checkPage(media)
    val plan = app.engine.analyzeItem(media.candidate()).streamPlan(media.choice())
        ?: throw KavaError("Ces pistes ne sont plus disponibles. Analyse le lien à nouveau.")
    if (media.fromPc) app.nearby.checkPage(media)
    return plan
}

internal class StreamSession(
    private val app: Kava,
    val media: Media,
    plan: StreamPlan,
    val playlist: Playlist?,
    val create: Boolean,
) {
    @Volatile private var current = plan
    private val tracks =
        plan.tracks.mapIndexed { index, track ->
            CachedTrack(
                app.streams.cache,
                "${media.id}/$index/${track.id}",
                app.transfers::permittedNetwork,
            )
        }
    var newEdition = false
    var attached = false
    var published = false
    val retained
        get() = tracks.first().retained

    val plan
        get() = current

    fun retain() {
        check(!media.fromPc)
        tracks.forEach { it.retained = true }
    }

    fun unretain() = tracks.forEach { it.retained = false }

    fun stopNetwork() = tracks.forEach { it.stopNetwork() }

    fun release(): Job {
        stopNetwork()
        return app.scope.launch(Dispatchers.IO) { tracks.forEach { it.close() } }
    }

    // Runs on I/O threads. Never block Main or put a signed URL in MediaItem.
    fun read(index: Int, position: Long): ByteBlock {
        if (media.fromPc && !app.nearby.ui.value.canPlayPc(media.id)) throw IOException("Lecture PC indisponible.")
        val snapshot = current
        try {
            return tracks[index].read(position, requireNotNull(snapshot.tracks[index].stream))
        } catch (_: StreamAccessDenied) {
            // A long pause can outlive a signed link. Refresh the same format IDs once.
            synchronized(this) {
                if (snapshot === current) {
                    current =
                        try {
                            runBlocking { resolve(app, media) }
                        } catch (e: KavaError) {
                            throw StreamIssue(e.message.orEmpty())
                        } catch (_: InterruptedException) {
                            throw InterruptedIOException()
                        }
                }
            }
            return tracks[index].read(position, requireNotNull(current.tracks[index].stream))
        }
    }

    suspend fun prime() = coroutineScope {
        tracks.indices.map { i -> async(Dispatchers.IO) { read(i, 0) } }.awaitAll()
        Unit
    }

    suspend fun download(directory: File, progress: (Progress) -> Unit): Pair<File, Candidate> =
        withContext(Dispatchers.IO) {
            directory.mkdirs()
            val choice = media.choice()
            val audioOnly = media.kind == Kind.AUDIO
            val extension = if (audioOnly) choice.audioExt else plan.extension
            val output = File(directory, "media.$extension")
            val transcode = audioOnly && (plan.primary.video || plan.primary.ext != choice.audioExt)
            val inputs =
                plan.tracks.mapIndexed { index, track ->
                    if (!transcode && tracks.size == 1) output
                    else File(directory, "track-$index.${track.ext}")
                }
            val updates = launch {
                var last = SystemClock.elapsedRealtime()
                val initial = tracks.sumOf { it.received }
                val baseline = tracks.sumOf { it.transferred }
                var previous = 0L
                var speed = 0L
                while (isActive) {
                    val network = tracks.sumOf { it.transferred } - baseline
                    val total = if (tracks.all { it.length > 0 }) tracks.sumOf { it.length } else 0
                    val estimate = maxOf(initial + network, tracks.sumOf { it.received })
                    val bytes = if (total > 0) minOf(estimate, total) else estimate
                    val now = SystemClock.elapsedRealtime()
                    if (now - last >= 1000) {
                        speed = (network - previous) * 1000 / (now - last)
                        last = now
                        previous = network
                    }
                    progress(
                        Progress(
                            bytes,
                            total,
                            speed,
                            if (speed > 0 && total > 0) (total - bytes) / speed else 0,
                        )
                    )
                    delay(525)
                }
            }
            try {
                tracks.indices
                    .map { index ->
                        async {
                            inputs[index].outputStream().buffered().use { file ->
                                var position = 0L
                                do {
                                    currentCoroutineContext().ensureActive()
                                    val block = read(index, position)
                                    if (block.start != position || block.data.isEmpty())
                                        throw IOException("Bad range")
                                    file.write(block.data)
                                    position = block.end
                                } while (position < block.total)
                            }
                        }
                    }
                    .awaitAll()
            } finally {
                updates.cancelAndJoin()
            }
            currentCoroutineContext().ensureActive()
            val total = tracks.sumOf { it.length }
            progress(Progress(total, total, 0, 0))
            when {
                transcode -> app.engine.encodeAudio(inputs.single(), output, choice)
                tracks.size == 2 -> app.engine.merge(inputs.first(), inputs.last(), output)
            }
            inputs.filter { it != output }.forEach { it.delete() }
            verifiedOutput(directory, output.path, media.kind) to media.candidate()
        }
}
