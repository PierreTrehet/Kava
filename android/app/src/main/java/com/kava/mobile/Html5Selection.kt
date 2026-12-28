package com.kava.mobile

import java.net.URI
import java.net.URLDecoder
import org.json.JSONArray
import org.json.JSONObject

// HTML5MediaEmbed fabricates e.g. "post-2" from DOM order. Only the public page and this
// opaque key can leave the extractor. The shared Windows fixture defines the exact wire format.
private const val PLAYER_PREFIX = "kava-html5-v1-"
private val playerKey = Regex("$PLAYER_PREFIX[0-9a-f]{64}")
private val publicParameters =
    setOf("id", "v", "video", "video_id", "track", "item", "episode", "part", "season")
private val publicValue = Regex("[A-Za-z0-9_.:-]{1,140}")

internal val String.isHtml5Key: Boolean
    get() = playerKey.matches(this)

internal const val PLAYER_UNCLEAR =
    "Cette page ne permet pas de distinguer les lecteurs. Utilise le lien individuel du média."
internal const val PLAYER_CHANGED =
    "Ce lecteur a changé ou n’est plus disponible. Répare le lien pour choisir le bon titre."

private fun JSONObject.field(name: String) = (opt(name) as? String)?.trim().orEmpty()

private fun JSONObject.generic() =
    field("extractor").equals("generic", true) || field("extractor_key").equals("Generic", true)

internal fun JSONObject.isHtml5Player(parent: JSONObject? = null, position: Int = 0): Boolean {
    if (
        field("extractor").equals("html5", true) ||
            field("extractor_key").equals("HTML5MediaEmbed", true)
    )
        return true
    if (field("_type") in setOf("url", "url_transparent")) return false
    if (
        !generic() &&
            !(field("extractor").isEmpty() &&
                field("extractor_key").isEmpty() &&
                parent?.generic() == true)
    )
        return false
    val parentId = field("playlist_id").ifBlank { parent?.field("id").orEmpty() }
    val number = optInt("playlist_index").takeIf { it > 0 } ?: position
    return number > 0 && parentId.isNotBlank() && field("id") == "$parentId-$number"
}

// Match URL path resolution on Windows without collapsing distinct empty path segments.
private fun URI.playerPath(): String {
    val parts = rawPath.removePrefix("/").split('/')
    val path = mutableListOf<String>()
    for ((index, part) in parts.withIndex()) {
        when (part.replace("%2e", ".", ignoreCase = true)) {
            "." -> if (index == parts.lastIndex) path.add("")
            ".." -> {
                if (path.isNotEmpty()) path.removeAt(path.lastIndex)
                if (index == parts.lastIndex) path.add("")
            }
            else -> path.add(part)
        }
    }
    return path.joinToString("/", prefix = "/")
}

private fun playerTarget(address: String): String? {
    if (address.length > 8192 || address.any { it.isISOControl() }) return null
    val uri = runCatching { URI(URI(address).toASCIIString()) }.getOrNull() ?: return null
    val scheme = uri.scheme?.lowercase() ?: return null
    val defaultPort =
        when (scheme) {
            "https" -> 443
            "http" -> 80
            else -> return null
        }
    val host = uri.host?.lowercase()?.trimEnd('.')?.takeIf { it.isNotEmpty() } ?: return null
    if (uri.rawUserInfo != null || uri.port !in -1..65535 || uri.port == 0) return null
    val port = if (uri.port == -1 || uri.port == defaultPort) "" else ":${uri.port}"
    val parameters = sortedSetOf<String>()
    for (part in uri.rawQuery.orEmpty().split('&')) {
        val key = URLDecoder.decode(part.substringBefore('='), "UTF-8").lowercase()
        if (key !in publicParameters) continue
        val value = URLDecoder.decode(part.substringAfter('=', ""), "UTF-8")
        if (publicValue.matches(value)) parameters += "$key=$value"
    }
    val query = if (parameters.isEmpty()) "" else parameters.joinToString("&", "?")
    return "$scheme://$host$port${uri.playerPath()}$query"
}

internal fun JSONObject.html5Key(): String? {
    val formats = optJSONArray("formats")
    val manifests = mutableListOf<String>()
    val addresses = mutableListOf<String>()
    field("manifest_url").takeIf { it.isNotEmpty() }?.let(manifests::add)
    if (formats != null) {
        for (i in 0 until formats.length()) {
            val format = formats.optJSONObject(i) ?: continue
            format.field("manifest_url").takeIf { it.isNotEmpty() }?.let(manifests::add)
            format.field("url").takeIf { it.isNotEmpty() }?.let(addresses::add)
        }
    }
    val targets = manifests.ifEmpty { addresses }.ifEmpty { listOf(field("url")) }
    val canonical = targets.map { playerTarget(it) ?: return null }.toSortedSet().joinToString("\n")
    return PLAYER_PREFIX + canonical.encodeToByteArray().sha256()
}

/**
 * A manifest takes precedence in the portable key. An unrelated progressive fallback on the same
 * HTML element is therefore outside that key and must not win format selection.
 */
