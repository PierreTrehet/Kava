package com.kava.mobile

import java.io.File

private val coverId = Regex("[a-zA-Z0-9_-]{1,128}")
private const val MAX_CACHED_COVER = 2L * 1024 * 1024

private fun File.safeChild(child: String): File? = runCatching {
    File(canonicalFile, child).takeIf { it.canonicalFile == it }
}.getOrNull()

// A provider or URL is never opened by a peer. Only pixels already rendered by
// Android may supply a custom image or a web fallback. Bind them to their source.
internal fun Media.shownArtworkFile(cache: File): File? {
    if (!phoneStreamable || !coverId.matches(id)) return null
    val source = customCover.takeIf { it.startsWith("content://") }
        ?: thumbnail.takeIf { it.startsWith("https://") || it.startsWith("http://") }
        ?: return null
    val key = nearbyHash("$uri\u0000$size\u0000$fileDigest\u0000$source")
    return cache.safeChild("shown-art/$id/$key.jpg")
}

internal fun Media.phoneArtworkFile(cache: File, canRead: (String) -> Boolean = { false }): File? {
    if (!phoneStreamable || !coverId.matches(id)) return null
    fun File?.usable() = this?.takeIf { it.isFile && it.length() in 1..MAX_CACHED_COVER }
    val local = cache.safeChild("covers/$id.jpg").usable()
    if (customCover.startsWith("content://")) {
        // A saved derivative is not a permanent grant to the chosen document.
        return shownArtworkFile(cache).usable()?.takeIf { canRead(customCover) } ?: local
    }
    return local ?: shownArtworkFile(cache).usable()
}

internal fun clearShownArtwork(cache: File, id: String) {
    if (coverId.matches(id)) cache.safeChild("shown-art/$id")?.let { folder ->
        folder.listFiles()?.forEach { it.delete() }
        folder.delete()
    }
}
