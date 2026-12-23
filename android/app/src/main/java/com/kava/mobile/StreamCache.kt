@file:androidx.annotation.OptIn(androidx.media3.common.util.UnstableApi::class)

package com.kava.mobile

import androidx.media3.database.StandaloneDatabaseProvider
import androidx.media3.datasource.cache.ContentMetadata
import androidx.media3.datasource.cache.ContentMetadataMutations
import androidx.media3.datasource.cache.NoOpCacheEvictor
import androidx.media3.datasource.cache.SimpleCache
import java.io.File
import java.io.IOException
import java.io.InterruptedIOException
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.locks.ReentrantReadWriteLock
import kotlin.concurrent.withLock
import okhttp3.Call
import okhttp3.OkHttpClient
import okhttp3.Request

// Short first ranges make startup cheap, including on a slow connection. Later reads are
// coalesced. Always align seeks so a reader and the FIFO worker never fetch overlapping bytes.
internal const val HEAD_BYTES = 128 * 1024L
internal const val BLOCK_BYTES = 1024 * 1024L
private const val FIRST_RANGE = 32 * 1024L
private const val SESSION_LIMIT = 96 * 1024 * 1024L
private const val ETAG = "custom_etag"
private val contentRange = Regex("""bytes (\d+)-(\d+)/(\d+)""", RegexOption.IGNORE_CASE)

internal fun blockStart(position: Long): Long =
    if (position < BLOCK_BYTES) position / HEAD_BYTES * HEAD_BYTES
    else position / BLOCK_BYTES * BLOCK_BYTES

// The decoder receives a cache span when its HTTP range completes. Keep that wait below
// the initial playback buffer on slower networks. The shared block boundaries stay fixed.
internal fun nextRangeLimit(bytes: Long, elapsedMs: Long): Long =
    java.lang.Long.highestOneBit(
        (bytes * 1600L / elapsedMs.coerceAtLeast(1)).coerceIn(FIRST_RANGE, BLOCK_BYTES)
    )

internal data class ByteBlock(val start: Long, val data: ByteArray, val total: Long) {
    val end
        get() = start + data.size
}

internal class StreamIssue(message: String) : IOException(message)

internal class StreamAccessDenied : IOException("Cet accès a expiré. Relance la lecture.")

internal class StreamCache(app: Kava) {
    val store by lazy {
        SimpleCache(
            File(app.noBackupFilesDir, "stream-cache"),
            NoOpCacheEvictor(),
            StandaloneDatabaseProvider(app),
        )
    }
    val client by lazy {
        OkHttpClient.Builder()
            .followSslRedirects(false)
            .connectTimeout(15, TimeUnit.SECONDS)
            .readTimeout(20, TimeUnit.SECONDS)
            .build()
    }

    fun clean(pending: Set<String>) {
        store.keys.filter { it.substringBefore('/') !in pending }.forEach(store::removeResource)
    }

    fun remove(id: String) {
        store.keys.filter { it.startsWith("$id/") }.forEach(store::removeResource)
    }
}

