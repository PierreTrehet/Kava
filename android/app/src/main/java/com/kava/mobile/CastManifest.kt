package com.kava.mobile

import android.net.Network
import java.net.URI
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import okhttp3.Dns
import okhttp3.OkHttpClient
import okhttp3.Request

private const val UNREADABLE =
    "Manifeste public incompatible. Essaie une copie locale en MP4 ou MP3."
private const val PROTECTED = "Cette diffusion n’est pas disponible pour les contenus protégés."
private const val LIVE = "Le direct est en cours. Réessaie avec une vidéo à la demande."
private const val MAX_MANIFEST = 2L * 1024 * 1024
private val variant = Regex("(?:^|[,:\\s])URI=\"([^\"]+)\"")
private val dashRoot = Regex("""<(?:[\w.-]+:)?MPD[\s>]""")
private val dashProtection =
    Regex("""<(?:[\w.-]+:)?ContentProtection(?:\s|/?>)""", RegexOption.IGNORE_CASE)
private val dynamic = Regex("""\btype\s*=\s*["']dynamic["']""", RegexOption.IGNORE_CASE)

/**
 * Validate public VOD manifests before giving them to a different player. No segment, content key,
 * cookie or extractor header is requested.
 */
internal fun inspectCastManifest(url: String, read: (String) -> String) {
    val done = mutableSetOf<String>()
    val visiting = mutableSetOf<String>()
    var remaining = 5 * 1024 * 1024
    fun visit(link: String, depth: Int) {
        if (link in done) return
        if (
            depth > 4 ||
                done.size + visiting.size >= 24 ||
                !visiting.add(link) ||
                castPublicUrl(link) != link
        )
            throw KavaError(UNREADABLE)
        val uri = URI(link)
        val format = uri.path.substringAfterLast('.').lowercase()
        if (format !in setOf("m3u8", "mpd")) throw KavaError(UNREADABLE)
        val text = read(link).removePrefix("\uFEFF").trim()
        remaining -= text.length
        if (remaining < 0 || text.length > MAX_MANIFEST) throw KavaError(UNREADABLE)
        if (format == "mpd") {
            if (!dashRoot.containsMatchIn(text) || "<!DOCTYPE" in text || "<!ENTITY" in text)
                throw KavaError(UNREADABLE)
            if (dashProtection.containsMatchIn(text)) throw KavaError(PROTECTED)
            if (dynamic.containsMatchIn(text)) throw KavaError(LIVE)
        } else {
            val lines = text.lineSequence().map(String::trim)
            if (lines.firstOrNull() != "#EXTM3U") throw KavaError(UNREADABLE)
            val children = mutableSetOf<String>()
            var stream = false
            var ended = false
            var media = false
            for (line in lines) {
                when {
                    line.startsWith("#EXT-X-SESSION-KEY:") ||
                        line.startsWith("#EXT-X-KEY:") && line != "#EXT-X-KEY:METHOD=NONE" ->
                        throw KavaError(PROTECTED)
                    line.startsWith("#EXT-X-STREAM-INF:") -> stream = true
                    line.startsWith("#EXT-X-MEDIA:") ||
                        line.startsWith("#EXT-X-I-FRAME-STREAM-INF:") ->
                        variant.find(line)?.let { children.add(it.groupValues[1]) }
                    line == "#EXT-X-ENDLIST" -> ended = true
                    line.startsWith("#EXTINF:") -> media = true
                    stream && line.isNotEmpty() && !line.startsWith('#') -> {
                        children.add(line)
                        stream = false
                    }
                }
                if (children.size > 24) throw KavaError(UNREADABLE)
            }
            if (stream || media && children.isNotEmpty()) throw KavaError(UNREADABLE)
            if (children.isEmpty() && !ended) throw KavaError(LIVE)
            if (children.isEmpty() && !media) throw KavaError(UNREADABLE)
            for (child in children) {
                val resolved =
                    runCatching { uri.resolve(child).toString() }.getOrNull()
                        ?: throw KavaError(UNREADABLE)
                visit(resolved, depth + 1)
            }
        }
        visiting.remove(link)
        done.add(link)
    }
    visit(url, 0)
}

internal suspend fun Network.checkCastManifest(url: String) {
    val job = currentCoroutineContext()
    val client =
        OkHttpClient.Builder()
            .socketFactory(socketFactory)
            .dns(
                object : Dns {
                    override fun lookup(hostname: String) =
                        getAllByName(hostname).filterNot { address ->
                            address.isLinkLocalAddress ||
                                address.isSiteLocalAddress ||
                                address.isLoopbackAddress ||
                                address.isMulticastAddress ||
                                address.isAnyLocalAddress ||
                                address.address.size == 16 &&
                                    address.address[0].toInt() and 0xfe == 0xfc
                        }
                }
            )
            .followRedirects(false)
            .retryOnConnectionFailure(false)
            .callTimeout(5, TimeUnit.SECONDS)
            .build()
    inspectCastManifest(url) { child ->
        job.ensureActive()
        val request = Request.Builder().url(child).build()
        client.newCall(request).execute().use { response ->
            if (!response.isSuccessful) throw KavaError(UNREADABLE)
            val source = response.body?.source() ?: throw KavaError(UNREADABLE)
            if (source.request(MAX_MANIFEST + 1)) throw KavaError(UNREADABLE)
            source.readUtf8()
        }
    }
}
