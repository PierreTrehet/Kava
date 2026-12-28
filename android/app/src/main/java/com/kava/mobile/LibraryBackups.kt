package com.kava.mobile

import android.content.ContentValues
import android.net.Uri
import android.os.Environment
import android.provider.MediaStore
import android.provider.MediaStore.MediaColumns
import androidx.core.content.edit
import androidx.core.net.toUri
import java.io.ByteArrayOutputStream
import java.io.FileNotFoundException
import java.io.IOException
import java.security.MessageDigest
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.collect
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

internal val backupPath
    get() = Environment.DIRECTORY_DOWNLOADS + "/Kava/"

internal data class ArchiveStatus(
    val enabled: Boolean,
    val lastFile: String,
    val problem: Boolean = false,
    val saving: Boolean = false,
)

/**
 * Only local, human-readable library data goes to shared storage. No account or storage-wide
 * permissions. The previously published copy stays intact until the complete next snapshot can be
 * read back from the provider.
 */
internal class LibraryBackups(private val app: Kava) {
    private val resolver
        get() = app.contentResolver

    private val prefs = app.getSharedPreferences("library-archives", 0)
    private val requests = Channel<Unit>(Channel.CONFLATED)
    private val lock = Mutex()
    private val downloads = MediaStore.Downloads.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
    val status = MutableStateFlow(state())

    private fun state() =
        ArchiveStatus(
            prefs.getBoolean("automatic", true),
            prefs.getString("lastName", "").orEmpty(),
        )

    fun start() {
        app.scope.launch(Dispatchers.IO) {
            app.recovered.await()
            app.database.invalidationTracker
                .createFlow("playlists", "members", "waiting_members", "waiting_folders", "playlist_groups", "bookmarks", "waiting_states")
                .collect {
                    changed()
                    try {
                        app.files.readPlaylistTags()
                    } catch (e: CancellationException) {
                        throw e
                    } catch (_: Exception) {
                        /* A tag failure cannot interrupt future backups. */
                    }
                }
        }
        app.scope.launch(Dispatchers.IO) {
            app.recovered.await()
            for (event in requests) {
                try {
                    reconcile()
                    save(manual = false)
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Exception) {
                    status.value = state().copy(problem = true)
                }
            }
        }
    }

    fun changed() {
        requests.trySend(Unit)
    }

    suspend fun enable(value: Boolean) =
        withContext(Dispatchers.IO) {
            lock.withLock {
                prefs.edit(commit = true) { putBoolean("automatic", value) }
                status.value = state()
            }
            if (value) changed()
        }

    private fun grants() =
        resolver.persistedUriPermissions
            .filter { it.isReadPermission }
            .mapTo(hashSetOf()) { it.uri.toString() }

    private suspend fun reconcile() {
        if (
            app.catalog.waitingMembers().isNotEmpty() || app.catalog.waitingFolders().isNotEmpty() ||
                app.database.extras().waitingStates().isNotEmpty()
        ) {
            app.database.attachWaiting(grants())
        }
    }

    suspend fun restore(archive: LibraryArchive): Int =
        withContext(Dispatchers.IO) {
            lock.withLock {
                val count = app.database.restoreArchive(archive, grants())
                val options = app.options.value
                if (options.folder.isBlank() && archive.folder.isNotBlank()) {
                    withContext(Dispatchers.Main.immediate) {
                        if (app.options.value.folder.isBlank())
                            app.configure(app.options.value.copy(folder = archive.folder))
                    }
                }
                changed()
                count
            }
        }

    private fun readBounded(uri: Uri): ByteArray {
        require(uri.scheme == "content")
        val input = resolver.openInputStream(uri) ?: throw FileNotFoundException()
        return input.use {
            val out = ByteArrayOutputStream()
            val buffer = ByteArray(32 * 1024)
            while (true) {
                val n = it.read(buffer)
                if (n < 0) break
                if (out.size() + n > MAX_ARCHIVE_BYTES) throw IOException("Archive too large")
                out.write(buffer, 0, n)
            }
            out.toByteArray()
        }
    }

    suspend fun preview(uri: Uri): LibraryArchive =
        withContext(Dispatchers.IO) { readLibraryArchive(readBounded(uri)) }