/** One cache key per transfer and track. The signed URL can be refreshed without changing keys. */
internal class CachedTrack(
    private val cache: StreamCache,
    val key: String,
    private val networkAllowed: () -> Boolean,
) {
    private val store
        get() = cache.store

    // SimpleCache locks individual byte ranges. A seek or a read from disk must never queue
    // behind an unrelated HTTP request. Only disposal needs exclusive access to the track.
    private val lifetime = ReentrantReadWriteLock()
    private val calls = ConcurrentHashMap.newKeySet<Call>()
    @Volatile private var closed = false
    @Volatile private var rangeLimit = FIRST_RANGE
    @Volatile var retained = false
    private val traffic = AtomicLong()
    val transferred
        get() = traffic.get()

    val length
        get() = ContentMetadata.getContentLength(store.getContentMetadata(key))

    val received
        get() = store.getCachedBytes(key, 0, Long.MAX_VALUE)

    fun stopNetwork() = calls.forEach { it.cancel() }

    fun close() {
        closed = true
        stopNetwork()
        // Wait for the writer before removing a cache resource. Readers own their byte arrays.
        lifetime.writeLock().withLock { store.removeResource(key) }
    }

    fun read(position: Long, endpoint: StreamEndpoint): ByteBlock {
        val lock = lifetime.readLock()
        try {
            lock.lockInterruptibly()
        } catch (_: InterruptedException) {
            throw InterruptedIOException()
        }
        try {
            val base = blockStart(position)
            val size = if (base < BLOCK_BYTES) HEAD_BYTES else BLOCK_BYTES
            // A pause can leave a valid prefix of the requested range. Start at the first
            // missing byte, even after process death, and never lock an already cached prefix.
            while (true) {
                if (closed) throw InterruptedIOException()
                val known = length
                if (known >= 0 && position >= known) return ByteBlock(position, ByteArray(0), known)
                val prefix = store.getCachedLength(key, base, size).coerceAtLeast(0)
                val start = minOf(position, base + prefix)
                val end = if (known > 0) minOf(base + size, known) else base + size
                val span =
                    try {
                        store.startReadWrite(key, start, end - start)
                    } catch (_: InterruptedException) {
                        throw InterruptedIOException()
                    }
                if (span.isCached) {
                    if (span.position + span.length <= position) continue
                    val data = requireNotNull(span.file).readBytes()
                    val total = length
                    if (data.size.toLong() != span.length || total <= 0)
                        throw StreamIssue("Cache incomplet. Annule ce transfert et réessaie.")
                    return ByteBlock(span.position, data, total)
                }
                try {
                    if (!networkAllowed()) throw StreamIssue(Transfers.NETWORK_PAUSE)
                    val count =
                        if (span.isOpenEnded) end - start else minOf(end - start, span.length)
                    val began = System.nanoTime()
                    val result = request(endpoint, start, minOf(count, rangeLimit), known)
                    if (result.data.size >= FIRST_RANGE) {
                        rangeLimit =
                            nextRangeLimit(
                                result.data.size.toLong(),
                                (System.nanoTime() - began) / 1_000_000,
                            )
                    }
                    while (!retained && received > SESSION_LIMIT) {
                        val oldest = store.getCachedSpans(key).minByOrNull { it.lastTouchTimestamp }
                        if (oldest == null) break
                        store.removeSpan(oldest)
                    }
                    if (position < result.end) return result
                } finally {
                    store.releaseHoleSpan(span)
                }
            }
        } finally {
            lock.unlock()
        }
    }

    private fun request(
        endpoint: StreamEndpoint,
        start: Long,
        count: Long,
        known: Long,
    ): ByteBlock {
        val request =
            Request.Builder()
                .url(endpoint.url)
                .apply { endpoint.headers.forEach { (k, v) -> header(k, v) } }
                .header("Range", "bytes=$start-${start + count - 1}")
                .header("Accept-Encoding", "identity")
                .build()
        val task = cache.client.newCall(request)
        calls.add(task)
        try {
            if (closed || Thread.currentThread().isInterrupted) throw InterruptedIOException()
            task.execute().use { response ->
                if (response.code in setOf(401, 403, 410)) throw StreamAccessDenied()
                val body = response.body ?: throw IOException("Empty response")
                val total =
                    when (response.code) {
                        206 -> {
                            val parts =
                                contentRange
                                    .matchEntire(response.header("Content-Range").orEmpty())
                                    ?.groupValues
                                    ?: throw StreamIssue("Le site n’indique pas la taille du flux.")
                            val length =
                                parts[3].toLongOrNull() ?: throw IOException("Invalid length")
                            if (
                                parts[1].toLongOrNull() != start ||
                                    parts[2].toLongOrNull() != minOf(start + count, length) - 1 ||
                                    length <= start
                            )
                                throw StreamIssue(
                                    "Le site a renvoyé une partie inattendue du média."
                                )
                            length
                        }
                        200 ->
                            body.contentLength().takeIf { start == 0L && it in 1..count }
                                ?: throw StreamIssue(
                                    "Ce site ne permet pas la lecture progressive. Choisis « Télécharger »."
                                )
                        else -> throw StreamIssue("Accès au flux refusé (HTTP ${response.code}).")
                    }
                val tag = response.header("ETag")
                val oldTag = store.getContentMetadata(key).get(ETAG, "")
                if (
                    known > 0 &&
                        (known != total || !oldTag.isNullOrEmpty() && tag != null && oldTag != tag)
                )
                    throw StreamIssue(
                        "Le média a changé. Annule ce transfert et analyse le lien à nouveau."
                    )
                val expected = minOf(total - start, count)
                if (body.contentLength() >= 0 && body.contentLength() != expected)
                    throw IOException("Invalid length")
                if (known < 0) {
                    val meta = ContentMetadataMutations()
                    ContentMetadataMutations.setContentLength(meta, total)
                    if (tag != null) meta.set(ETAG, tag)
                    store.applyContentMetadataMutations(key, meta)
                }
                val source = body.source()
                val bytes = ByteArray(expected.toInt())
                val file = store.startFile(key, start, expected)
                var received = 0
                try {
                    file.outputStream().use { output ->
                        while (received < bytes.size) {
                            val n = source.read(bytes, received, bytes.size - received)
                            if (n < 0) throw IOException("Truncated response")
                            output.write(bytes, received, n)
                            received += n
                            traffic.addAndGet(n.toLong())
                        }
                    }
                    if (!source.exhausted()) throw IOException("Extra bytes")
                    store.commitFile(file, expected)
                } catch (e: IOException) {
                    if (
                        !closed &&
                            retained &&
                            received > 0 &&
                            received < expected &&
                            file.length() == received.toLong()
                    )
                        store.commitFile(file, received.toLong())
                    else file.delete()
                    throw e
                }
                return ByteBlock(start, bytes, total)
            }
        } finally {
            calls.remove(task)
        }
    }
}
