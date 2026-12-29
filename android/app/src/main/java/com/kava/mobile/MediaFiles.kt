package com.kava.mobile

import android.content.ContentResolver
import android.content.ContentValues
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.media.MediaMetadataRetriever
import android.net.Uri
import android.os.Environment
import android.os.Process
import android.provider.DocumentsContract
import android.provider.MediaStore
import android.provider.MediaStore.MediaColumns
import android.provider.OpenableColumns
import android.util.Size
import android.webkit.MimeTypeMap
import androidx.core.graphics.scale
import androidx.core.net.toUri
import androidx.documentfile.provider.DocumentFile
import androidx.room.withTransaction
import coil.imageLoader
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileDescriptor
import java.io.IOException
import java.util.UUID
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.mapNotNull
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

fun mediaPath(kind: Kind, folder: String): String {
    val root = if (kind == Kind.AUDIO) Environment.DIRECTORY_MUSIC else Environment.DIRECTORY_MOVIES
    val extra = safeName(folder, 80).takeIf { it.isNotEmpty() }?.let { "$it/" }.orEmpty()
    return "$root/Kava/$extra"
}

data class LinkedFolder(val uri: Uri, val name: String)

// A direct and a tree-scoped URI for one document share this provider-defined ID.
internal fun documentIdentity(uri: Uri): Pair<String, String>? {
    val authority = uri.authority ?: return null
    if (uri.scheme != ContentResolver.SCHEME_CONTENT) return null
    val id = runCatching { DocumentsContract.getDocumentId(uri) }.getOrNull() ?: return null
    return authority to id
}

class MediaFiles(private val app: Kava) {
    private val artworkDispatcher = Dispatchers.IO.limitedParallelism(2)
    private val covers by lazy { YouTubeCovers(app.streams.cache.client) }
    private val networks by lazy { coverNetworks(app) }
    private val resolver
        get() = app.contentResolver

    private val catalog
        get() = app.catalog

    private val staging = File(app.noBackupFilesDir, "transfers")

    fun directory(id: String) = File(staging, UUID.fromString(id).toString())

    private fun displayName(uri: Uri): String? =
        resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use {
            if (it.moveToFirst()) it.getString(0) else null
        }

