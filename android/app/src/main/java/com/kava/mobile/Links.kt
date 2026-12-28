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

    // A single shared story must never expand into the author's entire story tray.
    private val storyPath = Regex("/stories/([A-Za-z0-9_.]+)/[0-9]+/?")
    private val postPath = Regex("/(?:p|reel|tv)/[A-Za-z0-9_-]+/?")

    internal fun instagramOrigin(url: URI) =
        url.scheme.equals("https", true) &&
            url.host?.lowercase() in setOf("www.instagram.com", "instagram.com") &&
            url.rawUserInfo == null && url.port in setOf(-1, 443)

    private fun story(url: URI): Boolean {
        if (!instagramOrigin(url)) return false
        val user = storyPath.matchEntire(url.rawPath)?.groupValues?.get(1) ?: return false
        return user !in setOf("highlights", ".", "..")
    }

    fun instagramStory(link: String) = runCatching { story(URI(link)) }.getOrDefault(false)

    fun storyCollection(link: String): String? {
        if (!instagramStory(link)) return null
        return "https://www.instagram.com/stories/${URI(link).rawPath.split('/')[2]}/"
    }

    private val collectionPath = Regex("/stories/([A-Za-z0-9_.]+)/?")
    private val highlightPath = Regex("/stories/highlights/[0-9]+/?")
    private val storyCode = Regex("[A-Za-z0-9_-]{1,11}")

    fun instagramHighlight(link: String) = runCatching {
        val url = URI(link)
        instagramOrigin(url) && highlightPath.matches(url.rawPath)
    }.getOrDefault(false)

    // A highlight has only one public URL. Keep the selected ID in a local fragment so it
    // survives a restart. normalize() strips the fragment before any network request.
    internal fun highlightItem(link: String): String? {
        val code = link.substringAfter("#kava-story=", "")
        return code.takeIf { storyCode.matches(it) && instagramHighlight(link) }
    }

    fun instagramCollection(link: String) = runCatching {
        val url = URI(link)
        val user = collectionPath.matchEntire(url.rawPath)?.groupValues?.get(1)
        instagramOrigin(url) && (highlightPath.matches(url.rawPath) ||
            user != null && user !in setOf("highlights", ".", ".."))
    }.getOrDefault(false)

    // yt-dlp exposes the base-64 shortcode, not the stable numeric story URL.
    // Never use a position for an expiring collection: the next item can take its place.
    internal fun storyLink(collection: String, code: String): String? {
        if (!instagramCollection(collection) || !storyCode.matches(code)) return null
        val base = normalize(collection) ?: return null
        if (instagramHighlight(base)) return "${base}#kava-story=$code"
        val alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"
        var id = 0L
        for (c in code) {
            val digit = alphabet.indexOf(c)
            if (digit < 0 || id > (Long.MAX_VALUE - digit) / 64L) return null
            id = id * 64 + digit
        }
        return if (id > 0) "$base$id/" else null
    }

    fun instagramMedia(link: String) =
        runCatching {
            val url = URI(link)
            story(url) || instagramCollection(link) || (instagramOrigin(url) && postPath.matches(url.rawPath))
        }.getOrDefault(false)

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

    /** Preserve repeated links for batch review. A single share may include ordinary prose. */
    internal fun batchText(text: String): String? {
        val tokens = pattern.findAll(text).take(2).count()
        if (tokens < 2) return null
        if ('\n' in text) return text
        return pattern.findAll(text).joinToString("\n") { token ->
            shared(token.value).singleOrNull() ?: token.value
        }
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
        if (story(url) || instagramCollection(text)) return "https://www.instagram.com${url.rawPath.trimEnd('/')}/"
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

    /** A library link must be usable after restart, without cookies, a CDN ticket or private paths. */
    fun stable(input: String): String? {
        val normalized = normalize(input) ?: return null
        val uri = URI(normalized)
        val host = uri.host.lowercase().trimEnd('.')
        if (uri.scheme.lowercase() != "https" || uri.port !in setOf(-1, 443) ||
            !host.contains('.') || host.any { it == ':' } ||
            host.all { it.isDigit() || it == '.' } ||
            listOf("local", "localhost", "internal", "localdomain", "googlevideo.com",
                "cdninstagram.com", "fbcdn.net", "twimg.com").any { host.onDomain(it) }) return null
        if (uri.path.contains(Regex("""(?i)(?:^|[/;])(?:token|signature|auth|session|secret|access[_-]key)[=/]""")) ||
            uri.path.any { it.isISOControl() } || uri.path.split('/').any { it.length > 200 }) return null
        val highlight = highlightItem(input)
        if (highlight != null) return "$normalized#kava-story=$highlight"
        val params = mutableListOf<String>()
        for (parameter in uri.rawQuery.orEmpty().split('&').filter { it.isNotBlank() }) {
            val key = parameter.substringBefore('=').lowercase()
            if (key.startsWith("utm_") || key in trackingKeys) continue
            if (key !in publicKeys) return null
            val raw = parameter.substringAfter('=', "")
            // Windows escapes ':' even for a track marker or a timestamp.
            // Never decode the whole query, a second escape, credentials or a nested URI.
            val value = raw.replace("%3A", ":", ignoreCase = true)
            if (!publicValue.matches(value) || value != raw && !publicMarker.matches(value)) return null
            params += parameter.substringBefore('=') + "=" + value
        }
        val path = normalized.substringBefore('#').substringBefore('?')
        return if (params.isEmpty()) path else path + "?" + params.joinToString("&")
    }

    private val trackingKeys = setOf("si", "feature", "fbclid", "igsh", "igshid", "gclid", "ref_src", "ref_url")
    private val publicKeys = setOf("id", "v", "list", "index", "t", "video", "video_id", "track",
        "item", "page", "p", "episode", "part", "season", "lang", "start", "end", "time_continue")
    private val publicValue = Regex("[A-Za-z0-9_.:-]{1,140}")
    private val publicMarker = Regex("""[a-zA-Z0-9]:[a-zA-Z0-9]|[0-9]+(?::[0-9]{1,2}){1,2}""")

    fun key(text: String): String {
        if (highlightItem(text) != null) return text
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
