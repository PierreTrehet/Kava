@file:androidx.annotation.OptIn(androidx.media3.common.util.UnstableApi::class)

package com.kava.mobile

import android.os.Handler
import android.os.Looper
import androidx.core.net.toUri
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.StreamKey
import androidx.media3.common.Timeline
import androidx.media3.datasource.DataSpec
import androidx.media3.datasource.DefaultHttpDataSource
import androidx.media3.datasource.ResolvingDataSource
import androidx.media3.datasource.TransferListener
import androidx.media3.exoplayer.dash.DashMediaSource
import androidx.media3.exoplayer.dash.manifest.DashManifest
import androidx.media3.exoplayer.dash.manifest.DashManifestParser
import androidx.media3.exoplayer.hls.HlsMediaSource
import androidx.media3.exoplayer.hls.playlist.DefaultHlsPlaylistParserFactory
import androidx.media3.exoplayer.hls.playlist.HlsMediaPlaylist
import androidx.media3.exoplayer.hls.playlist.HlsMultivariantPlaylist
import androidx.media3.exoplayer.hls.playlist.HlsPlaylist
import androidx.media3.exoplayer.hls.playlist.HlsPlaylistParserFactory
import androidx.media3.exoplayer.source.CompositeMediaSource
import androidx.media3.exoplayer.source.MediaPeriod
import androidx.media3.exoplayer.source.MediaSource
import androidx.media3.exoplayer.upstream.Allocator
import androidx.media3.exoplayer.upstream.ParsingLoadable
import java.io.IOException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

/**
 * Resolve at preparation time. Enqueuing a long playlist must not analyze 500 URLs or expose signed
 * links in the notification/session. ExoPlayer calls the child methods on its own looper.
 */
internal class OnlineSource(
    private val app: Kava,
    private val item: MediaItem,
    private val build: (StreamSession) -> MediaSource,
) : CompositeMediaSource<Int>() {
    private var job: Job? = null
    private var child: MediaSource? = null
    private var problem: IOException? = null
    private var generation = 0

    override fun getMediaItem() = item

    override fun prepareSourceInternal(mediaTransferListener: TransferListener?) {
        super.prepareSourceInternal(mediaTransferListener)
        val callback = Handler(requireNotNull(Looper.myLooper()))
        val token = ++generation
        problem = null
        job =
            app.scope.launch {
                try {
                    val session = app.streams.open(item.mediaId)
                    callback.post {
                        if (generation == token) {
                            try {
                                val source = build(session)
                                child = source
                                prepareChildSource(0, source)
                            } catch (_: Exception) {
                                problem =
                                    StreamIssue("Ce flux n’est pas compatible avec le lecteur.")
                            }
                        }
                    }
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    callback.post {
                        if (generation == token) problem = StreamIssue(e.userMessage())
                    }
                }
            }
    }

    override fun maybeThrowSourceInfoRefreshError() {
        problem?.let { throw it }
        super.maybeThrowSourceInfoRefreshError()
    }

    override fun onChildSourceInfoRefreshed(id: Int, source: MediaSource, timeline: Timeline) {
        if (source === child) refreshSourceInfo(timeline)
    }

    override fun createPeriod(
        id: MediaSource.MediaPeriodId,
        allocator: Allocator,
        startPositionUs: Long,
    ): MediaPeriod = requireNotNull(child).createPeriod(id, allocator, startPositionUs)

    override fun releasePeriod(mediaPeriod: MediaPeriod) {
        child?.releasePeriod(mediaPeriod)
    }

    override fun releaseSourceInternal() {
        generation++
        job?.cancel()
        job = null
        super.releaseSourceInternal()
        child = null
    }
}

private const val PROTECTED = "Cette piste est protégée."
private const val LIVE = "Le direct est encore en cours. Attends la rediffusion."

/** Media3 must reject encrypted and live manifests before requesting any content key. */
private class OnDemandHls : HlsPlaylistParserFactory {
    private val delegate = DefaultHlsPlaylistParserFactory()

