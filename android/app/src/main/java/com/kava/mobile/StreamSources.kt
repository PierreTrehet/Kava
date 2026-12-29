@file:androidx.annotation.OptIn(androidx.media3.common.util.UnstableApi::class)

package com.kava.mobile

import android.net.Uri
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.datasource.BaseDataSource
import androidx.media3.datasource.DataSpec
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.exoplayer.source.FilteringMediaSource
import androidx.media3.exoplayer.source.MediaSource
import androidx.media3.exoplayer.source.MergingMediaSource
import androidx.media3.exoplayer.source.ProgressiveMediaSource
import java.io.IOException
import java.io.InterruptedIOException
import java.util.concurrent.ExecutionException
import java.util.concurrent.FutureTask
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.asExecutor

internal const val STREAM_SCHEME = "kava-stream"
private val streamReads = Dispatchers.IO.limitedParallelism(4).asExecutor()

internal class StreamSources(
    private val app: Kava,
    private val local: MediaSource.Factory = DefaultMediaSourceFactory(app),
) : MediaSource.Factory by local {
    override fun createMediaSource(mediaItem: MediaItem): MediaSource {
        if (mediaItem.localConfiguration?.uri?.scheme == NEARBY_SCHEME)
            return app.nearby.source(mediaItem)
        if (mediaItem.localConfiguration?.uri?.scheme != STREAM_SCHEME)
            return local.createMediaSource(mediaItem)
        val session = app.streams.sessions[mediaItem.mediaId]
        return if (session != null && !session.media.fromPc) fromSession(session, mediaItem)
        else OnlineSource(app, mediaItem) { fromSession(it, mediaItem) }
    }

    private fun fromSession(session: StreamSession, mediaItem: MediaItem): MediaSource {
        fun source(index: Int): MediaSource {
            val track = session.plan.tracks[index]
            return if (track.stream?.type != StreamType.DIRECT) adaptiveSource(app, mediaItem, track)
            else ProgressiveMediaSource.Factory { StreamDataSource(session, index) }
                .createMediaSource(mediaItem)
        }
        val main = source(0)
        return when {
            session.plan.sound != null -> MergingMediaSource(true, true, main, source(1))
            session.media.kind == Kind.AUDIO && session.plan.primary.video ->
                FilteringMediaSource(main, C.TRACK_TYPE_AUDIO)
            else -> main
        }
    }
}

private class StreamDataSource(private val session: StreamSession, private val index: Int) :
    BaseDataSource(true) {
    private var uri: Uri? = null
    private var block: ByteBlock? = null
    private var cursor = 0L
    private var end = 0L

    override fun getUri() = uri

    override fun open(dataSpec: DataSpec): Long {
        transferInitializing(dataSpec)
        cursor = dataSpec.position
        val first = load()
        block = first
        end =
            if (dataSpec.length == C.LENGTH_UNSET.toLong()) first.total
            else minOf(first.total, cursor + dataSpec.length)
        if (cursor > end) throw IOException("Position beyond end of stream")
        uri = dataSpec.uri
        transferStarted(dataSpec)
        return end - cursor
    }

    private fun load(): ByteBlock {
        // ExoPlayer interrupts its loader on seek/close. The request belongs to the shared
        // session, so a pending transfer can finish that range without re-fetching its prefix.
        val position = cursor
        val task = FutureTask { session.read(index, position) }
        streamReads.execute(task)
        return try {
            task.get()
        } catch (_: InterruptedException) {
            throw InterruptedIOException()
        } catch (e: ExecutionException) {
            throw e.cause as? IOException ?: IOException("Flux inaccessible.")
        }
    }

    override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
        if (length == 0) return 0
        if (cursor >= end) return C.RESULT_END_OF_INPUT
        val current = block?.takeIf { cursor < it.end } ?: load().also { block = it }
        val count = minOf(length.toLong(), minOf(current.end, end) - cursor).toInt()
        if (count <= 0) throw IOException("Unexpected end of stream")
        val from = (cursor - current.start).toInt()
        current.data.copyInto(buffer, offset, from, from + count)
        cursor += count
        bytesTransferred(count)
        return count
    }

    override fun close() {
        block = null
        if (uri != null) {
            uri = null
            transferEnded()
        }
    }
}