    /**
     * Copy into an invisible row. Store its URI before the copy so interrupted publications can be
     * reconciled without creating duplicates on restart.
     */
    suspend fun publish(media: Media, source: File, info: Candidate, expectedDigest: String? = null) =
        withContext(Dispatchers.IO) {
            val kind = media.kind
            val story = Links.instagramStory(media.url) || Links.instagramCollection(media.url)
            val file =
                if (story && kind == Kind.VIDEO && !source.extension.equals("mp4", ignoreCase = true)) {
                    val folder = directory(media.id)
                    check(source.parentFile == folder)
                    File(folder, "story.mp4").also { app.engine.remuxStory(source, it) }
                } else source
            if (story) {
                try {
                    app.engine.verifyStorySound(file, kind == Kind.VIDEO)
                } catch (error: KavaError) {
                    // A retry must not reuse this failed output via --no-overwrites.
                    if (error.message == STORY_NO_SOUND && source.parentFile == directory(media.id)) {
                        source.delete()
                        if (file != source) file.delete()
                    }
                    throw error
                }
            }
            val ext = file.extension.lowercase()
            val title = info.title.ifEmpty { media.title }
            val name = "${safeName(title).ifBlank { "Kava" }}.$ext"
            val audio = kind == Kind.AUDIO
            val collection =
                if (audio) MediaStore.Audio.Media.EXTERNAL_CONTENT_URI
                else MediaStore.Video.Media.EXTERNAL_CONTENT_URI
            val mime =
                when (ext) {
                    "m4a" -> "audio/mp4"
                    "mp3" -> "audio/mpeg"
                    "mkv" -> "video/x-matroska"
                    "webm" -> "video/webm"
                    else -> MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext) ?: "video/mp4"
                }
            val meta = probe(file.toUri(), checkPicture = audio)
            if (expectedDigest == null && audio && !meta.hasPicture) addDownloadCover(media, file, info, meta.seconds)
            val duration =
                meta.seconds.takeIf { it > 0 } ?: info.seconds.takeIf { it > 0 } ?: media.seconds
            if (
                catalog.saving(
                    media.id,
                    title,
                    info.creator.ifBlank { media.creator },
                    Links.stable(info.thumbnail) ?: Links.stable(media.thumbnail).orEmpty(),
                    duration,
                    name,
                    file.length(),
                    meta.number,
                ) == 0
            )
                return@withContext
            if (!media.imported && !media.progressive && expectedDigest == null)
                catalog.resolved(media.id, info.sourceHeight, info.sourceBitrate, info.sourceSound)
            catalog.verified(media.id, meta.height, meta.bitrate, meta.sound, meta.album, meta.artist, meta.disc)
            val values =
                ContentValues().apply {
                    put(MediaColumns.DISPLAY_NAME, name)
                    put(MediaColumns.MIME_TYPE, mime)
                    put(MediaColumns.RELATIVE_PATH, mediaPath(kind, media.folder))
                    put(MediaColumns.IS_PENDING, 1)
                }
            val uri = resolver.insert(collection, values) ?: throw IOException("MediaStore insert")
            var exposed = false
            try {
                catalog.publishing(media.id, uri.toString())
                val context = currentCoroutineContext()
                file.inputStream().use { input ->
                    val out =
                        resolver.openOutputStream(uri, "w") ?: throw IOException("MediaStore open")
                    out.use {
                        val buffer = ByteArray(256 * 1024)
                        while (true) {
                            context.ensureActive()
                            val count = input.read(buffer)
                            if (count < 0) break
                            it.write(buffer, 0, count)
                        }
                    }
                }
                resolver.openFileDescriptor(uri, "r")?.use {
                    if (it.statSize >= 0 && it.statSize != file.length())
                        throw KavaError("Copie incomplète. Vérifie l’espace disponible.")
                }
                if (expectedDigest != null) {
                    val actual = resolver.openInputStream(uri)?.use { it.digestBytes() }
                    if (actual == null || !actual.equals(expectedDigest, ignoreCase = true))
                        throw KavaError("La copie ne correspond pas au fichier attendu. Réessaie le transfert.")
                }
                withContext(NonCancellable) {
                    values.clear()
                    values.put(MediaColumns.IS_PENDING, 0)
                    if (resolver.update(uri, values, null, null) != 1)
                        throw IOException("MediaStore publish")
                    exposed = true
                    val actualName = runCatching { displayName(uri) }.getOrNull() ?: name
                    // A live library must never advertise a finished copy before
                    // its verified digest is visible to the Room observer.
                    app.database.withTransaction {
                        catalog.complete(media.id, actualName)
                        if (expectedDigest != null) catalog.setDigest(media.id, uri.toString(), expectedDigest.lowercase())
                    }
                    app.backups.changed()
                }
            } finally {
                if (!exposed) runCatching { resolver.delete(uri, null, null) }
            }
        }

    suspend fun recover() =
        withContext(Dispatchers.IO) {
            File(app.cacheDir, "portable").deleteRecursively()
            File(app.cacheDir, "playback-work").deleteRecursively()
            app.cleanOldClips()
            catalog.pauseAll("Interrompu lors de la fermeture. Reprends quand tu veux.")
            for (media in catalog.pending().filter { it.phase == Phase.SAVING }) recoverPublication(
                media
            )
            val pendingIds = catalog.pending().mapTo(hashSetOf()) { it.id }
            // Failed housekeeping in the streaming cache must not block ordinary transfers.
            runCatching { app.streams.cache.clean(pendingIds) }
            staging
                .listFiles()
                ?.filter { it.name !in pendingIds }
                ?.forEach { it.deleteRecursively() }
        }

    suspend fun recoverPublication(
        media: Media,
        error: String = "L’enregistrement a été interrompu. Réessaie pour le terminer.",
    ) =
        withContext(Dispatchers.IO) {
            val uri = media.uri?.toUri()
            if (uri != null) {
                val pending =
                    runCatching {
                            resolver
                                .query(uri, arrayOf(MediaColumns.IS_PENDING), null, null, null)
                                ?.use { if (it.moveToFirst()) it.getInt(0) else null }
                        }
                        .getOrNull()
                // An inaccessible provider is never evidence that a visible file is disposable.
                if (pending == 0) {
                    catalog.complete(
                        media.id,
                        runCatching { displayName(uri) }.getOrNull() ?: media.fileName,
                    )
                    return@withContext
                }
                if (pending == 1) runCatching { resolver.delete(uri, null, null) }
            }
            catalog.fail(media.id, error)
        }

    internal suspend fun moveSelection(items: List<Media>, folder: String) =
        moveFiles(app, items, folder)

    suspend fun move(media: Media, folder: String) =
        withContext(Dispatchers.IO) {
            require(!media.imported && media.ready)
            val uri = requireNotNull(media.uri).toUri()
            val target = safeName(folder, 80)
            val current = catalog.get(media.id)
            if (current == null || !current.sameFileAs(media))
                throw KavaError("Cette fiche a changé. Rouvre ses options.")
            app.requireOriginal(current, uri)
            val values =
                ContentValues().apply {
                    put(MediaColumns.RELATIVE_PATH, mediaPath(media.kind, target))
                }
            if (resolver.update(uri, values, null, null) != 1) throw IOException("MediaStore move")
            catalog.moved(media.id, target, displayName(uri) ?: media.fileName)
            app.backups.changed()
        }

    fun needsWriteAccess(media: Media): Boolean =
        media.imported &&
            media.uri?.let { location ->
                app.checkUriPermission(
                    location.toUri(),
                    Process.myPid(),
                    Process.myUid(),
                    Intent.FLAG_GRANT_WRITE_URI_PERMISSION,
                ) != PackageManager.PERMISSION_GRANTED
            } == true

    // A picker result can use a single-document URI for a file imported under a tree.
    // Never trust the name alone, and never pass a directory URI to deleteDocument.
    private fun sameDocument(original: Uri, selected: Uri): Boolean {
        if (
            !DocumentsContract.isDocumentUri(app, original) ||
                !DocumentsContract.isDocumentUri(app, selected)
        )
            return false
        if (original.authority == selected.authority)
            return documentIdentity(original)?.let { it == documentIdentity(selected) } == true
        val mapped =
            runCatching { MediaStore.getMediaUri(app, original) }.getOrNull() ?: return false
        return mapped == runCatching { MediaStore.getMediaUri(app, selected) }.getOrNull()
    }

    private fun verifyForDeletion(media: Media, uri: Uri) {
        val columns =
            arrayOf(
                OpenableColumns.DISPLAY_NAME,
                OpenableColumns.SIZE,
                MediaColumns.MIME_TYPE,
                if (media.imported) DocumentsContract.Document.COLUMN_FLAGS
                else MediaColumns.RELATIVE_PATH,
            )
        val changed =
            KavaError("Le fichier a changé ou n’est plus accessible. Suppression annulée.")
        val cursor = resolver.query(uri, columns, null, null, null) ?: throw changed
        cursor.use {
            if (!it.moveToFirst() || it.count != 1 || it.getString(0) != media.fileName)
                throw changed
            if (media.size > 0 && !it.isNull(1) && it.getLong(1) != media.size) throw changed
            val type = if (media.kind == Kind.AUDIO) "audio/" else "video/"
            if (it.getString(2)?.startsWith(type) != true) throw changed
            if (media.imported) {
                if ((it.getInt(3) and DocumentsContract.Document.FLAG_SUPPORTS_DELETE) == 0)
                    throw KavaError(
                        "Ce dossier n’autorise pas la suppression. Le média reste dans Kava."
                    )
            } else if (
                it.getString(3)?.trimEnd('/') != mediaPath(media.kind, media.folder).trimEnd('/')
            )
                throw changed
        }
    }

    suspend fun remove(media: Media, selected: Uri? = null, keepLink: Boolean = false) =
        withContext(Dispatchers.IO) {
            val current = catalog.get(media.id)
            if (
                current == null ||
                    !current.ready ||
                    current.uri != media.uri ||
                    current.folder != media.folder ||
                    current.fileName != media.fileName ||
                    current.imported != media.imported ||
                    current.kind != media.kind ||
                    current.size != media.size ||
                    (media.fileDigest.isNotEmpty() && media.fileDigest != current.fileDigest)
            )
                throw KavaError("Le média a changé. Rouvre ses options avant de le supprimer.")
            if (keepLink && (current.imported || !current.savedLink || current.identity == null ||
                    current.url != media.url)) throw KavaError("Le lien de cette copie a changé.")
            val original = requireNotNull(current.uri).toUri()
            val uri = selected ?: original
            require(uri.scheme == ContentResolver.SCHEME_CONTENT)
            if (media.imported) {
                if (!sameDocument(original, uri))
                    throw KavaError(
                        "Le fichier choisi ne correspond pas à ce média. Aucune suppression."
                    )
            } else {
                val parts = uri.pathSegments
                require(
                    selected == null &&
                        uri.authority == MediaStore.AUTHORITY &&
                        parts.size == 4 &&
                        parts[1] in listOf("audio", "video") &&
                        parts[2] == "media" &&
                        parts[3].toLongOrNull() != null
                )
            }
            val identity = if (current.imported) documentIdentity(original) else null
            val references =
                if (identity != null)
                    catalog.importedLocations().filter {
                        documentIdentity(it.uri.toUri()) == identity
                    }
                else emptyList()
            val ids = references.mapTo(mutableSetOf(current.id)) { it.id }
            app.requireOriginal(current, uri)
            verifyForDeletion(current, uri)
            val latest = catalog.get(current.id)
            if (latest == null || !latest.sameFileAs(current) || latest.missing)
                throw KavaError("Le fichier a changé. Suppression annulée.")
            currentCoroutineContext().ensureActive()
            withContext(NonCancellable) {
                val deleted =
                    if (media.imported) DocumentsContract.deleteDocument(resolver, uri)
                    else resolver.delete(uri, null, null) == 1
                if (!deleted)
                    throw KavaError("Impossible de supprimer le fichier. Le média reste dans Kava.")
                app.database.withTransaction {
                    if (keepLink) {
                        val latest = catalog.get(media.id) ?: return@withTransaction
                        catalog.update(latest.withoutLocalCopy())
                    } else ids.forEach { catalog.forget(it) }
                }
                ids.forEach(::clearArtwork)
                references.forEach { reference ->
                    val location = reference.uri.toUri()
                    if (!DocumentsContract.isTreeUri(location)) releaseGrant(location)
                }
                ids
            }
        }

    private data class Metadata(
        val title: String = "",
        val artist: String = "",
        val seconds: Long = 0,
        val hasPicture: Boolean = false,
        val number: Int = 0,
        val height: Int = 0, val bitrate: Int = 0, val sound: Int = -1,
        val album: String = "", val disc: Int = 0,
    )

    private fun probe(uri: Uri, checkPicture: Boolean = false): Metadata {
        val probe = MediaMetadataRetriever()
        return try {
            if (uri.scheme == ContentResolver.SCHEME_FILE) probe.setDataSource(uri.path)
            else probe.setDataSource(app, uri)
            Metadata(
                probe
                    .extractMetadata(MediaMetadataRetriever.METADATA_KEY_TITLE)
                    .orEmpty()
                    .take(400),
                probe
                    .extractMetadata(MediaMetadataRetriever.METADATA_KEY_ARTIST)
                    .orEmpty()
                    .take(200),
                (probe.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull()
                    ?: 0) / 1000,
                checkPicture && probe.embeddedPicture?.isNotEmpty() == true,
                taggedTrackNumber(
                    probe.extractMetadata(MediaMetadataRetriever.METADATA_KEY_CD_TRACK_NUMBER)
                ),
                height = probe.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT)?.toIntOrNull() ?: 0,
                bitrate = (probe.extractMetadata(MediaMetadataRetriever.METADATA_KEY_BITRATE)?.toLongOrNull()
                    ?.div(1000L)?.toInt() ?: 0),
                sound = if (probe.extractMetadata(MediaMetadataRetriever.METADATA_KEY_HAS_AUDIO) == "yes") 1 else 0,
                album = probe.extractMetadata(MediaMetadataRetriever.METADATA_KEY_ALBUM).orEmpty().take(200),
                disc = taggedTrackNumber(probe.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DISC_NUMBER)),
            )
        } catch (_: Exception) {
            Metadata()
        } finally {
            runCatching { probe.release() }
        }
    }

    // Older versions didn't record track tags. Limit backfill to actual playlist members.
    suspend fun readPlaylistTags() =
        withContext(Dispatchers.IO) {
            val updated = mutableListOf<Pair<ImportedLocation, Int>>()
            for (row in catalog.unprobedTracks()) {
                currentCoroutineContext().ensureActive()
                updated.add(row to probe(row.uri.toUri()).number)
                if (updated.size == 40) {
                    updateTags(updated)
                    updated.clear()
                }
            }
            if (updated.isNotEmpty()) updateTags(updated)
        }

    private suspend fun updateTags(rows: List<Pair<ImportedLocation, Int>>) {
        app.database.withTransaction {
            for ((row, number) in rows) catalog.saveTrackNumber(row.id, row.uri, number)
        }
        app.backups.changed()
    }

    // Only touch the still-private download. Failure to obtain or mux an image must
    // never invalidate the original audio or modify an existing file on the phone.
    // A cover is optional. Restrict the extra copy to currently free space, without
    // asking StorageManager to evict cached data from this app or any other app.
    @android.annotation.SuppressLint("UsableSpace")
    private suspend fun addDownloadCover(media: Media, file: File, info: Candidate, seconds: Long) {
        val id = Links.youTubeId(info.url) ?: Links.youTubeId(media.url) ?: return
        val dir = directory(media.id)
        if (file.parentFile != dir || file.extension !in setOf("mp3", "m4a")) return
        if (
            dir.freeForWork < file.length() + 32L * 1024 * 1024 || !app.transfers.permittedNetwork()
        )
            return
        val image = File(dir, "front.jpg")
        val tagged = File(dir, "tagged.${file.extension}")
        try {
            val bitmap = covers.load(id) ?: return
            currentCoroutineContext().ensureActive()
            image.outputStream().use { check(bitmap.compress(Bitmap.CompressFormat.JPEG, 92, it)) }
            withTimeoutOrNull(45_000) {
                app.engine.attachCover(file, image, tagged, info, id)
                val verified = probe(tagged.toUri(), checkPicture = true)
                if (verified.hasPicture && kotlin.math.abs(seconds - verified.seconds) <= 1) {
                    currentCoroutineContext().ensureActive()
                    android.system.Os.rename(tagged.path, file.path)
                }
            }
        } catch (_: Exception) {
            currentCoroutineContext().ensureActive()
        } finally {
            image.delete()
            tagged.delete()
        }
    }

    private fun persist(uri: Uri) {
        require(uri.scheme == ContentResolver.SCHEME_CONTENT)
        if (DocumentsContract.isTreeUri(uri) && DocumentsContract.isDocumentUri(app, uri)) {
            // Child URIs use the permission already persisted on their parent tree. Android
            // does not issue a second persistable grant for each individual child.
            val root = DocumentsContract.buildTreeDocumentUri(
                requireNotNull(uri.authority),
                DocumentsContract.getTreeDocumentId(uri),
            )
            if (resolver.persistedUriPermissions.any { it.uri == root && it.isReadPermission }) return
        }
        val read = Intent.FLAG_GRANT_READ_URI_PERMISSION
        try {
            resolver.takePersistableUriPermission(
                uri,
                read or Intent.FLAG_GRANT_WRITE_URI_PERMISSION,
            )
        } catch (_: SecurityException) {
            resolver.takePersistableUriPermission(uri, read)
        }
    }

    private fun releaseGrant(uri: Uri) {
        runCatching {
            val grant = resolver.persistedUriPermissions.firstOrNull { it.uri == uri } ?: return
            val flags =
                Intent.FLAG_GRANT_READ_URI_PERMISSION or
                    (if (grant.isWritePermission) Intent.FLAG_GRANT_WRITE_URI_PERMISSION else 0)
            resolver.releasePersistableUriPermission(uri, flags)
        }
    }

    // Android's persisted folder grants are the source of truth. A single-file
    // permission and a user-selected tree remain independent.
    suspend fun linkedFolders(): List<LinkedFolder> =
        withContext(Dispatchers.IO) {
            resolver.persistedUriPermissions
                .filter { it.isReadPermission && DocumentsContract.isTreeUri(it.uri) }
                .map { grant ->
                    val fallback =
                        DocumentsContract.getTreeDocumentId(grant.uri)
                            .substringAfterLast('/')
                            .substringAfterLast(':')
                    val name =
                        runCatching { DocumentFile.fromTreeUri(app, grant.uri)?.name }.getOrNull()
                    val label = kavaRoot(grant.uri)?.let { mediaPath(it, "").trimEnd('/') }
                    LinkedFolder(grant.uri, label ?: name ?: fallback.ifBlank { "Dossier" })
                }
                .sortedBy { it.name.searchKey() }
        }

    suspend fun detach(folder: LinkedFolder): Set<String> =
        withContext(Dispatchers.IO) {
            val treeId = DocumentsContract.getTreeDocumentId(folder.uri)
            val ids =
                app.database.withTransaction {
                    val matching =
                        catalog.imported().filter {
                            val uri = it.uri?.toUri() ?: return@filter false
                            uri.authority == folder.uri.authority &&
                                DocumentsContract.isTreeUri(uri) &&
                                DocumentsContract.getTreeDocumentId(uri) == treeId
                        }
                    matching.forEach { catalog.forget(it.id) }
                    matching.mapTo(hashSetOf()) { it.id }
                }
            ids.forEach(::clearArtwork)
            releaseGrant(folder.uri)
            app.backups.changed()
            ids
        }

    internal suspend fun kavaFolders(): Map<Kind, Uri> =
        withContext(Dispatchers.IO) {
            resolver.persistedUriPermissions
                .filter { it.isReadPermission }
                .mapNotNull { grant -> kavaRoot(grant.uri)?.let { it to grant.uri } }
                .toMap()
        }

    private suspend fun importOne(
        uri: Uri,
        folder: String,
        known: MutableSet<Pair<String, String>>,
    ): Boolean {
        val identity = documentIdentity(uri)
        if (identity != null && identity in known) return false
        if (catalog.byUri(uri.toString()) != null) return false
        val kind =
            when (resolver.getType(uri)?.substringBefore('/')) {
                "audio" -> Kind.AUDIO
                "video" -> Kind.VIDEO
                else -> return false
            }
        val name = displayName(uri) ?: return false
        val bytes =
            resolver.openAssetFileDescriptor(uri, "r")?.use { it.length.coerceAtLeast(0) }
                ?: return false
        catalog.insert(listOf(importedMedia(FoundMedia(uri, kind, name, folder, bytes, 0))))
        if (identity != null) known.add(identity)
        return true
    }

    internal suspend fun inspectDocument(uri: Uri): Media = withContext(Dispatchers.IO) {
        require(uri.scheme == "content")
        val name = displayName(uri) ?: throw KavaError("Fichier inaccessible.")
        val kind = when (resolver.getType(uri)?.substringBefore('/')) {
            "audio" -> Kind.AUDIO
            "video" -> Kind.VIDEO
            else -> throw KavaError("Sélectionne un fichier audio ou vidéo.")
        }
        val bytes = resolver.openAssetFileDescriptor(uri, "r")?.use { it.length.coerceAtLeast(0) }
            ?: throw KavaError("Ce fichier ne peut pas être ouvert.")
        val candidate = importedMedia(FoundMedia(uri, kind, name, "", bytes, 0))
        app.inspectAccess(candidate, uri, hash = true).takeUnless { it.missing }
            ?: throw KavaError("Ce fichier est vide ou a changé. Sélectionne-le à nouveau.")
    }

    internal suspend fun relink(
        original: Media, candidate: Media, acceptReplacement: Boolean = false,
    ) = withContext(Dispatchers.IO) {
        val uri = requireNotNull(candidate.uri).toUri()
        if (original.kind != candidate.kind) throw KavaError("Choisis le même type de média.")
        if (candidate.fileDigest.isEmpty() || app.inspectAccess(candidate, uri, hash = true).missing)
            throw KavaError("Le fichier a changé depuis la comparaison. Sélectionne-le à nouveau.")
        if (original.isDifferentEdition(candidate) && !acceptReplacement)
            throw KavaError("Ce fichier est différent. Confirme son remplacement pour continuer.")
        val identity = documentIdentity(uri)
        persist(uri)
        app.database.withTransaction {
            val duplicate = catalog.byUri(uri.toString())?.let { it.id != original.id } == true || identity != null && (
                catalog.importedLocations().any { it.id != original.id && documentIdentity(it.uri.toUri()) == identity } ||
                    catalog.publishedLocations().any { it.id != original.id && it.asDocument() == identity })
            if (duplicate) throw KavaError("Ce fichier a déjà une fiche. Compare les deux versions.")
            val current = catalog.get(original.id) ?: throw KavaError("Cette fiche a changé.")
            if (!current.sameFileAs(original))
                throw KavaError("Cette fiche a changé. Réessaie.")
            catalog.update(current.withVerifiedLink(candidate, acceptReplacement))
        }
        clearArtwork(original.id)
        app.backups.changed()
    }

    private fun importedMedia(file: FoundMedia): Media {
        val meta = probe(file.uri)
        val now = System.currentTimeMillis()
        return Media(
            url = "",
            title = meta.title.ifBlank { file.name.substringBeforeLast('.') },
            trackNumber = meta.number,
            creator = meta.artist,
            artist = meta.artist,
            album = meta.album,
            discNumber = meta.disc,
            actualHeight = meta.height,
            actualBitrate = meta.bitrate,
            actualSound = meta.sound,
            kind = file.kind,
            uri = file.uri.toString(),
            seconds = meta.seconds,
            fileName = file.name,
            folder = file.folder,
            size = file.bytes,
            imported = true,
            phase = Phase.READY,
            hidden = true,
            completed = file.modified.takeIf { it in 1..now } ?: now,
        )
    }

    suspend fun importDocuments(
        uris: List<Uri>, tree: Boolean, verifyKnown: Boolean = true,
        reviewed: (restored: Int, conflicts: Int) -> Unit = { _, _ -> },
    ): Pair<Int, Int> =
        withContext(Dispatchers.IO) {
            var added = 0
            var failed = 0
            var restored = 0
            var conflicts = 0
            // A tree and a single-document grant can refer to the same provider ID. Never
            // guess by filename alone, nor merge multiple old cards that share that ID.
            fun key(uri: Uri) = documentIdentity(uri) ?: ("" to uri.toString())
            // The automatic startup scan keeps the fast path for known entries. An explicit
            // reauthorization must also check a file silently replaced at the same address.
            val candidates = if (verifyKnown) catalog.allMedia().filter { row ->
                row.ready && row.uri?.startsWith("content://") == true &&
                    (row.missing || row.size > 0 || row.fileDigest.isNotEmpty())
            } else catalog.missingFiles()
            val toCheck = candidates.groupBy { row ->
                if (row.imported) key(requireNotNull(row.uri).toUri())
                else PublishedLocation(row.kind, row.folder, row.fileName).asDocument()
            }.toMutableMap()
            suspend fun recover(uri: Uri, found: FoundMedia? = null): Boolean {
                if (toCheck.isEmpty()) return false
                val matches = toCheck.remove(key(uri)) ?: return false
                val row = matches.singleOrNull() ?: run {
                    if (matches.any { it.missing }) conflicts++
                    return true
                }
                val previous = requireNotNull(row.uri)
                val sameUri = previous == uri.toString()
                val sameType = if (found != null) found.kind == row.kind else
                    resolver.getType(uri)?.substringBefore('/') == if (row.kind == Kind.AUDIO) "audio" else "video"
                val checked = when {
                    !sameType -> row.copy(missing = true)
                    found != null && row.fileDigest.isEmpty() && !row.missing ->
                        row.checkedLocation(found.bytes)
                    else -> app.inspectAccess(row, uri)
                }
                if (checked.missing) {
                    if (!row.missing) app.recordChecks(listOf(row to checked))
                    conflicts++
                    return true
                }
                if (!row.missing && sameUri) return true
                // Keep a valid MediaStore handle so Android still recognises Kava's own file.
                val keepOriginal = sameUri || (!row.imported || !row.missing) && try {
                    !app.inspectAccess(row, previous.toUri()).missing
                } catch (e: Exception) {
                    currentCoroutineContext().ensureActive()
                    false
                }
                if (keepOriginal && !row.missing) return true
                app.database.withTransaction {
                    val latest = catalog.get(row.id) ?: return@withTransaction
                    if (!latest.sameFileAs(row) || latest.missing != row.missing) return@withTransaction
                    catalog.update(latest.copy(
                        uri = if (keepOriginal) previous else uri.toString(),
                        imported = row.imported || !keepOriginal, missing = false,
                        size = checked.size, fileDigest = checked.fileDigest,
                    ))
                    restored++
                }
                return true
            }
            val known = hashSetOf<Pair<String, String>>()
            val incomplete = hashMapOf<Pair<String, String>, ImportedLocation>()
            for (location in catalog.importedLocations()) {
                val identity = documentIdentity(location.uri.toUri()) ?: continue
                known.add(identity)
                if (location.size == 0L) incomplete[identity] = location
            }
            catalog.publishedLocations().mapTo(known) { it.asDocument() }
            for (uri in uris.distinct()) {
                currentCoroutineContext().ensureActive()
                try {
                    if (
                        !tree &&
                            documentIdentity(uri) in known && key(uri) !in toCheck &&
                            catalog.byUri(uri.toString()) == null
                    )
                        continue
                    if (
                        !tree ||
                            resolver.persistedUriPermissions.none {
                                it.uri == uri && it.isReadPermission && it.isWritePermission
                            }
                    )
                        persist(uri)
                    if (!tree) {
                        if (!recover(uri) && importOne(uri, "", known)) added++
                        continue
                    }
                    if (kavaRoot(uri) != null) {
                        val batch = mutableListOf<Media>()
                        suspend fun flush() {
                            if (batch.isEmpty()) return
                            catalog.insert(batch)
                            added += batch.size
                            batch.clear()
                        }
                        // Older versions could index a file before the writer closed it.
                        val skip = if (incomplete.isEmpty() && toCheck.isEmpty()) known
                            else known - incomplete.keys - toCheck.keys
                        resolver.scanKavaFolder(uri, skip) { file ->
                            try {
                                val identity = requireNotNull(documentIdentity(file.uri))
                                val previous = incomplete[identity]
                                val recovered = recover(file.uri, file)
                                if (recovered) return@scanKavaFolder
                                if (previous == null) {
                                    if (identity in known) return@scanKavaFolder
                                    batch.add(importedMedia(file))
                                    known.add(identity)
                                } else if (previous.uri == file.uri.toString()) {
                                    val meta = probe(file.uri)
                                    catalog.repairImport(
                                        previous.id,
                                        previous.uri,
                                        file.bytes,
                                        meta.title.ifBlank { file.name.substringBeforeLast('.') },
                                        meta.artist,
                                        meta.seconds,
                                        meta.number,
                                    )
                                }
                            } catch (e: Exception) {
                                currentCoroutineContext().ensureActive()
                                failed++
                            }
                            if (batch.size >= 40) flush()
                        }
                        flush()
                        continue
                    }
                    val root =
                        DocumentFile.fromTreeUri(app, uri)
                            ?: throw IOException("Dossier indisponible")
                    val queue = ArrayDeque<DocumentFile>()
                    val seen = hashSetOf<String>()
                    queue.add(root)
                    while (queue.isNotEmpty()) {
                        val parent = queue.removeFirst()
                        if (!seen.add(parent.uri.toString())) continue
                        val folder = parent.name.orEmpty()
                        for (child in parent.listFiles()) {
                            currentCoroutineContext().ensureActive()
                            try {
                                if (child.isDirectory) queue.addLast(child)
                                else if (!recover(child.uri) && importOne(child.uri, folder, known)) added++
                            } catch (e: Exception) {
                                currentCoroutineContext().ensureActive()
                                failed++
                            }
                        }
                    }
                } catch (e: Exception) {
                    currentCoroutineContext().ensureActive()
                    failed++
                }
            }
            app.backups.changed()
            reviewed(restored, conflicts)
            added to failed
        }

    private fun artFile(id: String) = File(app.cacheDir, "covers/$id.jpg")

    internal fun phoneArtworkFile(media: Media): File? = media.phoneArtworkFile(app.cacheDir) { uri ->
        runCatching {
            app.checkUriPermission(
                uri.toUri(), Process.myPid(), Process.myUid(), Intent.FLAG_GRANT_READ_URI_PERMISSION,
            ) == PackageManager.PERMISSION_GRANTED
        }.getOrDefault(false)
    }

    private fun clearArtwork(id: String) {
        artFile(id).delete()
        clearShownArtwork(app.cacheDir, id)
    }

    // Resolve on display so a previously imported entry also gets its cover after an update.
    private suspend fun missingAudioArt(media: Media, uri: Uri, waitForNetwork: Boolean): Bitmap? {
        if (
            media.kind != Kind.AUDIO ||
                !media.imported ||
                media.thumbnail.isNotBlank() ||
                !media.fileName.endsWith(".mp3", true)
        )
            return null
        val id = resolver.openInputStream(uri)?.use(::mp3YouTubeId) ?: return null
        if (!waitForNetwork) return if (app.transfers.permittedNetwork()) covers.load(id) else null
        return networks
            .filterNotNull()
            .mapNotNull {
                currentCoroutineContext().ensureActive()
                if (!app.transfers.permittedNetwork()) null
                else
                    try {
                        covers.load(id)
                    } catch (_: IOException) {
                        null
                    }
            }
            .first()
    }

    private fun embeddedArtwork(
        kind: Kind, side: Int, source: (MediaMetadataRetriever) -> Unit,
    ): Bitmap? {
        val probe = MediaMetadataRetriever()
        return try {
            source(probe)
            if (kind == Kind.AUDIO) {
                probe.embeddedPicture?.let { data ->
                    val opts = BitmapFactory.Options().apply { inJustDecodeBounds = true }
                    BitmapFactory.decodeByteArray(data, 0, data.size, opts)
                    opts.inJustDecodeBounds = false
                    opts.inSampleSize = maxOf(1, maxOf(opts.outWidth, opts.outHeight) / side)
                    BitmapFactory.decodeByteArray(data, 0, data.size, opts)
                }
            } else probe.getScaledFrameAtTime(
                500_000, MediaMetadataRetriever.OPTION_CLOSEST_SYNC, side, side,
            )
        } finally { probe.release() }
    }

    private fun Bitmap.phoneJpeg(): ByteArray? {
        val max = maxOf(width, height)
        val thumbnail = if (max <= 512) this else scale(
            maxOf(1, width * 512 / max), maxOf(1, height * 512 / max), true,
        )
        return try {
            val output = ByteArrayOutputStream()
            if (thumbnail.compress(Bitmap.CompressFormat.JPEG, 84, output) && output.size() <= PHONE_ART_BYTES)
                output.toByteArray() else null
        } finally { if (thumbnail !== this) thumbnail.recycle() }
    }

    // Only a successful local display can create this derivative. The bitmap is
    // owned by Coil and must not be recycled or modified here.
    internal fun rememberShownArtwork(media: Media, bitmap: Bitmap) {
        app.scope.launch(artworkDispatcher) {
            try {
                val file = media.shownArtworkFile(app.cacheDir) ?: return@launch
                if (media.availableLocally && media.customCover.isEmpty() && artFile(media.id).isFile) return@launch
                if (file.length() > 0L || bitmap.isRecycled) return@launch
                val bytes = bitmap.phoneJpeg() ?: return@launch
                // The metadata editor can also preview a cover before the user saves it.
                if (catalog.get(media.id)?.shownArtworkFile(app.cacheDir) != file) return@launch
                val folder = file.parentFile ?: return@launch
                folder.mkdirs()
                val pending = File.createTempFile("shown-", ".tmp", folder)
                try {
                    pending.writeBytes(bytes)
                    if (pending.renameTo(file)) {
                        folder.listFiles()?.forEach { if (it != file && it.extension == "jpg") it.delete() }
                        NearbyPhoneService.artworkChanged(media.id)
                    }
                } finally { pending.delete() }
            } catch (_: Exception) { currentCoroutineContext().ensureActive() }
        }
    }

    private fun cachedPhoneArtwork(file: File): Bitmap? = runCatching {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeFile(file.path, bounds)
        if (bounds.outMimeType !in setOf("image/jpeg", "image/png", "image/webp") ||
            bounds.outWidth !in 1..4096 || bounds.outHeight !in 1..4096) return null
        bounds.inJustDecodeBounds = false
        bounds.inSampleSize = maxOf(1, maxOf(bounds.outWidth, bounds.outHeight) / 512)
        BitmapFactory.decodeFile(file.path, bounds)
    }.getOrNull()

    // Pre-upgrade rows can have only a Coil disk entry. Opening a snapshot
    // never runs a fetcher, follows a redirect or leaves the device.
    @OptIn(coil.annotation.ExperimentalCoilApi::class)
    private fun previousWebCover(media: Media): Bitmap? {
        if (media.customCover.isNotEmpty()) return null
        val url = media.thumbnail.takeIf { it.startsWith("https://") || it.startsWith("http://") } ?: return null
        return app.imageLoader.diskCache?.openSnapshot(url)?.use { entry ->
            val image = entry.data.toFile()
            if (image.length() in 1..8L * 1024 * 1024) cachedPhoneArtwork(image) else null
        }
    }

    // NearbyPhoneRead verifies the selected file and access before and after this
    // call. localArt() may use a provider or the Internet and must not run here.
    internal suspend fun phoneArtwork(fd: FileDescriptor?, media: Media): ByteArray? =
        withContext(artworkDispatcher) {
            if (!media.phoneStreamable) return@withContext null
            try {
                val cached = phoneArtworkFile(media)
                val image = cached?.let(::cachedPhoneArtwork)
                    ?: fd?.let { descriptor ->
                        runCatching { embeddedArtwork(media.kind, 512) { it.setDataSource(descriptor) } }.getOrNull()
                    }
                    ?: previousWebCover(media) ?: return@withContext null
                val jpeg = try { image.phoneJpeg() } finally { image.recycle() }
                val row = catalog.get(media.id) ?: return@withContext null
                jpeg.takeIf { row.samePhoneSourceAs(media) && row.phoneStreamable &&
                    row.customCover == media.customCover && row.thumbnail == media.thumbnail &&
                    (row.customCover.isEmpty() || cached == phoneArtworkFile(row)) }
            } catch (_: Exception) {
                currentCoroutineContext().ensureActive()
                null
            }
        }

    /** Keep thumbnails local for playback without a network connection. */
    suspend fun localArt(media: Media, waitForNetwork: Boolean = false): File? =
        withContext(artworkDispatcher) {
            val uri = media.uri?.toUri() ?: return@withContext null
            val cached = artFile(media.id)
            if (cached.length() > 0L) return@withContext cached
            // On fast alphabet jumps the row usually leaves composition before this
            // delay expires. Avoid opening decoders for artwork never shown.
            kotlinx.coroutines.delay(85)
            val bitmap =
                runCatching { resolver.loadThumbnail(uri, Size(640, 640), null) }.getOrNull()
                    ?: runCatching { embeddedArtwork(media.kind, 640) { it.setDataSource(app, uri) } }.getOrNull()
                    ?: runCatching { missingAudioArt(media, uri, waitForNetwork) }
                        .getOrElse {
                            currentCoroutineContext().ensureActive()
                            null
                        }
                    ?: return@withContext null
            runCatching {
                    cached.parentFile?.mkdirs()
                    val pending = File.createTempFile("cover-", ".tmp", cached.parentFile)
                    try {
                        pending.outputStream().use {
                            check(bitmap.compress(Bitmap.CompressFormat.JPEG, 87, it))
                        }
                        check(pending.renameTo(cached))
                        NearbyPhoneService.artworkChanged(media.id)
                    } finally {
                        pending.delete()
                    }
                    cached
                }
                .getOrNull()
        }
}