    override fun createPlaylistParser() = checked(delegate.createPlaylistParser())

    override fun createPlaylistParser(
        multivariantPlaylist: HlsMultivariantPlaylist,
        previousMediaPlaylist: HlsMediaPlaylist?,
    ) = checked(delegate.createPlaylistParser(multivariantPlaylist, previousMediaPlaylist))

    private fun checked(parser: ParsingLoadable.Parser<HlsPlaylist>) =
        ParsingLoadable.Parser<HlsPlaylist> { uri, input ->
            val playlist = parser.parse(uri, input)
            if (playlist is HlsMultivariantPlaylist && playlist.sessionKeyDrmInitData.isNotEmpty())
                throw StreamIssue(PROTECTED)
            if (playlist is HlsMediaPlaylist) {
                if (!playlist.hasEndTag) throw StreamIssue(LIVE)
                if (
                    playlist.protectionSchemes != null ||
                        playlist.segments.any {
                            it.fullSegmentEncryptionKeyUri != null || it.drmInitData != null
                        }
                )
                    throw StreamIssue(PROTECTED)
            }
            playlist
        }
}

private fun DashManifest.selected(track: Track): DashManifest {
    if (dynamic) throw StreamIssue(LIVE)
    val keys = mutableListOf<StreamKey>()
    for (period in 0 until periodCount) {
        val sets = getPeriod(period).adaptationSets
        for ((group, set) in sets.withIndex()) {
            if (set.representations.any { it.format.drmInitData != null })
                throw StreamIssue(PROTECTED)
            if (set.type == C.TRACK_TYPE_VIDEO && !track.video) continue
            if (set.type == C.TRACK_TYPE_AUDIO && !track.audio) continue
            val byId =
                set.representations.indexOfFirst {
                    it.format.id == track.id || it.format.id == track.id.removePrefix("dash-")
                }
            for ((index, rep) in set.representations.withIndex()) {
                val select =
                    when {
                        byId >= 0 -> index == byId
                        set.type == C.TRACK_TYPE_VIDEO && track.height > 0 ->
                            rep.format.height == track.height
                        set.type == C.TRACK_TYPE_AUDIO && track.language.isNotBlank() ->
                            rep.format.language.isNullOrBlank() ||
                                rep.format.language == track.language
                        else -> true
                    }
                if (select) keys += StreamKey(period, group, index)
            }
        }
    }
    if (keys.isEmpty()) throw StreamIssue("La piste a changé. Choisis une autre qualité.")
    return copy(keys)
}

internal fun adaptiveSource(app: Kava, item: MediaItem, track: Track): MediaSource {
    val endpoint = requireNotNull(track.stream)
    val http =
        DefaultHttpDataSource.Factory()
            .setDefaultRequestProperties(endpoint.headers)
            .setAllowCrossProtocolRedirects(false)
    val factory =
        ResolvingDataSource.Factory(http) { spec: DataSpec ->
            if (!app.transfers.permittedNetwork()) throw StreamIssue(Transfers.NETWORK_PAUSE)
            val uri = if (spec.uri.scheme == STREAM_SCHEME) endpoint.url.toUri() else spec.uri
            if ((uri.scheme != "https" && uri.host != "127.0.0.1") || uri.userInfo != null)
                throw StreamIssue("Adresse du flux non autorisée.")
            spec.withUri(uri)
        }
    return when (endpoint.type) {
        StreamType.HLS ->
            HlsMediaSource.Factory(factory)
                .setPlaylistParserFactory(OnDemandHls())
                .createMediaSource(item)
        StreamType.DASH ->
            DashMediaSource.Factory(factory)
                .setManifestParser { uri, input ->
                    DashManifestParser().parse(uri, input).selected(track)
                }
                .createMediaSource(item)
        else -> error("Direct streams have their own range cache")
    }
}
