package com.kava.mobile

import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.BatteryManager
import android.provider.DocumentsContract
import android.provider.DocumentsContract.Document
import android.provider.OpenableColumns
import androidx.core.content.FileProvider
import androidx.core.net.toUri
import java.io.File
import java.util.Locale
import java.util.UUID
import kotlinx.coroutines.*
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

private val toolsLock = Mutex()
private const val CLIP_LIFETIME = 24 * 60 * 60 * 1000L
private const val RESERVE = 32 * 1024 * 1024L

private val Kava.workingDirectory
    get() = File(cacheDir, "playback-work")
private val Kava.clipDirectory
    get() = File(cacheDir, "shared-clips")

private val generatedClip = Regex("""Kava-[a-f0-9]{8}-[a-f0-9]{3}\.(?:mp4|m4a)""")

internal fun File.isShareCopy() = isFile && generatedClip.matches(name)

internal fun Kava.cleanOldClips() {
    val limit = System.currentTimeMillis() - CLIP_LIFETIME
    clipDirectory
        .listFiles()
        ?.filter { it.isShareCopy() && it.lastModified() < limit }
        ?.forEach { it.delete() }
}

private suspend fun <T> Kava.withRecording(item: Media, process: suspend (File) -> T): T =
    withContext(Dispatchers.IO) {
        recovered.await()
        toolsLock.withLock {
            if (!item.availableLocally || item.uri?.startsWith("content://") != true)
                throw KavaError("Cette opération nécessite le fichier sur le téléphone.")
            if (item.size + RESERVE > cacheDir.freeForWork)
                throw KavaError(
                    "Espace insuffisant pour une copie de travail de " + fileSize(item.size) + "."
                )
            val dir = workingDirectory.apply { mkdirs() }
            val source = File.createTempFile("recording-", ".bin", dir)
            try {
                val input =
                    contentResolver.openInputStream(item.uri.toUri())
                        ?: throw KavaError("Fichier inaccessible. Vérifie l’accès à son dossier.")
                val limit = (cacheDir.freeForWork - RESERVE).coerceAtLeast(0)
                val digest = if (item.fileDigest.isEmpty()) null
                    else java.security.MessageDigest.getInstance("SHA-256")
                input.use {
                    source.outputStream().use { output ->
                        val buffer = ByteArray(256 * 1024)
                        var total = 0L
                        while (true) {
                            currentCoroutineContext().ensureActive()
                            val size = input.read(buffer)
                            if (size < 0) break
                            total += size
                            if (total > limit)
                                throw KavaError("Espace insuffisant pour la copie de travail.")
                            digest?.update(buffer, 0, size)
                            output.write(buffer, 0, size)
                        }
                    }
                }
                if (!item.matchesRecoveredFile(source.length(), digest?.digest()?.hexDigest().orEmpty()))
                    rejectChanged(item)
                process(source)
            } finally {
                source.delete()
            }
        }
    }

internal suspend fun Kava.inspectRecording(
    item: Media,
    measure: Boolean = false,
): RecordingMetadata =
    withRecording(item) { source ->
        val data = StringBuilder()
        val fields =
            "replaygain_track_gain,replaygain_track_peak,replaygain_album_gain,replaygain_album_peak"
        engine.localMedia(
            source,
            probe = true,
            before =
                listOf(
                    "-show_entries",
                    "chapter=start_time,end_time:chapter_tags=title:format_tags=$fields:stream_tags=$fields",
                    "-of",
                    "json",
                ),
        ) { line ->
            if (data.length + line.length > MAX_ARCHIVE_BYTES)
                throw KavaError("Métadonnées trop volumineuses.")
            data.appendLine(line)
        }
        val parsed = parsePlaybackMetadata(data.toString())
        var level = parsed.level
        if (measure) {
            val readings = mutableListOf<String>()
            engine.localMedia(
                source,
                after = listOf("-map", "0:a:0", "-vn", "-af", "volumedetect", "-f", "null", "-"),
            ) {
                if ("volume:" in it) readings.add(it)
            }
            val result = parseVolume(readings)
            if (result.mean == null || result.peak == null)
                throw KavaError("Aucun niveau audio mesurable.")
            level = level.copy(mean = result.mean, peak = result.peak)
        }
        val current = catalog.get(item.id)
        if (current?.uri != item.uri || current?.size != item.size)
            throw KavaError("La fiche a changé. Réessaie.")
        val dao = database.playback()
        val original =
            dao.metadata(item.id)?.takeIf { it.bytes == item.size }
                ?: RecordingMetadata(item.id, item.size)
        val profile = original.enrich(parsed.chapters, level)
        dao.store(profile)
        profile
    }

