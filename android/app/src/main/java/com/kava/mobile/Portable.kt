package com.kava.mobile

import java.io.ByteArrayOutputStream
import java.io.File
import java.io.InputStream
import java.io.OutputStream
import java.security.MessageDigest
import java.util.zip.ZipInputStream
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import org.json.JSONArray
import org.json.JSONObject
import org.json.JSONTokener

private const val FORMAT = "kava-portable"
private const val MAX_FILE_BYTES = 1L shl 40
private val identifier = Regex("[a-zA-Z0-9_-]{1,128}")
private val allowedPath = Regex("""media/[a-zA-Z0-9_-]{1,128}\.[a-zA-Z0-9]{1,10}""")
private val expectedHash = Regex("[a-f0-9]{64}")

internal data class PortableList(val name: String, val mediaIds: List<String>)

internal data class PortableMedia(
    val id: String,
    val title: String,
    val creator: String,
    val seconds: Long,
    val kind: Kind,
    val file: String,
    val bytes: Long,
    val sha256: String,
) {
    val extension
        get() = file.substringAfterLast('.').lowercase()

    val supported: Boolean
        get() =
            when (kind) {
                Kind.AUDIO ->
                    extension in setOf("mp3", "m4a", "ogg", "oga", "aac", "flac", "wav", "opus")
                Kind.VIDEO -> extension in setOf("mp4", "webm", "mkv", "m4v", "mov", "3gp")
            }
}

internal data class PortableManifest(
    val playlists: List<PortableList>,
    val media: List<PortableMedia>,
) {
    // As on Windows, identify the original name and ordered content fingerprints.
    // Hash only once, outside the Room transaction, even for a large library.
    internal val sources by lazy {
        val hashes = media.associate { it.id to it.sha256 }
        playlists.map { playlist ->
            val key =
                buildString {
                        append("kava-portable-v1\u0000")
                        append(playlist.name)
                        for (id in playlist.mediaIds) append('\u0000').append(hashes.getValue(id))
                    }
                    .encodeToByteArray()
                    .sha256()
            key to playlist
        }
    }

    fun encode(): ByteArray {
        val root = JSONObject().put("format", FORMAT).put("version", 1)
        root.put(
            "playlists",
            JSONArray().apply {
                playlists.forEach {
                    put(JSONObject().put("name", it.name).put("mediaIds", JSONArray(it.mediaIds)))
                }
            },
        )
        root.put(
            "media",
            JSONArray().apply {
                media.forEach {
                    put(
                        JSONObject()
                            .put("id", it.id)
                            .put("title", it.title)
                            .put("creator", it.creator)
                            .put("seconds", it.seconds)
                            .put("kind", it.kind.name.lowercase())
                            .put("file", it.file)
                            .put("bytes", it.bytes)
                            .put("sha256", it.sha256)
                    )
                }
            },
        )
        return root.toString().encodeToByteArray().also { require(it.size <= MAX_ARCHIVE_BYTES) }
    }
}

internal enum class PortableState(val label: String) {
    PRESENT("Déjà sur ce téléphone"),
    MISSING("Fichier absent"),
    UNSUPPORTED("Format incompatible"),
    NEW("À importer"),
}

internal data class PortableReview(
    val manifest: PortableManifest,
    val files: Set<String>,
    val known: Set<String>,
    val parts: PortableParts? = null,
) {
    fun status(item: PortableMedia): PortableState =
        when {
            item.sha256 in known -> PortableState.PRESENT
            item.file !in files -> PortableState.MISSING
            !item.supported -> PortableState.UNSUPPORTED
            else -> PortableState.NEW
        }

    val additions = manifest.media.filter { status(it) == PortableState.NEW }
    val bytes = additions.sumOf { it.bytes }
    val peak = bytes + (additions.maxOfOrNull { it.bytes } ?: 0L)
    val missing = manifest.media.count { status(it) == PortableState.MISSING }
    val incompatible = manifest.media.count { status(it) == PortableState.UNSUPPORTED }
    val present = manifest.media.count { status(it) == PortableState.PRESENT }
}

private fun JSONObject.integer(name: String): Long {
    val field = get(name)
    require(field is Int || field is Long)
    return (field as Number).toLong()
}

