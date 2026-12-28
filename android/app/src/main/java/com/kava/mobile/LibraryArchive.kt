package com.kava.mobile

import java.net.URI
import org.json.JSONArray
import org.json.JSONObject
import org.json.JSONTokener

// No database row IDs, playback credentials, source URLs or media bytes are portable.
internal const val MAX_ARCHIVE_BYTES = 8 * 1024 * 1024
private const val ARCHIVE_FORMAT = "Kava.Library"
private val provider = Regex("[A-Za-z0-9._-]{1,255}")

internal data class ArchivedFolder(val uri: String, val name: String)

// Never identify two documents through a common replacement label. The same opaque
// key is computed from the original document id when the folder is authorized again.
internal fun String.archivedLocation(): String {
    if (!privateLocation()) return this
    val type = if (startsWith("m3u|")) "m3u-ref" else "file-ref"
    return type + "|" + encodeToByteArray().sha256()
}

private fun ArchivedFolder.exportable(): ArchivedFolder? {
    val tree = URI(uri)
    if (tree.scheme != "content" || tree.rawQuery != null || tree.rawFragment != null ||
        tree.rawPath.orEmpty().privateLocation()) return null
    return copy(name = name.archiveText(512))
}

internal data class ArchivedList(
    val name: String,
    val files: List<ArchivedFile>,
    val sourceKey: String = "",
    val manualOrder: Boolean = false,
    val pinned: Boolean = false,
    val modifiedAt: Long = 0,
    val rule: String = "",
    val group: String = "",
)

internal data class ArchivedFile(
    val key: String,
    val size: Long,
    val downloadKey: String = "",
    val sourcePosition: Int = 0,
) {
    fun resolveIn(available: Map<String, List<Pair<String, Long>>>): String? {
        val item = available[key]?.singleOrNull() ?: return null
        return item.first.takeIf { size == 0L || item.second == size }
    }
}

internal data class LibraryArchive(
    val folder: String,
    val folders: List<ArchivedFolder>,
    val playlists: List<ArchivedList>,
    val states: List<ArchivedState> = emptyList(),
    val groups: List<ArchivedGroup> = emptyList(),
) {
    val empty
        get() = folder.isBlank() && folders.isEmpty() && playlists.isEmpty() && states.isEmpty() && groups.isEmpty()

    fun withSafeLocations(): LibraryArchive = copy(
        folder = folder.takeUnless { it.privateLocation() }.orEmpty(),
        folders = folders.mapNotNull { it.exportable() },
    )

    fun encodeArchive(): ByteArray = withSafeLocations().encodeSnapshot()

    private fun encodeSnapshot(): ByteArray {
        val names = archiveNames(playlists.map { it.name to it.name })
        val universes = archiveNames(groups.map { it.name to it.name })
        val keys = mutableMapOf<String, String>()
        val json =
            JSONObject()
                .put("format", ARCHIVE_FORMAT)
                .put("version", 2)
                .put("states", JSONArray().apply { states.forEach { put(it.encode()) } })
                .put("groups", JSONArray().apply {
                    groups.forEach { group ->
                        put(JSONObject().put("name", universes.getValue(group.name))
                            .put("description", group.description.archiveText(500))
                            .put("color", group.color))
                    }
                })
                .put("folder", folder)
                .put(
                    "folders",
                    JSONArray().apply {
                        folders.forEach {
                            put(JSONObject().put("uri", it.uri).put("name", it.name))
                        }
                    },
                )
                .put(
                    "playlists",
                    JSONArray().apply {
                        for (list in playlists) {
                            val items = JSONArray()
                            list.files.forEach {
                                val key = keys.getOrPut(it.key) { it.key.archivedLocation() }
                                val row = JSONObject().put("key", key).put("size", it.size)
                                if (it.downloadKey.isNotEmpty())
                                    row.put("downloadKey", archiveSource(it.downloadKey))
                                if (it.sourcePosition > 0)
                                    row.put("sourcePosition", it.sourcePosition)
                                items.put(row)
                            }
                            val entry =
                                JSONObject()
                                    .put("name", names.getValue(list.name))
                                    .put("files", items)
                                    .put("manualOrder", list.manualOrder)
                            if (list.sourceKey.isNotEmpty()) entry.put("sourceKey", archiveSource(list.sourceKey))
                            if (list.pinned) entry.put("pinned", true)
                            if (list.modifiedAt > 0L) entry.put("modifiedAt", list.modifiedAt)
                            if (list.rule.isNotEmpty()) entry.put("rule", portableRule(list.rule, names))
                            if (list.group.isNotEmpty()) entry.put("group", universes[list.group] ?: list.group.archiveText(80))
                            put(entry)
                        }
                    },
                )
        return json.toString().encodeToByteArray().also { require(it.size <= MAX_ARCHIVE_BYTES) }
    }
}

internal fun JSONObject.text(field: String, limit: Int, empty: Boolean = false): String {
    val value = get(field) as String
    require(
        value.length <= limit && (empty || value.isNotBlank()) && value.none { it.isISOControl() }
    )
    return value
}

internal fun JSONArray.objects(limit: Int): List<JSONObject> {
    require(length() <= limit)
    return List(length()) { getJSONObject(it) }
}