internal suspend fun Kava.indexEmbeddedText(item: Media, number: Int, language: String): Int =
    withRecording(item) { source ->
        require(number in 0..255)
        val output = File.createTempFile("subtitles-", ".vtt", workingDirectory)
        try {
            engine.localMedia(
                source,
                after =
                    listOf(
                        "-map",
                        "0:s:$number",
                        "-c:s",
                        "webvtt",
                        "-fs",
                        (MAX_ARCHIVE_BYTES + 1).toString(),
                        "-f",
                        "webvtt",
                        output.path,
                    ),
            )
            if (output.length() > MAX_ARCHIVE_BYTES) throw KavaError("Sous-titres trop volumineux.")
            val rows =
                parseCaptions(output.readText())
                    .indexed(item.id, "Piste intégrée " + (number + 1), language)
            database.playback().replaceLines(item.id, rows)
            rows.size
        } finally {
            output.delete()
        }
    }

internal data class AdjacentText(val uri: Uri, val name: String)

internal suspend fun Kava.sidecars(media: Media): List<AdjacentText> =
    withContext(Dispatchers.IO) {
        if (!media.availableLocally) return@withContext emptyList()
        val (authority, document) =
            if (media.imported)
                documentIdentity(requireNotNull(media.uri).toUri())
                    ?: return@withContext emptyList()
            else PublishedLocation(media.kind, media.folder, media.fileName).asDocument()
        // Only file-system document IDs expose a real parent path.
        if (authority != "com.android.externalstorage.documents" || '/' !in document)
            return@withContext emptyList()
        val parent = document.substringBeforeLast('/')
        val tree =
            contentResolver.persistedUriPermissions
                .firstOrNull { permission ->
                    if (
                        !permission.isReadPermission ||
                            permission.uri.authority != authority ||
                            !DocumentsContract.isTreeUri(permission.uri)
                    )
                        return@firstOrNull false
                    val root = DocumentsContract.getTreeDocumentId(permission.uri)
                    parent == root || parent.startsWith("$root/")
                }
                ?.uri ?: return@withContext emptyList()
        val children = DocumentsContract.buildChildDocumentsUriUsingTree(tree, parent)
        val stem = media.fileName.substringBeforeLast('.').lowercase()
        val results = mutableListOf<AdjacentText>()
        contentResolver
            .query(
                children,
                arrayOf(Document.COLUMN_DOCUMENT_ID, Document.COLUMN_DISPLAY_NAME),
                null,
                null,
                null,
            )
            ?.use { cursor ->
                while (cursor.moveToNext() && results.size < 30) {
                    currentCoroutineContext().ensureActive()
                    val name = cursor.getString(1) ?: continue
                    if (
                        !name.lowercase().startsWith("$stem.") ||
                            name.substringAfterLast('.').lowercase() !in setOf("srt", "vtt")
                    )
                        continue
                    val uri = DocumentsContract.buildDocumentUriUsingTree(tree, cursor.getString(0))
                    results.add(AdjacentText(uri, name))
                }
            }
        results
    }

