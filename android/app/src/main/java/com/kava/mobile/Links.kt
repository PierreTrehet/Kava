package com.kava.mobile

import java.net.URI
import java.text.Normalizer
import java.util.Locale

private fun String.onDomain(host: String) = this == host || endsWith(".$host")

private fun String.isYouTube() = onDomain("youtube.com") || this == "youtu.be"

object Links {
    const val MAX_BATCH = 50
    private val pattern = Regex("""(?i)https?://[^\s<>"«»]+""")
    internal val videoId = Regex("[A-Za-z0-9_-]{11}")

    /** Only an individual YouTube video can be replayed or opened in the official player. */
    fun youTubeId(input: String): String? {
        val uri = URI(normalize(input) ?: return null)
        if (uri.port != -1) return null
        val params = uri.rawQuery.orEmpty().split('&')
        if (params.any { it.substringBefore('=') == "list" }) return null
        val path = uri.rawPath.trimEnd('/')
        val id =
            when (uri.host.lowercase()) {
                "youtu.be" -> path.removePrefix("/")
                "youtube.com",
                "www.youtube.com",
                "m.youtube.com",
                "music.youtube.com" ->
                    when {
                        path == "/watch" -> params.singleOrNull { it.startsWith("v=") }?.drop(2)
                        path.substringBeforeLast('/') in listOf("/shorts", "/embed", "/live") ->
                            path.substringAfterLast('/')
                        else -> null
                    }
                else -> null
            }
        return id?.takeIf(videoId::matches)
    }

    /** Ignore prose surrounding shares. Never turn a non-HTTP intent into a command. */
    fun shared(text: String): List<String> =
        pattern
            .findAll(text.take(512 * 1024))
            .mapNotNull {
                val link = it.value.trimEnd('.', ',', ';', '!', '…')
                val excess =
                    (link.count { c -> c == ')' } - link.count { c -> c == '(' }).coerceAtLeast(0)
                normalize(link.dropLast(minOf(excess, link.takeLastWhile { c -> c == ')' }.length)))
            }
            .distinctBy(::key)
            .take(MAX_BATCH + 1)
            .toList()

    fun normalize(input: String): String? {
        val text = input.trim()
        if (text.length > 8192 || text.any { it.isISOControl() }) return null
        val url = runCatching { URI(text) }.getOrNull() ?: return null
        val host = url.host?.lowercase() ?: return null
        if (
            url.scheme?.lowercase() !in listOf("https", "http") ||
                url.rawUserInfo != null ||
                url.port !in -1..65535 ||
                url.port == 0
        )
            return null
        val parts = url.rawQuery.orEmpty().split('&')
        val single =
            (host == "youtu.be" && url.path.length > 1) ||
                (url.path == "/watch" && parts.any { it.startsWith("v=") && it.length > 2 })
        if (
            single &&
                host.isYouTube() &&
                parts.any { it.startsWith("list=RD") || it.substringBefore('=') == "start_radio" }
        ) {
            val query =
                parts
                    .filterNot { it.substringBefore('=') in listOf("list", "index", "start_radio") }
                    .joinToString("&")
            return text.substringBefore('?') +
                (if (query.isEmpty()) "" else "?$query") +
                (url.rawFragment?.let { "#$it" } ?: "")
        }
        return text
    }

    fun key(text: String): String {
        val url = runCatching { URI(text) }.getOrNull() ?: return text
        val host = url.host?.lowercase() ?: return text
        if (host.isYouTube()) {
            val id =
                when {
                    host == "youtu.be" -> url.path.drop(1).substringBefore('/')
                    url.path == "/watch" ->
                        url.rawQuery.orEmpty().split('&').find { it.startsWith("v=") }?.drop(2)
                    url.path.substringAfter('/').substringBefore('/') in
                        listOf("embed", "shorts", "live") -> url.path.split('/').getOrNull(2)
                    else -> null
                }
            if (!id.isNullOrBlank()) return "youtube:$id"
        }
        return text.substringBefore('#')
    }

    // Different YouTube share links for one playlist may contain different video IDs.
    fun collectionKey(text: String): String {
        val url = URI(text)
        if (url.host?.lowercase()?.isYouTube() == true) {
            val id =
                url.rawQuery.orEmpty().split('&').firstOrNull { it.startsWith("list=") }?.drop(5)
            if (!id.isNullOrBlank()) return "youtube:list:$id"
        }
        return text.substringBefore('#')
    }

    fun source(text: String): String {
        val host =
            runCatching { URI(text).host?.lowercase() }.getOrNull()?.removePrefix("www.")
                ?: return "Local"
        return when {
            host.isYouTube() -> "YouTube"
            host.onDomain("soundcloud.com") -> "SoundCloud"
            host.onDomain("instagram.com") -> "Instagram"
            host.onDomain("twitter.com") || host.onDomain("x.com") -> "X"
            host.onDomain("tiktok.com") -> "TikTok"
            host.onDomain("twitch.tv") -> "Twitch"
            host.onDomain("vimeo.com") -> "Vimeo"
            host.onDomain("facebook.com") || host == "fb.watch" -> "Facebook"
            else -> host
        }
    }
}

private val combiningMarks = Regex("""\p{Mn}+""")

fun String.searchKey(): String =
    Normalizer.normalize(lowercase(Locale.ROOT), Normalizer.Form.NFD)
        .replace(combiningMarks, "")
        .replace("œ", "oe")
        .replace("æ", "ae")

fun safeName(input: String, maxBytes: Int = 175): String {
    val clean =
        input
            .replace(Regex("""[\p{Cc}\p{Cf}\\/:*?"<>|]+"""), " ")
            .replace(Regex("""\s+"""), " ")
            .trim { it == '.' || it.isWhitespace() }
    val result = StringBuilder()
    var bytes = 0
    for (code in clean.codePoints().iterator()) {
        bytes +=
            when {
                code < 128 -> 1
                code < 2048 -> 2
                code <= 65535 -> 3
                else -> 4
            }
        if (bytes > maxBytes) break
        result.appendCodePoint(code)
    }
    return result.toString().trimEnd(' ', '.')
}

fun duration(seconds: Long): String {
    val s = seconds.coerceAtLeast(0)
    return if (s >= 3600) String.format(Locale.ROOT, "%d:%02d:%02d", s / 3600, s / 60 % 60, s % 60)
    else String.format(Locale.ROOT, "%d:%02d", s / 60, s % 60)
}

fun fileSize(bytes: Long): String =
    when {
        bytes < 1024 -> "$bytes o"
        bytes < 1024 * 1024 -> "${bytes / 1024} Ko"
        bytes < 1024 * 1024 * 1024 -> String.format(Locale.FRENCH, "%.1f Mo", bytes / 1048576.0)
        else -> String.format(Locale.FRENCH, "%.2f Go", bytes / 1073741824.0)
    }
