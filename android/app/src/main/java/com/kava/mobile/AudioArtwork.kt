@file:androidx.annotation.OptIn(androidx.media3.common.util.UnstableApi::class)

package com.kava.mobile

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import androidx.media3.extractor.metadata.id3.CommentFrame
import androidx.media3.extractor.metadata.id3.Id3Decoder
import androidx.media3.extractor.metadata.id3.TextInformationFrame
import androidx.media3.extractor.metadata.id3.UrlLinkFrame
import java.io.DataInputStream
import java.io.EOFException
import java.io.InputStream
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.shareIn
import okhttp3.OkHttpClient
import okhttp3.Request

private const val MAX_TAG_BYTES = 1024 * 1024
private const val MAX_IMAGE_BYTES = 2 * 1024 * 1024

/** One callback shared by visible rows that are still missing a public cover. */
internal fun coverNetworks(app: Kava) =
    callbackFlow<Pair<Network, NetworkCapabilities>?> {
            val manager = app.getSystemService(ConnectivityManager::class.java)
            val listener =
                object : ConnectivityManager.NetworkCallback() {
                    private var active: Network? = null

                    override fun onCapabilitiesChanged(
                        network: Network,
                        caps: NetworkCapabilities,
                    ) {
                        active = network
                        trySend(network to caps)
                    }

                    override fun onLost(network: Network) {
                        if (network == active) trySend(null)
                    }
                }
            trySend(null)
            try {
                manager.registerDefaultNetworkCallback(listener)
            } catch (_: RuntimeException) {
                close()
                return@callbackFlow
            }
            awaitClose { manager.unregisterNetworkCallback(listener) }
        }
        .combine(app.options) { state, options ->
            state?.let { (network, caps) ->
                if (
                    !caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) ||
                        options.unmetered &&
                            !caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED)
                )
                    null
                else network to caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)
            }
        }
        .distinctUntilChanged()
        .shareIn(
            app.scope,
            SharingStarted.WhileSubscribed(stopTimeoutMillis = 3000, replayExpirationMillis = 0),
            replay = 1,
        )

/** Old Kava MP3s contain yt-dlp's source URL in TXXX:purl and sometimes only a comment. */
internal fun mp3YouTubeId(input: InputStream): String? =
    try {
        readYouTubeTag(input)
    } catch (_: EOFException) {
        null
    }

private fun readYouTubeTag(input: InputStream): String? {
    val source = DataInputStream(input)
    val header = ByteArray(10)
    source.readFully(header)
    if (header.decodeToString(0, 3) != "ID3" || header[3].toInt() !in 3..4) return null
    var length = 0
    for (i in 6..9) {
        val b = header[i].toInt()
        if (b < 0) return null
        length = (length shl 7) or b
    }
    if (length !in 10..MAX_TAG_BYTES) return null
    // Never read the audio payload, even for a multi-hour recording.
    val tag = header.copyOf(length + header.size)
    source.readFully(tag, header.size, length)
    val decoder = Id3Decoder { _, a, b, c, d ->
        val name = "" + a.toChar() + b.toChar() + c.toChar() + d.toChar()
        name == "TXXX" || name == "COMM" || name == "WOAS" || name == "WXXX"
    }
    val frames = decoder.decode(tag, tag.size) ?: return null
    var comment: String? = null
    for (i in 0 until frames.length()) {
        val frame = frames[i]
        val text =
            when (frame) {
                is TextInformationFrame -> frame.values.firstOrNull()
                is CommentFrame -> frame.text
                is UrlLinkFrame -> frame.url
                else -> null
            } ?: continue
        val id = Links.youTubeId(text.trim()) ?: continue
        val key =
            when (frame) {
                is TextInformationFrame -> frame.description
                is UrlLinkFrame -> if (frame.id == "WOAS") "purl" else frame.description
                else -> "comment"
            }
        when (key?.trim()?.lowercase()) {
            "purl" -> return id
            "comment" -> comment = id
        }
    }
    return comment
}

internal fun youTubeCoverUrl(id: String): String {
    require(Links.videoId.matches(id))
    return "https://i.ytimg.com/vi/$id/hqdefault.jpg"
}

/** Only the public thumbnail endpoint. Never request a URL supplied by a local file. */
internal class YouTubeCovers(client: OkHttpClient) {
    private val http =
        client.newBuilder().followRedirects(false).callTimeout(7, TimeUnit.SECONDS).build()

    fun load(id: String): Bitmap? {
        val request = Request.Builder().url(youTubeCoverUrl(id)).build()
        return http.newCall(request).execute().use { response ->
            if (!response.isSuccessful) return null
            val body = response.body ?: return null
            if (body.contentType()?.type != "image" || body.contentLength() > MAX_IMAGE_BYTES)
                return null
            val stream = body.source()
            if (stream.request(MAX_IMAGE_BYTES + 1L)) return null
            val data = stream.readByteArray()
            val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            BitmapFactory.decodeByteArray(data, 0, data.size, bounds)
            if (bounds.outWidth !in 160..1920 || bounds.outHeight !in 90..1080) return null
            BitmapFactory.decodeByteArray(data, 0, data.size)
        }
    }
}