internal fun parsePortable(bytes: ByteArray): PortableManifest {
    require(bytes.size in 1..MAX_ARCHIVE_BYTES)
    val text = bytes.decodeToString(throwOnInvalidSequence = true).removePrefix("\uFEFF")
    checkJsonDepth(text)
    val tokens = JSONTokener(text)
    val root = tokens.nextValue() as JSONObject
    require(
        tokens.nextClean() == '\u0000' && root.get("format") == FORMAT && root.get("version") == 1
    )
    val media =
        root.getJSONArray("media").objects(100_000).map { row ->
            PortableMedia(
                row.text("id", 128).also { require(identifier.matches(it)) },
                row.text("title", 1024).archiveText(240),
                row.text("creator", 1024, empty = true).archiveText(240),
                row.integer("seconds").also { require(it in 0..31_536_000L) },
                when (row.get("kind")) {
                    "audio" -> Kind.AUDIO
                    "video" -> Kind.VIDEO
                    else -> error("Type de média inconnu")
                },
                row.text("file", 155).also { require(allowedPath.matches(it)) },
                row.integer("bytes").also { require(it in 1..MAX_FILE_BYTES) },
                row.text("sha256", 64).also { require(expectedHash.matches(it)) },
            )
        }
    val ids = media.mapTo(hashSetOf()) { it.id }
    require(ids.size == media.size && media.distinctBy { it.file.lowercase() }.size == ids.size)
    require(media.distinctBy { it.sha256 }.size == media.size)
    var references = 0
    val playlists =
        root.getJSONArray("playlists").objects(5000).map { row ->
            val members = row.getJSONArray("mediaIds")
            references += members.length()
            require(references <= 100_000)
            val ordered =
                List(members.length()) {
                    (members.get(it) as String).also { id -> require(id in ids) }
                }
            PortableList(row.text("name", 256).archiveText(80).playlistName(), ordered.distinct())
        }
    require(playlists.isNotEmpty() && playlists.distinctBy { it.name }.size == playlists.size)
    require(playlists.flatMapTo(hashSetOf()) { it.mediaIds } == ids)
    return PortableManifest(playlists, media)
}

/** Bounded streaming validation, also used when writing a user-selected copy. */
internal suspend fun InputStream.copyVerified(
    expected: PortableMedia,
    output: OutputStream? = null,
) {
    val digest = MessageDigest.getInstance("SHA-256")
    val buffer = ByteArray(256 * 1024)
    var total = 0L
    while (true) {
        currentCoroutineContext().ensureActive()
        val read = read(buffer)
        if (read < 0) break
        total += read
        require(total <= expected.bytes)
        digest.update(buffer, 0, read)
        output?.write(buffer, 0, read)
    }
    val hash =
        digest.digest().joinToString("") { (it.toInt() and 255).toString(16).padStart(2, '0') }
    require(total == expected.bytes && hash == expected.sha256)
}

private fun ZipInputStream.manifest(): PortableManifest {
    require(nextEntry?.name == "kava.json")
    val buffer = ByteArray(16 * 1024)
    val out = ByteArrayOutputStream()
    while (true) {
        val read = read(buffer)
        if (read < 0) break
        require(out.size() + read <= MAX_ARCHIVE_BYTES)
        out.write(buffer, 0, read)
    }
    return parsePortable(out.toByteArray())
}

/** The ZIP never chooses an output path. If requested, staging produces random private files. */
internal suspend fun inspectPortable(
    input: InputStream,
    known: Set<String> = emptySet(),
    expected: PortableReview? = null,
    stage: (PortableMedia) -> File? = { null },
    progress: (Int, Int) -> Unit = { _, _ -> },
): PortableReview =
    ZipInputStream(input.buffered()).use { zip ->
        val manifest = zip.manifest()
        require(expected == null || manifest == expected.manifest)
        val entries = manifest.media.associateBy { it.file }
        val seen = hashSetOf<String>()
        while (true) {
            currentCoroutineContext().ensureActive()
            val entry = zip.nextEntry ?: break
            val row = requireNotNull(entries[entry.name])
            require(!entry.isDirectory && seen.add(entry.name))
            if (entry.size >= 0) require(entry.size == row.bytes)
            progress(seen.size, entries.size)
            val file = stage(row)
            if (file != null) file.outputStream().use { zip.copyVerified(row, it) }
            else zip.copyVerified(row)
            zip.closeEntry()
        }
        require(expected == null || expected.files == seen)
        PortableReview(manifest, seen, known)
    }