    suspend fun save(manual: Boolean): String =
        withContext(Dispatchers.IO) {
            lock.withLock {
                if (!manual && !state().enabled) return@withLock ""
                try {
                    val folders =
                        app.files.linkedFolders().map { ArchivedFolder(it.uri.toString(), it.name) }
                    val archive = app.database.captureArchive(app.options.value.folder, folders)
                    if (archive.empty && !manual && state().lastFile.isBlank()) return@withLock ""
                    val bytes = archive.encodeArchive()
                    val digest = sha(bytes)
                    if (!manual && prefs.getString("lastDigest", null) == digest && lastExists()) {
                        status.value = state()
                        return@withLock state().lastFile
                    }
                    // Fail closed on invalid identifiers instead of rotating a useful snapshot
                    // away.
                    check(readLibraryArchive(bytes) == archive)
                    status.value = state().copy(saving = true)
                    val stamp = SimpleDateFormat("yyyyMMdd-HHmmss-SSS", Locale.US).format(Date())
                    val name = "Kava-$stamp-" + archive.playlists.size + "-playlists.json"
                    val uri = write(name, bytes)
                    remember(uri, name, digest, manual)
                    status.value = state()
                    name
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    status.value = state().copy(problem = true)
                    throw e
                }
            }
        }

    private fun sha(data: ByteArray): String =
        android.util.Base64.encodeToString(
            MessageDigest.getInstance("SHA-256").digest(data),
            android.util.Base64.NO_WRAP,
        )

    private fun write(name: String, data: ByteArray): Uri {
        val values =
            ContentValues().apply {
                put(MediaColumns.DISPLAY_NAME, name)
                put(MediaColumns.RELATIVE_PATH, backupPath)
                put(MediaColumns.MIME_TYPE, "application/json")
                put(MediaColumns.IS_PENDING, 1)
            }
        val uri = resolver.insert(downloads, values) ?: throw IOException("Backup creation")
        var exposed = false
        try {
            val stream = resolver.openOutputStream(uri, "w") ?: throw IOException("Backup stream")
            stream.use { it.write(data) }
            check(data.contentEquals(readBounded(uri)))
            values.clear()
            values.put(MediaColumns.IS_PENDING, 0)
            check(resolver.update(uri, values, null, null) == 1)
            exposed = true
            return uri
        } finally {
            if (!exposed) runCatching { resolver.delete(uri, null, null) }
        }
    }

    private fun unchangedLocation(uri: Uri, name: String): Boolean {
        val parts = uri.pathSegments
        if (
            uri.scheme != "content" ||
                uri.authority != MediaStore.AUTHORITY ||
                parts.size != 3 ||
                parts.dropLast(1) != downloads.pathSegments ||
                parts.last().toLongOrNull() == null
        )
            return false
        val columns =
            arrayOf(MediaColumns.DISPLAY_NAME, MediaColumns.RELATIVE_PATH, MediaColumns.IS_PENDING)
        return resolver.query(uri, columns, null, null, null)?.use {
            it.moveToFirst() &&
                it.getString(0) == name &&
                it.getString(1).trimEnd('/') == backupPath.trimEnd('/') &&
                it.getInt(2) == 0
        } == true
    }

    private fun lastExists(): Boolean {
        val file = prefs.getString("lastUri", null)?.toUri() ?: return false
        return runCatching {
                unchangedLocation(file, state().lastFile) &&
                    sha(readBounded(file)) == prefs.getString("lastDigest", null)
            }
            .getOrDefault(false)
    }

    // Rotate only automatic copies created by this installation. Never touch
    // a renamed, edited, moved, imported or explicitly saved file.
    private fun remember(uri: Uri, name: String, digest: String, manual: Boolean) {
        val old = prefs.getString("previousUri", null)?.toUri()
        val oldName = prefs.getString("previousName", null)
        val oldDigest = prefs.getString("previousDigest", null)
        val keep = prefs.getBoolean("lastManual", false)
        val updated =
            prefs
                .edit()
                .apply {
                    if (!keep) {
                        putString("previousUri", prefs.getString("lastUri", null))
                        putString("previousName", prefs.getString("lastName", null))
                        putString("previousDigest", prefs.getString("lastDigest", null))
                    }
                    putString("lastUri", uri.toString())
                    putString("lastName", name)
                    putString("lastDigest", digest)
                    putBoolean("lastManual", manual)
                }
                .commit()
        check(updated)
        if (!keep && old != null && old != uri && oldName != null && oldDigest != null) {
            runCatching {
                if (unchangedLocation(old, oldName) && sha(readBounded(old)) == oldDigest)
                    resolver.delete(old, null, null)
            }
        }
    }
}
