package com.kava.mobile

import java.io.Closeable
import java.io.IOException
import java.io.InputStream
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.security.SecureRandom
import java.util.Base64
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.SynchronousQueue
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.concurrent.thread

/** A read-only representation of the selected item, never a directory or an arbitrary URI. */
internal class CastResource(
    val length: Long,
    val mime: String,
    val open: (first: Long, lastInclusive: Long) -> InputStream,
) {
    init {
        require(length > 0 && mime.matches(Regex("""(?:video|audio|text)/[a-z0-9.+-]+""")))
    }
}

private val singleRange = Regex("""bytes=(\d*)-(\d*)""", RegexOption.IGNORE_CASE)

private fun requestedRange(header: String, size: Long): LongRange? {
    val (left, right) = singleRange.matchEntire(header)?.destructured ?: return null
    if (left.isEmpty()) {
        val suffix = right.toLongOrNull()?.takeIf { it > 0 } ?: return null
        return (size - suffix).coerceAtLeast(0)..(size - 1)
    }
    val from = left.toLongOrNull() ?: return null
    val until = if (right.isEmpty()) size - 1 else right.toLongOrNull() ?: return null
    if (from > until || from >= size) return null
    return from..minOf(until, size - 1)
}

/**
 * One short-lived listener bound to a single Wi-Fi interface. An unguessable path and the selected
 * receiver address are both required. Stop and item changes shut the listener and every in-flight
 * response, even if the TV is still buffering.
 */
internal class CastRelay(
    bind: InetAddress,
    private val receiver: InetAddress,
    private val media: CastResource?,
    private val captions: CastResource?,
) : Closeable {
    private val closed = AtomicBoolean()
    private val clients = ConcurrentHashMap.newKeySet<Socket>()
    private val pool =
        ThreadPoolExecutor(
            0,
            4,
            15,
            TimeUnit.SECONDS,
            SynchronousQueue(),
            { task -> Thread(task, "Kava Cast").apply { isDaemon = true } },
        )
    private val listener =
        ServerSocket().apply {
            require(!bind.isAnyLocalAddress && (media != null || captions != null))
            bind(InetSocketAddress(bind, 0), 4)
        }
    private val host =
        requireNotNull(bind.hostAddress).substringBefore('%').let {
            (if (':' in it) "[$it]" else it) + ":" + listener.localPort
        }
    private val random = SecureRandom()

    private fun path() =
        "/" +
            Base64.getUrlEncoder()
                .withoutPadding()
                .encodeToString(ByteArray(24).also(random::nextBytes))

    private val mediaPath = media?.let { path() }
    private val captionPath = captions?.let { path() }
    val mediaUrl = mediaPath?.let { "http://$host$it" }
    val captionUrl = captionPath?.let { "http://$host$it" }

    init {
        thread(isDaemon = true, name = "Kava Cast accept") {
            try {
                while (!closed.get()) {
                    val client = listener.accept()
                    if (client.inetAddress != receiver) {
                        client.close()
                        continue
                    }
                    clients.add(client)
                    if (closed.get()) {
                        drop(client)
                        break
                    }
                    try {
                        pool.execute {
                            try {
                                if (!closed.get()) serve(client)
                            } catch (_: Exception) {
                                // Seeking cancels the previous request. Do not log the path or
                                // input.
                            } finally {
                                drop(client)
                            }
                        }
                    } catch (_: RejectedExecutionException) {
                        drop(client)
                    }
                }
            } catch (_: IOException) {
                close()
            }
        }
    }

    private fun drop(client: Socket) {
        clients.remove(client)
        runCatching { client.close() }
    }

    override fun close() {
        if (!closed.compareAndSet(false, true)) return
        runCatching { listener.close() }
        clients.forEach(::drop)
        pool.shutdownNow()
    }

    private fun serve(client: Socket) {
        client.soTimeout = 5_000
        val input = client.getInputStream().buffered()
        val output = client.getOutputStream()
        fun respond(status: String, length: Long = 0, extra: String = "") {
            if (closed.get()) return
            val headers = buildString {
                append(
                    "HTTP/1.1 $status\r\nConnection: close\r\nCache-Control: private, no-store\r\n"
                )
                append("Access-Control-Allow-Origin: *\r\n")
                append("Access-Control-Allow-Methods: GET, HEAD, OPTIONS\r\n")
                append("Access-Control-Allow-Headers: Range, Content-Type, Accept-Encoding\r\n")
                append(
                    "Access-Control-Expose-Headers: Accept-Ranges, Content-Range, Content-Length\r\n"
                )
                if (!status.startsWith("204")) append("Content-Length: $length\r\n")
                append(extra).append("\r\n")
            }
            output.write(headers.toByteArray(Charsets.US_ASCII))
        }
        // Bound the whole request, including a client that never sends a newline.
        var remaining = 16_384
        fun line(): String {
            val text = StringBuilder()
            while (remaining-- > 0 && !closed.get()) {
                val b = input.read()
                if (b == 10) return text.toString().removeSuffix("\r")
                if (b !in 32..126 && b != 13 && b != 9) throw IOException()
                text.append(b.toChar())
            }
            throw IOException()
        }

        val parts = line().split(' ')
        if (parts.size != 3 || parts[2] !in setOf("HTTP/1.0", "HTTP/1.1"))
            return respond("400 Bad Request")
        val asset =
            when (parts[1]) {
                mediaPath -> media
                captionPath -> captions
                else -> null
            } ?: return respond("404 Not Found")
        var range: String? = null
        while (true) {
            val header = line()
            if (header.isEmpty()) break
            if (':' !in header || '\r' in header) return respond("400 Bad Request")
            val value = header.substringAfter(':').trim()
            when (header.substringBefore(':').trim().lowercase()) {
                "range" -> range = if (range == null) value else ""
                "host" -> if (!host.equals(value, true)) return respond("404 Not Found")
            }
        }
        when (parts[0]) {
            "OPTIONS" -> return respond("204 No Content")
            "GET",
            "HEAD" -> Unit
            else ->
                return respond("405 Method Not Allowed", extra = "Allow: GET, HEAD, OPTIONS\r\n")
        }
        val size = asset.length
        val bytes =
            if (range == null) 0L until size
            else
                requestedRange(range, size)
                    ?: return respond(
                        "416 Range Not Satisfiable",
                        extra = "Content-Range: bytes */$size\r\n",
                    )
        val length = bytes.last - bytes.first + 1
        fun ok() {
            val extra = "Accept-Ranges: bytes\r\nContent-Type: " + asset.mime + "\r\n"
            if (range == null) respond("200 OK", length, extra)
            else
                respond(
                    "206 Partial Content",
                    length,
                    extra + "Content-Range: bytes " + bytes.first + "-" + bytes.last + "/$size\r\n",
                )
        }
        if (parts[0] == "HEAD") return ok()
        if (closed.get()) return
        val stream =
            try {
                asset.open(bytes.first, bytes.last)
            } catch (_: Exception) {
                return respond("410 Gone")
            }
        stream.use {
            if (closed.get()) return
            ok()
            val chunk = ByteArray(64 * 1024)
            var left = length
            while (left > 0 && !closed.get()) {
                val read = it.read(chunk, 0, minOf(left, chunk.size.toLong()).toInt())
                if (read <= 0 || closed.get()) break
                output.write(chunk, 0, read)
                left -= read
            }
        }
    }
}
