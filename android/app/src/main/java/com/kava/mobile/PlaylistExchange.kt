package com.kava.mobile

import java.net.URLDecoder
import java.text.Normalizer

// Never resolve a path against a directory on the device. Only match existing Room entries.
private fun safePath(raw: String): String? {
    val path = raw.replace('\\', '/').removePrefix("./")
    if (
        path.isBlank() ||
            path.length > 4096 ||
            path.any { it.isISOControl() || it in ":?*|<>\"" } ||
            path.split('/').any { it.isBlank() || it == "." || it == ".." }
    )
        return null
    return Normalizer.normalize(path, Normalizer.Form.NFC)
}

internal fun Media.relativePaths(): Set<String> {
    val name = safePath(fileName)?.takeIf { '/' !in it } ?: return emptySet()
    val short = safePath(if (folder.isBlank()) name else "$folder/$name") ?: return emptySet()
    val root = if (kind == Kind.AUDIO) "Music" else "Movies"
    if (!imported) return linkedSetOf("$root/Kava/$short", short, name)
    // A freshly authorised Kava tree exposes a document URL, not its former MediaStore
    // handle. Preserve that public path across a reinstall without exporting private roots.
    val external =
        uri?.takeIf { it.startsWith("content://com.android.externalstorage.documents/") }
            ?.substringAfterLast("/document/", "")
            ?.takeIf { it.isNotBlank() }
            ?.let { encoded ->
                runCatching { URLDecoder.decode(encoded.replace("+", "%2B"), "UTF-8") }.getOrNull()
            }
            ?.takeIf { it.startsWith("primary:$root/Kava/") }
            ?.removePrefix("primary:")
            ?.let(::safePath)
            ?.takeIf { it.endsWith("/$name") }
    return listOfNotNull(external, short, name).toCollection(linkedSetOf())
}

internal class PathEntry(val path: String, val media: Media?)

internal class M3uReview(val entries: List<PathEntry>, val duplicates: Int, val skipped: Int) {
    val missing
        get() = entries.count { it.media == null }

    fun list(name: String): ArchivedList {
        val files =
            entries
                .map { row -> row.media?.reference() ?: ArchivedFile(("m3u|" + row.path).archivedLocation(), 0) }
                .distinctBy { it.key }
        return ArchivedList(name.playlistName(), files, manualOrder = true)
    }
}

// Keep the aliases of known missing files reserved. Otherwise the remaining namesake
// could silently take their place while a folder is disconnected.
internal fun m3uLookup(library: List<Media>): Map<String, Media?> {
    val known = mutableMapOf<String, Media?>()
    for (item in library) {
        if (!item.availableLocally && !(item.missing && item.ready && item.uri != null)) continue
        for (path in item.relativePaths()) {
            known[path] = if (!item.availableLocally ||
                (known.containsKey(path) && known[path]?.id != item.id)) null else item
        }
    }
    return known
}

internal fun inspectM3u(text: String, library: List<Media>): M3uReview {
    val known = m3uLookup(library)
    val selected = mutableSetOf<String>()
    val entries = mutableListOf<PathEntry>()
    var duplicates = 0
    var skipped = 0
    for (line in text.removePrefix("\uFEFF").lineSequence()) {
        val value = line.trim()
        if (value.startsWith("#EXT-X-", ignoreCase = true))
            throw KavaError(
                "Ce fichier est un manifeste HLS. Pour le lire, utilise son adresse dans Transferts."
            )
        if (value.isBlank() || value.startsWith('#')) continue
        val path = safePath(value)
        if (path == null) {
            skipped++
            continue
        }
        val item = known[path]
        val identity = item?.id?.let { "file|$it" } ?: "path|$path"
        if (!selected.add(identity)) duplicates++
        else {
            if (entries.size >= 100_000) throw KavaError("Liste trop longue.")
            entries.add(PathEntry(path, item))
        }
    }
    return M3uReview(entries, duplicates, skipped)
}

internal class M3uExport(val entries: List<PathEntry>, val privatePaths: Int) {
    fun text(): String = buildString {
        if (entries.isEmpty()) throw KavaError("Aucun chemin à exporter.")
        appendLine("#EXTM3U")
        for (entry in entries) {
            val row = requireNotNull(entry.media)
            val name =
                listOf(row.performer, row.title)
                    .filter { it.isNotBlank() }
                    .joinToString(" – ")
                    .archiveText(400)
            append("#EXTINF:").append(row.seconds.takeIf { it > 0 } ?: -1).append(',').appendLine(name)
            append("./").appendLine(entry.path)
        }
    }
}

internal fun prepareM3u(rows: List<Media>): M3uExport {
    var hidden = 0
    val entries = rows.distinctBy { it.id }.mapNotNull { row ->
        if (!row.availableLocally) return@mapNotNull null
        val path = row.relativePaths().firstOrNull()
        if ((path ?: "${row.folder}/${row.fileName}").privateLocation()) {
            hidden++
            null
        } else path?.let { PathEntry(it, row) }
    }
    return M3uExport(entries, hidden)
}

internal fun exportM3u(rows: List<Media>): String = prepareM3u(rows).text()

internal fun m3uFileName(name: String): String {
    val label = if (name.privateLocation()) "" else name.archiveText(80)
    return safeName(label, 80).ifBlank { "Playlist" } + ".m3u8"
}
