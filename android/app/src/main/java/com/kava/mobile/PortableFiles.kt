package com.kava.mobile

import android.media.MediaExtractor
import android.media.MediaFormat
import android.net.Uri
import androidx.core.net.toUri
import androidx.room.withTransaction
import java.io.File
import java.io.IOException
import java.io.OutputStream
import java.util.UUID
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

internal data class PortableExport(
    val manifest: PortableManifest,
    val byPortableId: Map<String, Media>,
    val excluded: Int,
) {
    val bytes = manifest.media.sumOf { it.bytes }
    val document = manifest.encode()

    fun volumeEstimate(limit: Long = PORTABLE_VOLUME_SIZE) =
        portableVolumeEstimate(bytes, document.size, manifest.media.size, limit)
}

internal fun preparePortable(
    lists: List<PlaylistSummary>,
    verified: Map<String, Media>,
): PortableExport {
    val media = mutableMapOf<String, Media>()
    val files = linkedMapOf<String, PortableMedia>()
    val omitted = mutableSetOf<String>()
    val names = archiveNames(lists.map { it.list.id to it.list.name })
    val playlists =
        lists.map { list ->
            val ordered =
                list.entries
                    .mapNotNull { row ->
                        val local = verified[row.id]
                        if (
                            local == null ||
                                !local.availableLocally ||
                                local.uri != row.uri ||
                                local.kind != row.kind ||
                                !row.matchesRecoveredFile(local.size, local.fileDigest) ||
                                local.size <= 0 ||
                                local.fileDigest.isEmpty()
                        ) {
                            omitted.add(row.id)
                            return@mapNotNull null
                        }
                        val key = local.fileDigest
                        val id = (files.size + 1).toString().padStart(3, '0')
                        val ext = local.fileName.substringAfterLast('.', "").lowercase()
                        val packed =
                            files[key]
                                ?: PortableMedia(
                                    id,
                                    row.title.archiveText(240).ifBlank { "Média $id" },
                                    row.performer.archiveText(240),
                                    row.seconds.coerceAtLeast(0),
                                    row.kind,
                                    "media/$id.$ext",
                                    local.size,
                                    key,
                                )
                        if (!packed.supported) {
                            omitted.add(row.id)
                            return@mapNotNull null
                        }
                        files[key] = packed
                        media[packed.id] = local
                        packed.id
                    }
                    .distinct()
            PortableList(names.getValue(list.list.id), ordered)
        }
    val manifest = PortableManifest(playlists, files.values.toList())
    val plan = PortableExport(manifest, media, omitted.size + lists.sumOf { it.missing })
    require(parsePortable(plan.document) == manifest)
    return plan
}

internal suspend fun Kava.writePortable(
    output: Uri,
    plan: PortableExport,
    report: (String) -> Unit,
) =
    withContext(Dispatchers.IO) {
        require(output.scheme == "content")
        checkPortableSources(plan, report)
        val sink = contentResolver.openOutputStream(output, "wt") ?: throw IOException()
        writeZip(sink, plan, report)
    }

internal suspend fun Kava.writePortableParts(
    plan: PortableExport,
    partBytes: Long,
    free: Long?,
    destination: () -> PortablePartFolder,
    report: (String) -> Unit,
): PortableParts =
    withContext(Dispatchers.IO) {
        val estimate = plan.volumeEstimate(partBytes)
        estimate.checkSpace(free)
        checkPortableSources(plan, report)
        splitPortable(
            destination(),
            partBytes,
            writeProgress = { report("Création du volume $it · 1 Gio maximum") },
            verifyProgress = { i, n -> report("Vérification des volumes · $i sur $n") },
        ) {
            writeZip(it, plan, report)
        }
    }

private suspend fun Kava.checkPortableSources(plan: PortableExport, report: (String) -> Unit) {
    // The document picker can stay open while another app replaces a file.
    // Reject a stale selection before handing any of its contents to the destination.
    for ((index, local) in plan.byPortableId.values.withIndex()) {
        report("Vérification avant copie · ${index + 1} sur ${plan.byPortableId.size}")
        requireOriginal(local)
    }
    currentCoroutineContext().ensureActive()
}

