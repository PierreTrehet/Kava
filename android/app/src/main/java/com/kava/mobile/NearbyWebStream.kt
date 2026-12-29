package com.kava.mobile

import java.net.URI
import org.json.JSONObject

/** A shared page is a durable public address, never a direct stream ticket or a local path. */
internal fun Links.streamPage(input: String): String? {
    val raw = input.trim()
    if (raw.length > 2048 || '#' in raw && highlightItem(raw) == null) return null
    val page = stable(raw) ?: return null
    val uri = URI(page)
    if (uri.toASCIIString().length > 2048 || numericHost.matches(uri.host.trimEnd('.')) ||
        uri.rawPath.contains("%2f", ignoreCase = true) ||
        uri.path.contains(nestedEscape) ||
        uri.path.split('/', ';', '=').any { it.lowercase() in privateSegments }) return null
    return page
}

// URI accepts mixed hexadecimal/numeric host components that URL clients
// may later interpret as an IP address.
private val numericHost = Regex("""(?i)(?:0x[0-9a-f]+|[0-9]+)(?:\.(?:0x[0-9a-f]+|[0-9]+))*""")
private val nestedEscape = Regex("(?i)%[a-f0-9]{2}")
private val privateSegments = setOf(
    "signature", "token", "session", "auth", "secret", "access-key", "access_key",
    "expire", "expires", "private", "access_token",
)

private val playerCode = Regex("[A-Za-z0-9_.-]{1,120}")

// This is a playback grant. Do not promote it to the separate receivable link.
internal fun JSONObject.playablePage(size: Long, format: String): NearbyPhonePage? {
    if (opt("streaming") != true || opt("stream") != false || size != 0L || format.isNotEmpty()) return null
    val page = optJSONObject("webStream") ?: return null
    val url = Links.streamPage(page.opt("url") as? String ?: return null) ?: return null
    val part = if (page.isNull("part")) null else {
        val n = page.opt("part")
        if (n !is Int && n !is Long) return null
        (n as Number).toLong().takeIf { it in 1..1_000_000 }?.toInt() ?: return null
    }
    val id = if (page.isNull("videoId")) null else {
        val code = page.opt("videoId") as? String ?: return null
        if (!playerCode.matches(code) || code.startsWith("kava-html5-") && !code.isHtml5Key) return null
        code
    }
    if (part != null && id == null) return null
    if (part == null && Links.source(url) == "YouTube" && URI(url).path.trimEnd('/') == "/playlist") return null
    return NearbyPhonePage(url, part, id)
}
