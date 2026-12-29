package com.kava.mobile

import java.io.IOException
import javax.net.ssl.SSLException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.sync.withPermit

/** Shared by the PC browser, library and players. A retry never holds a network slot. */
internal class NearbyArtwork(
    private val cache: NearbyArtworkCache? = null,
    private val pause: suspend (Long) -> Unit = { delay(it) },
) {
    private class Pending {
        val mutex = Mutex()
        var callers = 0
    }

    private val waiting = mutableMapOf<String, Pending>()
    private val requests = Semaphore(2)
    private val missing = linkedMapOf<String, Long>()

    private fun absent(key: String) = synchronized(missing) {
        val stamp = missing[key] ?: return@synchronized false
        System.nanoTime() - stamp < 60_000_000_000L
    }

    suspend fun load(
        key: String, allowed: () -> Boolean, file: String? = null, read: suspend () -> ByteArray,
    ): ByteArray? {
        if (file == null || cache == null) return fetch(key, allowed, null, read)
        // The library and player can request the same picture together.
        // Waiters recheck their own grant, including after a cancelled read.
        val pending = synchronized(waiting) {
            waiting.getOrPut(file, ::Pending).also { it.callers++ }
        }
        try {
            return pending.mutex.withLock {
                currentCoroutineContext().ensureActive()
                if (!allowed()) return@withLock null
                val bytes = cache.read(file) ?: return@withLock fetch(key, allowed, file, read)
                currentCoroutineContext().ensureActive()
                bytes.takeIf { allowed() }
            }
        } finally {
            synchronized(waiting) {
                if (--pending.callers == 0) waiting.remove(file)
            }
        }
    }

    private suspend fun fetch(
        key: String, allowed: () -> Boolean, file: String?, read: suspend () -> ByteArray,
    ): ByteArray? {
        for (backoff in longArrayOf(0, 300, 900, 2_000)) {
            if (backoff > 0) pause(backoff)
            try {
                return requests.withPermit {
                    currentCoroutineContext().ensureActive()
                    if (!allowed() || absent(key)) return@withPermit null
                    val image = read()
                    currentCoroutineContext().ensureActive()
                    if (file != null && allowed()) cache?.write(file, image, allowed)
                    image.takeIf { allowed() }
                }
            } catch (error: NearbyHttp) {
                if (error.code == 404 && allowed()) synchronized(missing) {
                    missing[key] = System.nanoTime()
                    if (missing.size > 512) missing.remove(missing.keys.first())
                }
                if (error.code !in setOf(408, 429, 502, 503, 504)) return null
            } catch (_: SSLException) {
                return null
            } catch (_: IOException) {
                // A network change or timeout can be temporary.
            }
        }
        return null
    }
}