private suspend fun Kava.writeZip(
    sink: OutputStream,
    plan: PortableExport,
    report: (String) -> Unit,
) {
    ZipOutputStream(sink.buffered()).use { zip ->
        // Compression only adds CPU cost to already-compressed media. Keep ZIP data
        // descriptors.
        zip.setLevel(0)
        zip.putNextEntry(ZipEntry("kava.json"))
        zip.write(plan.document)
        zip.closeEntry()
        for ((index, file) in plan.manifest.media.withIndex()) {
            currentCoroutineContext().ensureActive()
            report("Copie " + (index + 1) + " sur " + plan.manifest.media.size)
            val local = plan.byPortableId.getValue(file.id)
            val source = requireNotNull(local.uri).toUri()
            require(source.scheme == "content")
            zip.putNextEntry(ZipEntry(file.file))
            val input = contentResolver.openInputStream(source) ?: throw IOException()
            input.buffered().use { it.copyVerified(file, zip) }
            zip.closeEntry()
        }
    }
}

private fun Kava.openPortable(uri: Uri) = run {
    require(uri.scheme == "content")
    contentResolver.openInputStream(uri) ?: throw IOException()
}

internal sealed interface PortableSource {
    data class Zip(val uri: Uri) : PortableSource

    data class Volumes(val folder: PortablePartFolder) : PortableSource
}

private suspend fun Kava.inspectSource(
    source: PortableSource,
    report: (String) -> Unit,
    known: Set<String> = emptySet(),
    expected: PortableReview? = null,
    stage: (PortableMedia) -> File? = { null },
    progress: (Int, Int) -> Unit,
): PortableReview =
    when (source) {
        is PortableSource.Zip -> {
            require(expected?.parts == null)
            inspectPortable(openPortable(source.uri), known, expected, stage, progress)
        }
        is PortableSource.Volumes ->
            inspectPortableParts(
                source.folder,
                known,
                expected,
                stage,
                volumeProgress = { i, n -> report("Vérification des volumes · $i sur $n") },
                progress = progress,
            )
    }

private suspend fun Kava.knownFiles(
    manifest: PortableManifest,
    report: (String) -> Unit,
): Map<String, Media> {
    val sizes = manifest.media.mapTo(hashSetOf()) { it.bytes }
    val expected = manifest.media.associateBy { it.sha256 }
    val candidates = catalog.allMedia().filter { it.ready && it.uri != null && it.size in sizes }
    return checkLocations(candidates, hash = true) { i, count ->
            report("Comparaison avec le téléphone · $i sur $count")
        }
        .filter { it.availableLocally && expected[it.fileDigest]?.kind == it.kind }
        .associateBy { it.fileDigest }
}

internal suspend fun Kava.previewPortable(uri: Uri, report: (String) -> Unit): PortableReview =
    previewPortable(PortableSource.Zip(uri), report)

internal suspend fun Kava.previewPortable(
    source: PortableSource,
    report: (String) -> Unit,
): PortableReview =
    withContext(Dispatchers.IO) {
        recovered.await()
        val review =
            inspectSource(source, report) { done, total ->
                report("Vérification des fichiers · $done sur $total")
            }
        review.manifest.newLists(catalog.allPlaylists())
        review.copy(known = knownFiles(review.manifest, report).keys)
    }

private fun validRecording(file: File, item: PortableMedia): Boolean {
    val parser = MediaExtractor()
    return try {
        parser.setDataSource(file.absolutePath)
        val prefix = if (item.kind == Kind.AUDIO) "audio/" else "video/"
        (0 until parser.trackCount).any {
            parser.getTrackFormat(it).getString(MediaFormat.KEY_MIME)?.startsWith(prefix) == true
        }
    } catch (_: Exception) {
        false
    } finally {
        parser.release()
    }
}

private suspend fun Kava.publishPortable(item: PortableMedia, staged: File): Media {
    val row =
        Media(
            url = "",
            title = item.title,
            creator = item.creator,
            seconds = item.seconds,
            kind = item.kind,
            folder = options.value.folder,
            phase = Phase.RUNNING,
            hidden = true,
        )
    catalog.insert(listOf(row))
    return try {
        files.publish(row, staged, row.candidate(), expectedDigest = item.sha256)
        val current = requireNotNull(catalog.get(row.id))
        require(current.availableLocally && current.fileDigest == item.sha256)
        current
    } catch (error: Exception) {
        val current = catalog.get(row.id)
        if (current?.phase == Phase.SAVING) files.recoverPublication(current)
        catalog.cancelTransfer(row.id)
        throw error
    }
}