internal suspend fun Kava.loadCaptions(
    media: Media,
    uri: Uri,
    manual: Boolean,
): Pair<PersonalCaptions, List<Caption>> =
    withContext(Dispatchers.IO) {
        val captions = parseCaptions(readLocalText(this@loadCaptions, uri, MAX_ARCHIVE_BYTES))
        val name =
            contentResolver
                .query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)
                ?.use { if (it.moveToFirst()) it.getString(0) else null }
                .orEmpty()
                .playlistName(180)
                .ifEmpty { "Sous-titres externes" }
        if (manual)
            contentResolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION)
        val previous = database.playback().attachment(media.id)
        val config =
            PersonalCaptions(
                media.id,
                uri.toString(),
                name,
                sidecarLanguage(name),
                offset = previous?.takeIf { it.uri == uri.toString() }?.offset ?: 0L,
                size = previous?.size ?: 18,
                contrast = previous?.contrast ?: true,
                active = true,
            )
        database.playback().bind(config)
        config to captions
    }

internal data class SharedClip(val file: File, val millis: Long, val mime: String)

internal fun clipLimit(charging: Boolean, video: Boolean): Long =
    if (charging) 300_000 else if (video) 45_000 else 120_000

internal fun Kava.charging() = getSystemService(BatteryManager::class.java).isCharging

internal suspend fun Kava.makeClip(media: Media, segment: Segment, small: Boolean): SharedClip =
    withRecording(media) { source ->
        val video = media.kind == Kind.VIDEO
        val length = segment.end - segment.start
        val limit = clipLimit(charging(), video)
        if (segment.media != media.id || length !in 500..limit)
            throw KavaError(
                "Extrait trop long ou trop court. Branche le téléphone pour aller jusqu’à 5 minutes."
            )
        fun stamp(ms: Long) = String.format(Locale.ROOT, "%.3f", ms / 1000.0)
        val temporary = File.createTempFile("clip-", ".tmp", workingDirectory)
        val suffix = if (video) "mp4" else "m4a"
        try {
            val output = buildList {
                addAll(listOf("-t", stamp(length), "-map_metadata", "-1", "-map_chapters", "-1"))
                if (video) {
                    val max = if (small) 640 else 1080
                    val scale =
                        "scale=w='min($max,iw)':h='min($max,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2"
                    addAll(
                        listOf(
                            "-map",
                            "0:V:0",
                            "-map",
                            "0:a:0?",
                            "-vf",
                            scale,
                            "-pix_fmt",
                            "yuv420p",
                            "-c:v",
                            "libx264",
                            "-preset",
                            "veryfast",
                            "-threads",
                            "2",
                            "-crf",
                            if (small) "28" else "22",
                        )
                    )
                } else addAll(listOf("-map", "0:a:0", "-vn"))
                addAll(
                    listOf(
                        "-c:a",
                        "aac",
                        "-b:a",
                        if (small) "80k" else "128k",
                        "-movflags",
                        "+faststart",
                        "-f",
                        "mp4",
                        temporary.path,
                    )
                )
            }
            engine.localMedia(source, before = listOf("-ss", stamp(segment.start)), after = output)
            currentCoroutineContext().ensureActive()
            if (temporary.length() == 0L) throw KavaError("Aucun média à cet instant.")
            val directory = clipDirectory.apply { mkdirs() }
            val share =
                File(directory, "Kava-" + UUID.randomUUID().toString().take(12) + "." + suffix)
            check(temporary.renameTo(share))
            scope.launch(Dispatchers.IO) {
                delay(CLIP_LIFETIME + 1000L)
                cleanOldClips()
            }
            SharedClip(share, length, if (video) "video/mp4" else "audio/mp4")
        } finally {
            temporary.delete()
        }
    }

internal fun Context.offerClip(clip: SharedClip) {
    require(clip.file.isFile)
    val uri = FileProvider.getUriForFile(this, "$packageName.clips", clip.file)
    val intent =
        Intent(Intent.ACTION_SEND).apply {
            type = clip.mime
            putExtra(Intent.EXTRA_STREAM, uri)
            clipData = ClipData.newUri(contentResolver, "Extrait Kava", uri)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
    startActivity(Intent.createChooser(intent, "Partager l’extrait"))
}