internal fun readLibraryArchive(bytes: ByteArray): LibraryArchive {
    require(bytes.size in 1..MAX_ARCHIVE_BYTES)
    val content = bytes.decodeToString(throwOnInvalidSequence = true).removePrefix("\uFEFF")
    checkJsonDepth(content)
    val tokens = JSONTokener(content)
    val root = tokens.nextValue() as JSONObject
    require(tokens.nextClean() == '\u0000')
    val version = root.get("version")
    require(root.get("format") == ARCHIVE_FORMAT && (version == 1 || version == 2))
    val states = if (version == 2 && root.has("states"))
        root.getJSONArray("states").objects(100_000).map(::readArchivedState) else emptyList()
    require(states.distinctBy { it.file.key }.size == states.size)
    val groups = if (version == 2 && root.has("groups"))
        root.getJSONArray("groups").objects(5000).map { group ->
            ArchivedGroup(group.text("name", 80).archiveText(80),
                group.text("description", 500, empty = true).archiveText(500),
                (group.get("color") as Int).also { require(it in 0..7) })
        } else emptyList()
    require(groups.distinctBy { it.name }.size == groups.size)
    val folder = root.text("folder", 80, empty = true)
    require(safeName(folder, 80) == folder)
    val dirs =
        root.getJSONArray("folders").objects(1024).map {
            val raw = it.text("uri", 8192)
            val ref = URI(raw)
            require(
                ref.scheme == "content" &&
                    provider.matches(ref.rawAuthority.orEmpty()) &&
                    ref.rawQuery == null &&
                    ref.rawFragment == null &&
                    ref.rawPath.orEmpty().matches(Regex("/tree/[^/]+")) &&
                    ref.path.split('/').none { segment -> segment == ".." || segment == "." }
            )
            ArchivedFolder(raw, it.text("name", 512))
        }
    require(dirs.distinctBy { it.uri }.size == dirs.size)
    var budget = 100_000
    val lists =
        root.getJSONArray("playlists").objects(5000).map { list ->
            val files =
                list.getJSONArray("files").objects(budget).map { file ->
                    val key = checkedArchiveKey(file.text("key", 8192))
                    val size = file.get("size")
                    require(size is Int || size is Long)
                    ArchivedFile(
                        key,
                        (size as Number).toLong().also { require(it >= 0) },
                        file.fingerprint("downloadKey"),
                        if (file.has("sourcePosition"))
                            (file.get("sourcePosition") as Int).also { require(it > 0) }
                        else 0,
                    )
                }
            budget -= files.size
            require(files.distinctBy { it.key }.size == files.size)
            ArchivedList(
                list.text("name", 80),
                files,
                list.fingerprint("sourceKey"),
                if (list.has("manualOrder")) list.get("manualOrder") as Boolean else true,
                if (list.has("pinned")) list.get("pinned") as Boolean else false,
                if (list.has("modifiedAt")) {
                    val date = list.get("modifiedAt")
                    require(date is Int || date is Long)
                    (date as Number).toLong().also { require(it >= 0) }
                } else 0L,
                if (version == 2 && list.has("rule")) {
                    val rule = list.text("rule", 16384)
                    checkJsonDepth(rule)
                    val (_, ref) = decodeRule(rule)
                    require(ref == null || ref.length <= 80)
                    portableRule(rule, ref?.let { mapOf(it to it.archiveText(80)) }.orEmpty())
                } else "",
                if (version == 2 && list.has("group")) list.text("group", 80).archiveText(80) else "",
            )
        }
    require(lists.distinctBy { it.name }.size == lists.size)
    return LibraryArchive(folder, dirs, lists, states, groups).withSafeLocations()
}

internal fun checkedArchiveKey(key: String): String {
    val authority = key.substringBefore('|')
    val doc = key.substringAfter('|', "")
    require(provider.matches(authority) && doc.isNotBlank() && "://" !in doc &&
        doc.split('/').none { it == "." || it == ".." })
    if (authority in setOf("sha256", "online", "file-ref", "m3u-ref")) require(hexDigest.matches(doc))
    return key.archivedLocation()
}

private val hexDigest = Regex("[a-f0-9]{64}")

// An older PC association may use a local alias. The common JSON accepts opaque digests only.
internal fun archiveSource(source: String): String =
    if (source.isEmpty() || hexDigest.matches(source)) source else source.encodeToByteArray().sha256()

private fun JSONObject.fingerprint(key: String): String =
    if (!has(key)) "" else text(key, 64).also { require(hexDigest.matches(it)) }

// The platform parser is recursive. Reject deeper-than-schema files before parsing.
internal fun checkJsonDepth(content: String) {
    var quoted = false
    var escaped = false
    var depth = 0
    for (c in content) {
        if (escaped) escaped = false
        else if (c == '"') quoted = !quoted
        else if (quoted) escaped = c == '\\'
        else
            when (c) {
                '[',
                '{' -> require(++depth <= 5)
                ']',
                '}' -> require(--depth >= 0)
                '/',
                '#',
                '\'',
                '\u0000' -> error("Invalid JSON")
            }
    }
    require(!quoted && depth == 0)
}

/** No OS file access from an archive. A reference can match only a file already in Room. */
internal fun archivedListName(
    list: ArchivedList,
    existing: Map<String, List<ArchivedFile>>,
    rules: Map<String, String> = emptyMap(),
): String? = matchingListName(list, existing, rules).takeUnless { it in existing }

internal fun matchingListName(
    list: ArchivedList,
    existing: Map<String, List<ArchivedFile>>,
    rules: Map<String, String>,
): String {
    var name = list.name
    var index = 1
    while (true) {
        val current = existing[name] ?: return name
        if (
            rules[name].orEmpty() == list.rule && current.size == list.files.size &&
                current.indices.all {
                    current[it].key == list.files[it].key &&
                        (current[it].size == 0L ||
                            list.files[it].size == 0L ||
                            current[it].size == list.files[it].size)
                }
        )
            return name
        val suffix = if (index == 1) " (copie)" else " (copie $index)"
        name = list.name.take(80 - suffix.length).trimEnd() + suffix
        index++
    }
}