private val portableLock = Mutex()

internal data class PortableResult(val files: Int, val playlists: Int, val waiting: Int)

// The current local name, order and file paths can all change independently.
private fun PortableManifest.newLists(existing: List<Playlist>): List<Pair<String, PortableList>> {
    val seen = existing.filter { it.sourceKey.isNotEmpty() }.groupBy { it.sourceKey }
    return sources.filter { (source, _) ->
        val matches = seen[source] ?: return@filter true
        if (matches.size != 1 || matches[0].rule.isNotEmpty() || matches[0].sourceUrl.isNotEmpty())
            throw KavaError(
                "Impossible d’identifier la playlist déjà importée. Vérifie les listes avant de réessayer."
            )
        false
    }
}

internal fun PortableManifest.listsToRestore(
    existing: List<Playlist>,
    local: Map<String, Media>,
    now: Long,
): List<ArchivedList> {
    val byId = media.associateBy { it.id }
    return newLists(existing).map { (source, playlist) ->
        val entries =
            playlist.mediaIds.map { id ->
                val file = byId.getValue(id)
                local[file.sha256]?.reference() ?: ArchivedFile("sha256|" + file.sha256, file.bytes)
            }
        ArchivedList(
            playlist.name,
            entries,
            sourceKey = source,
            manualOrder = true,
            modifiedAt = now,
        )
    }
}

internal suspend fun Kava.importPortable(
    uri: Uri,
    preview: PortableReview,
    report: (String) -> Unit,
): PortableResult = importPortable(PortableSource.Zip(uri), preview, report)

internal suspend fun Kava.importPortable(
    source: PortableSource,
    preview: PortableReview,
    report: (String) -> Unit,
): PortableResult =
    withContext(Dispatchers.IO) {
        portableLock.withLock {
            recovered.await()
            // Recheck files, rights, available space and manifest because the chooser and preview
            // are separate user actions. A changed archive must be inspected again.
            preview.manifest.newLists(catalog.allPlaylists())
            val local = knownFiles(preview.manifest, report).toMutableMap()
            if (local.keys != preview.known)
                throw KavaError("La bibliothèque a changé. Vérifie l’archive à nouveau.")
            fun checkSpace(bytes: Long) {
                if (bytes > cacheDir.freeForWork)
                    throw KavaError(
                        "Espace insuffisant. Prévois " + fileSize(bytes) + " disponibles."
                    )
            }
            checkSpace(preview.peak)
            val directory = File(cacheDir, "portable/" + UUID.randomUUID())
            if (!directory.mkdirs()) throw IOException()
            try {
                val stage = linkedMapOf<PortableMedia, File>()
                inspectSource(
                    source,
                    report,
                    local.keys,
                    expected = preview,
                    stage = { media ->
                        if (preview.status(media) != PortableState.NEW) null
                        else {
                            File(directory, UUID.randomUUID().toString() + "." + media.extension)
                                .also { stage[media] = it }
                        }
                    },
                ) { i, count ->
                    report("Préparation · $i sur $count")
                }
                currentCoroutineContext().ensureActive()
                val accepted = stage.filter { (item, file) -> validRecording(file, item) }
                checkSpace(accepted.keys.maxOfOrNull { it.bytes } ?: 0)
                for ((index, pair) in accepted.entries.withIndex()) {
                    currentCoroutineContext().ensureActive()
                    report("Enregistrement · " + (index + 1) + " sur " + accepted.size)
                    val (item, file) = pair
                    checkSpace(item.bytes)
                    // The user can stop between copies. A published verified copy is never removed.
                    local[item.sha256] = withContext(NonCancellable) { publishPortable(item, file) }
                    file.delete()
                }
                currentCoroutineContext().ensureActive()
                val added =
                    database.withTransaction {
                        val lists =
                            preview.manifest.listsToRestore(
                                catalog.allPlaylists(),
                                local,
                                System.currentTimeMillis(),
                            )
                        // Even without a new list, a complete ZIP can now fill the gaps of a
                        // previous partial import. Keep local names, ranks and modification dates.
                        database.restoreArchive(LibraryArchive("", emptyList(), lists), emptySet())
                    }
                backups.changed()
                PortableResult(accepted.size, added, preview.manifest.media.size - local.size)
            } finally {
                directory.deleteRecursively()
            }
        }
    }
