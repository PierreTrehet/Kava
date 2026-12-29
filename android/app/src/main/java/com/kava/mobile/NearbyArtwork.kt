package com.kava.mobile

import java.io.IOException
import javax.net.ssl.SSLException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit

/** Shared by the PC browser, library and players. A retry never holds a network slot. */
internal class NearbyArtwork(private val pause: suspend (Long) -> Unit = { delay(it) }) {
    private val requests = Semaphore(2)
    private val missing = linkedMapOf<String, Long>()

    private fun absent(key: String) = synchronized(missing) {
        val stamp = missing[key] ?: return@synchronized false
        System.nanoTime() - stamp < 60_000_000_000L
    }

    suspend fun load(key: String, allowed: () -> Boolean, read: suspend () -> ByteArray): ByteArray? {
        for (backoff in longArrayOf(0, 300, 900, 2_000)) {
            if (backoff > 0) pause(backoff)
            try {
                return requests.withPermit {
                    currentCoroutineContext().ensureActive()
                    if (!allowed() || absent(key)) return@withPermit null
                    val image = read()
                    currentCoroutineContext().ensureActive()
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