internal fun JSONObject.playerFormats(): List<JSONObject> {
    val raw = optJSONArray("formats")
    if (raw == null || raw.length() == 0) {
        val manifest = field("manifest_url")
        if (manifest.isNotEmpty()) {
            if (playerTarget(manifest) == null) return emptyList()
            return listOf(JSONObject(toString()).put("url", manifest))
        }
        return if (playerTarget(field("url")) == null) emptyList() else listOf(this)
    }
    val files = (0 until raw.length()).mapNotNull { raw.optJSONObject(it) }
    val adaptive =
        field("manifest_url").isNotEmpty() || files.any { it.field("manifest_url").isNotEmpty() }
    return files.filter { file ->
        playerTarget(file.field("url")) != null &&
            (!adaptive || playerTarget(file.field("manifest_url")) != null)
    }
}

/** A signed query may be the only visible difference between two players. Never guess. */
internal fun JSONObject.html5Players(start: Int = 1): Map<Int, String?> {
    val entries = optJSONArray("entries") ?: return emptyMap()
    val keys = mutableMapOf<Int, String?>()
    for (offset in 0 until entries.length()) {
        val child = entries.optJSONObject(offset) ?: continue
        if (child.isHtml5Player(this, start + offset)) keys[offset] = child.html5Key()
    }
    if (keys.size < 2) return keys
    val counts = keys.values.groupingBy { it }.eachCount()
    return keys.mapValues { (_, key) -> key.takeIf { counts[it] == 1 } }
}

internal fun Candidate.asPlayer(key: String, position: Int): Candidate =
    copy(
        sourcePart = key,
        playlistIndex = position,
        title = title.archiveText(400),
        creator = creator.archiveText(200),
        thumbnail = Links.stable(thumbnail).orEmpty(),
    )

/**
 * Exactly one player, kept in memory for the lifetime of a resolution. No stream URL belongs in
 * Room, an exception message, the command line, or an info file on disk.
 */
internal class SelectedPlayer(val preview: Preview, private val input: JSONObject) {
    fun stdin(): String = input.toString()
}

/** Scan line by line. Never keep the whole post or assume the first match is unique. */
internal class Html5Lookup(private val expected: Candidate) {
    private var found: SelectedPlayer? = null

    fun accept(entry: JSONObject) {
        if (!entry.isHtml5Player() || entry.html5Key() != expected.sourcePart) return
        if (found != null) throw KavaError(PLAYER_UNCLEAR)
        found = entry.verifiedPlayer(expected)
    }

    fun selected(): SelectedPlayer = found ?: throw KavaError(PLAYER_CHANGED)
}

private val selectedFields =
    setOf(
        "ext",
        "http_headers",
        "duration",
        "protocol",
        "vcodec",
        "acodec",
        "manifest_url",
        "extractor",
        "extractor_key",
        "width",
        "height",
        "language",
        "filesize",
        "abr",
        "tbr",
    )

/**
 * Use the exact extractor snapshot that established identity, never re-open the page on failure.
 */
private fun JSONObject.verifiedPlayer(expected: Candidate): SelectedPlayer {
    val key = expected.sourcePart
    val entry = this
    val position = optInt("playlist_index").coerceAtLeast(1)
    if (
        entry.optBoolean("is_live") ||
            entry.optBoolean("has_drm") ||
            entry.optString("availability") in setOf("private", "premium_only", "subscriber_only")
    )
        throw KavaError(PLAYER_CHANGED)

    // With --load-info-json, yt-dlp can automatically retry webpage_url after a failed transfer.
    // Allow only media fields. In particular no original_url, webpage_url, additional_urls,
    // entries, requested_downloads, filename, cookies or arbitrary metadata can trigger a fallback.
    val input = JSONObject()
    for (name in selectedFields) if (!entry.isNull(name)) input.put(name, entry.get(name))
    val formats = entry.playerFormats()
    if (formats.isEmpty()) throw KavaError(PLAYER_UNCLEAR)
    if ((entry.optJSONArray("formats")?.length() ?: 0) == 0) {
        input.put("url", formats.single().field("url"))
        input.put("format_id", entry.field("format_id").ifBlank { "direct" })
    } else input.put("formats", JSONArray(formats))
    val media = entry.toCandidate(expected.url, position, position).asPlayer(key, position)
    input.put("title", media.title)
    input.put("id", key)
    if (media.creator.isNotEmpty()) input.put("uploader", media.creator)
    val preview = parsePreview(expected.url, input).copy(items = listOf(media))
    return SelectedPlayer(preview, input)
}

/** A legacy position can never be preselected. The user may explicitly select a replacement. */
internal data class RepairPlayers(val options: List<Candidate>, val suggested: Candidate?)

internal fun Preview.repairPlayers(current: Media): RepairPlayers {
    val options =
        selectable.filter { it.sourcePart.isHtml5Key && it.identity(current.kind) != null }
    val previous = current.identity
    val match =
        if (previous == null) null
        else options.singleOrNull { it.identity(current.kind) == previous }
    return RepairPlayers(options, match)
}
