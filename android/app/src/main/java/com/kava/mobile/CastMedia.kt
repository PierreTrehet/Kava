package com.kava.mobile

import android.content.res.AssetFileDescriptor
import android.net.Network
import android.net.Uri
import android.os.ParcelFileDescriptor
import android.os.SystemClock
import android.system.Os
import androidx.media3.common.MediaItem
import com.google.android.gms.cast.MediaInfo
import com.google.android.gms.cast.MediaLoadRequestData
import com.google.android.gms.cast.MediaMetadata
import com.google.android.gms.cast.MediaTrack
import java.io.Closeable
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.net.InetAddress
import java.net.URI
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

private const val SUBTITLE = 1L
private const val INCOMPATIBLE =
    "Format non pris en charge. Essaie une vidéo MP4 ou un fichier MP3."
private const val INACCESSIBLE =
    "Ce fichier est inaccessible. Vérifie sa présence et les droits de lecture."
private const val WEB_PAGE =
    "La TV a besoin d’un lien HTTPS direct et public. Essaie une copie hors connexion."

/** Refuse a known incompatible item before launching the TV or pausing the phone. */
internal fun castProblem(item: Media, plan: StreamPlan? = null): String? {
    val video = item.kind == Kind.VIDEO
    if (item.missing) return INACCESSIBLE
    if (item.fromPc && item.onlineOnly) return "Ce lien du PC est réservé à la lecture sur le téléphone."
    if (item.availableLocally || item.uri?.startsWith("$NEARBY_SCHEME:") == true) {
        val mime = castMime(item.format, video) ?: return INCOMPATIBLE
        return INCOMPATIBLE.takeIf { mime.startsWith("application/") }
    }
    val url = castPublicUrl(item.url) ?: return WEB_PAGE
    val mime = castMime(URI(url).path.substringAfterLast('.'), video) ?: return INCOMPATIBLE
    if (!video && (item.sourceHeight > 0 || plan?.primary?.video == true))
        return "Ce lien inclut une vidéo. Utilise une copie audio pour l’écouter sur la TV."
    if (plan?.sound != null && !mime.startsWith("application/"))
        return "Cette lecture utilise deux pistes séparées. Enregistre une copie avant de diffuser."
    return null
}

internal class CastNetwork(
    val wifi: Network,
    val local: InetAddress,
    val receiver: InetAddress,
    val prefix: Int = 0,
) {
    fun relay(media: CastResource?, captions: CastResource?) =
        CastRelay(local, receiver, media, captions)
}

/** Only an initial refusal can lead to a request for a separate phone relay. */
internal class CastDirectUnavailable : Exception()

/** No Room ID, file path, pairing credentials or artwork URL is sent to the receiver. */
internal class CastMedia(
    private val item: Media,
    private val external: String?,
    private val mime: String,
    private val relay: CastRelay?,
    private val language: String?,
    val direct: CastDirectSession? = null,
) : Closeable {
    val loadId = UUID.randomUUID().toString()
    val shared = relay != null || direct != null
    val fromPc = item.uri?.startsWith("$NEARBY_SCHEME:") == true

    fun request(now: CastPlayback, rate: Float, discreet: Boolean): MediaLoadRequestData {
        val video = item.kind == Kind.VIDEO
        val metadata =
            MediaMetadata(
                if (video) MediaMetadata.MEDIA_TYPE_MOVIE else MediaMetadata.MEDIA_TYPE_MUSIC_TRACK
            )
        val title = if (discreet) "" else item.title.nearbyPublicText(200)
        metadata.putString(MediaMetadata.KEY_TITLE, title.ifBlank { "Kava" })
        if (!discreet && !video) {
            val artist = item.performer.nearbyPublicText(120)
            if (artist.isNotBlank()) metadata.putString(MediaMetadata.KEY_ARTIST, artist)
        }
        val info =
            MediaInfo.Builder(loadId)
                .setContentUrl(direct?.url ?: external ?: requireNotNull(relay?.mediaUrl))
                .setStreamType(MediaInfo.STREAM_TYPE_BUFFERED)
                .setContentType(mime)
                .setMetadata(metadata)
        if (item.seconds in 1..31_536_000) info.setStreamDuration(item.seconds * 1000)
        val request =
            MediaLoadRequestData.Builder()
                .setAutoplay(now.playWhenReady)
                .setCurrentTime(now.position)
                .setPlaybackRate(rate.toDouble().coerceIn(.5, 2.0))
        relay?.captionUrl?.let { url ->
            val track =
                MediaTrack.Builder(SUBTITLE, MediaTrack.TYPE_TEXT)
                    .setContentId(url)
                    .setContentType("text/vtt")
                    .setSubtype(MediaTrack.SUBTYPE_SUBTITLES)
                    .setName("Sous-titres Kava")
                    .setLanguage(language.orEmpty().ifBlank { "und" })
                    .build()
            info.setMediaTracks(listOf(track))
            request.setActiveTrackIds(longArrayOf(SUBTITLE))
        }
        return request.setMediaInfo(info.build()).build()
    }

    override fun close() {
        direct?.close()
        relay?.close()
    }
}

private fun Kava.descriptor(uri: Uri): AssetFileDescriptor =
    if (uri.scheme == "content")
        contentResolver.openAssetFileDescriptor(uri, "r") ?: throw IOException()
    else {
        val file = File(requireNotNull(uri.path)).canonicalFile
        if (!file.isFile || file.startsWith(dataDir.canonicalFile)) throw IOException()
        AssetFileDescriptor(
            ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY),
            0L,
            file.length(),
        )
    }

