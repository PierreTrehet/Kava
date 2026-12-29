@file:androidx.annotation.OptIn(androidx.media3.common.util.UnstableApi::class)

package com.kava.mobile

import android.net.Uri
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.datasource.BaseDataSource
import androidx.media3.datasource.DataSpec
import androidx.media3.exoplayer.source.MediaSource
import androidx.media3.exoplayer.source.ProgressiveMediaSource
import java.io.IOException
import java.io.InputStream
import java.io.InterruptedIOException

internal data class NearbyRange(
    val total: Long, val length: Long, val mime: String, val input: InputStream,
)

// Both Media3 and the Cast relay consume this bounded reader. They know only an
// opaque kava-nearby URI. Only this Android process opens the pinned connection.
internal fun nearbyRange(
    item: NearbyItem, start: Long, endInclusive: Long?, api: () -> NearbyTransport,
): NearbyRange {
    val end = minOf(endInclusive ?: Long.MAX_VALUE, item.size - 1)
    if (start < 0 || start > item.size || end < start - 1 || !item.stream) throw IOException()
    val type = nearbyMime(item.kind, item.format) ?: throw IOException()
    val reader = object : InputStream() {
        private var cursor = start
        private var data = ByteArray(0)
        private var chunkAt = 0
        private var closed = false

        override fun read(): Int {
            val next = ByteArray(1)
            return if (read(next) < 0) -1 else next[0].toInt() and 255
        }

        override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
            if (length == 0) return 0
            if (closed || Thread.currentThread().isInterrupted) throw InterruptedIOException()
            if (cursor > end) return -1
            val client = api()
            if (chunkAt >= data.size) {
                val last = minOf(end, cursor + 512 * 1024 - 1)
                val next = client.range(item, cursor, last, true)
                if (api() !== client) throw NearbyHttp(410)
                data = next
                chunkAt = 0
            }
            val count = minOf(length, data.size - chunkAt)
            data.copyInto(buffer, offset, chunkAt, chunkAt + count)
            cursor += count
            chunkAt += count
            return count
        }

        override fun close() {
            closed = true
            data = ByteArray(0)
        }
    }
    return NearbyRange(item.size, end - start + 1, type, reader)
}

internal fun nearbySource(
    media: MediaItem, openRange: (Uri, Long, Long?) -> NearbyRange
): MediaSource = ProgressiveMediaSource.Factory {
    object : BaseDataSource(true) {
        private var current: NearbyRange? = null
        private var uri: Uri? = null
        override fun getUri(): Uri? = uri

        override fun open(dataSpec: DataSpec): Long {
            transferInitializing(dataSpec)
            val last = if (dataSpec.length == C.LENGTH_UNSET.toLong()) null
                else dataSpec.position + dataSpec.length - 1
            val range = openRange(dataSpec.uri, dataSpec.position, last)
            current = range
            uri = dataSpec.uri
            transferStarted(dataSpec)
            return range.length
        }

        override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
            val count = current?.input?.read(buffer, offset, length) ?: throw IOException()
            if (count > 0) bytesTransferred(count)
            return count
        }

        override fun close() {
            current?.input?.close()
            if (uri != null) transferEnded()
            current = null
            uri = null
        }
    }
}.createMediaSource(media)