internal fun Kava.castFileSource(item: Media, uri: Uri): CastResource {
    if (!item.availableLocally || item.uri != uri.toString()) throw KavaError(INACCESSIBLE)
    val mime =
        castMime(item.format, item.kind == Kind.VIDEO)?.takeUnless { it.startsWith("application/") }
            ?: throw KavaError(INCOMPATIBLE)
    val size = descriptor(uri).use { it.length }
    if (size <= 0 || item.size > 0 && size != item.size) throw KavaError(INACCESSIBLE)
    return CastResource(size, mime) { start, end ->
        val asset = descriptor(uri)
        if (asset.length != size) {
            asset.close()
            throw IOException()
        }
        object : InputStream() {
            private var cursor = start

            override fun read(): Int {
                val byte = ByteArray(1)
                return if (read(byte) < 0) -1 else byte[0].toInt() and 255
            }

            override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
                if (length == 0) return 0
                if (cursor > end) return -1
                val limit = minOf(length.toLong(), end - cursor + 1).toInt()
                val read =
                    Os.pread(
                        asset.fileDescriptor,
                        buffer,
                        offset,
                        limit,
                        asset.startOffset + cursor,
                    )
                if (read <= 0) return -1
                cursor += read
                return read
            }

            override fun close() = asset.close()
        }
    }
}

private fun Kava.pcResource(item: Media, uri: Uri): CastResource {
    if (item.uri != uri.toString()) throw KavaError(INACCESSIBLE)
    val mime =
        castMime(item.format, item.kind == Kind.VIDEO)?.takeUnless { it.startsWith("application/") }
            ?: throw KavaError(INCOMPATIBLE)
    val size =
        nearby.openRange(uri, 0, 0).let { range ->
            range.input.close()
            range.total
        }
    return CastResource(size, mime) { start, end -> nearby.openRange(uri, start, end).input }
}

internal suspend fun Kava.prepareCast(
    selected: MediaItem,
    link: CastNetwork,
    subtitles: CastCaptions?,
    direct: CastDirectSelection? = null,
): CastMedia {
    val uri = selected.localConfiguration?.uri ?: throw KavaError(INACCESSIBLE)
    val id = selected.mediaId
    val session = streams.sessions[id]
    val item =
        when (uri.scheme) {
            NEARBY_SCHEME -> nearby.media.value.firstOrNull { it.id == id }
            STREAM_SCHEME -> session?.media ?: catalog.get(id)
            "file",
            "content" -> catalog.get(id)
            else -> null
        } ?: throw KavaError(INACCESSIBLE)
    castProblem(item, session?.plan)?.let { throw KavaError(it) }
    if (
        direct != null &&
            (!direct.matches(id, uri.toString()) || !CastDirectSelection.supports(item))
    )
        throw KavaError(INACCESSIBLE)
    if (uri.scheme == STREAM_SCHEME && !transfers.permittedNetwork())
        throw KavaError(Transfers.NETWORK_PAUSE)
    // withContext can discard a result when a seek cancels the load. Retain ownership until
    // delivery.
    var pending: CastRelay? = null
    var pc: CastDirectSession? = null
    try {
        val result =
            withContext(Dispatchers.IO) {
                val captions = subtitles?.let { castSubtitles(it, item) }
                if (direct != null) {
                    val expected = castMime(item.format, true) ?: throw KavaError(INCOMPATIBLE)
                    val lease =
                        try {
                            nearby.beginCast(uri, link.receiver)
                        } catch (error: CancellationException) {
                            throw error
                        } catch (_: Exception) {
                            null
                        } ?: throw CastDirectUnavailable()
                    val access = CastDirectSession(lease, scope, SystemClock::elapsedRealtime)
                    pc = access
                    if (
                        !castDirectEndpoint(
                            access.url,
                            lease.mime,
                            expected,
                            link.local,
                            link.receiver,
                            link.prefix,
                        )
                    )
                        throw CastDirectUnavailable()
                    // The PC never gets the phone's private caption document. The phone serves text
                    // only.
                    if (captions != null) pending = link.relay(null, captions)
                    return@withContext CastMedia(
                        item,
                        null,
                        expected,
                        pending,
                        subtitles?.language,
                        access,
                    )
                }
                val source =
                    when (uri.scheme) {
                        NEARBY_SCHEME -> pcResource(item, uri)
                        STREAM_SCHEME -> null
                        else -> castFileSource(item, uri)
                    }
                val external =
                    if (source == null) castPublicUrl(item.url) ?: throw KavaError(WEB_PAGE)
                    else null
                val mime =
                    source?.mime
                        ?: castMime(
                            URI(requireNotNull(external)).path.substringAfterLast('.'),
                            item.kind == Kind.VIDEO,
                        )
                        ?: throw KavaError(INCOMPATIBLE)
                if (external != null && mime.startsWith("application/"))
                    link.wifi.checkCastManifest(external)
                if (source != null || captions != null) pending = link.relay(source, captions)
                CastMedia(item, external, mime, pending, subtitles?.language)
            }
        pending = null
        pc = null
        return result
    } finally {
        pc?.close()
        pending?.close()
    }
}
