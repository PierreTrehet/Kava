package com.kava.mobile

import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.FactCheck
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.core.net.toUri
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.room.withTransaction
import java.io.InputStream
import java.security.MessageDigest
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

internal data class FileEvidence(val bytes: Long, val digest: String)

internal suspend fun InputStream.fileEvidence(): FileEvidence {
    val digest = MessageDigest.getInstance("SHA-256")
    val buffer = ByteArray(256 * 1024)
    var bytes = 0L
    while (true) {
        currentCoroutineContext().ensureActive()
        val n = read(buffer)
        if (n < 0) break
        bytes += n
        digest.update(buffer, 0, n)
    }
    return FileEvidence(bytes, digest.digest().hexDigest())
}

internal fun ByteArray.hexDigest(): String =
    joinToString("") { (it.toInt() and 255).toString(16).padStart(2, '0') }

internal suspend fun InputStream.digestBytes(): String = fileEvidence().digest

/** A newly granted document can have reused the old path. Compare its known characteristics. */
internal fun Media.matchesRecoveredFile(bytes: Long, digest: String): Boolean {
    if (bytes == 0L || bytes > 0L && size > 0L && bytes != size) return false
    if (fileDigest.isNotEmpty()) return fileDigest == digest
    return bytes > 0L
}

// Keep the original evidence if the file changed without an intermediate access error.
// An unknown descriptor length is common for streamed document providers.
internal fun Media.checkedLocation(length: Long, evidence: FileEvidence? = null): Media {
    val bytes = evidence?.bytes ?: length
    if ((length >= 0 && length != bytes) || !matchesRecoveredFile(bytes, evidence?.digest.orEmpty()))
        return copy(missing = true)
    return copy(missing = false, size = bytes, fileDigest = evidence?.digest ?: fileDigest)
}

internal fun Media.isDifferentEdition(candidate: Media): Boolean =
    (size > 0 && candidate.size > 0 && size != candidate.size) ||
        (fileDigest.isNotEmpty() && fileDigest != candidate.fileDigest)

internal fun Media.withVerifiedLink(candidate: Media, acceptReplacement: Boolean): Media {
    if (!candidate.availableLocally || candidate.kind != kind || candidate.size <= 0 ||
        candidate.fileDigest.isEmpty()) throw KavaError("Ce fichier n’a pas pu être vérifié.")
    if (isDifferentEdition(candidate) && !acceptReplacement)
        throw KavaError("Le fichier est différent. Compare les deux éditions avant de le relier.")
    return copy(
        uri = candidate.uri, fileName = candidate.fileName, folder = "", size = candidate.size,
        imported = true, missing = false, fileDigest = candidate.fileDigest,
        actualHeight = candidate.actualHeight, actualBitrate = candidate.actualBitrate,
        actualSound = candidate.actualSound, seconds = candidate.seconds.takeIf { it > 0 } ?: seconds,
    )
}

internal fun Media.sameFileAs(before: Media): Boolean =
    ready && id == before.id && uri == before.uri && kind == before.kind &&
        size == before.size && fileDigest == before.fileDigest && fileName == before.fileName &&
        folder == before.folder && imported == before.imported

internal suspend fun Kava.inspectAccess(row: Media, uri: Uri, hash: Boolean = false): Media {
    val length =
        contentResolver.openAssetFileDescriptor(uri, "r")?.use { it.length }
            ?: throw java.io.IOException()
    if (length == 0L || length > 0 && row.size > 0 && length != row.size)
        return row.copy(missing = true)
    val evidence =
        if (hash || length < 0 || row.fileDigest.isNotEmpty()) {
            contentResolver.openInputStream(uri)?.use { it.fileEvidence() }
                ?: throw java.io.IOException()
        } else null
    return row.checkedLocation(length, evidence)
}

// The reader can run for minutes. Keep concurrent edits, including deliberate replacements
// at the very same URI. Never hold a Room transaction while reading media bytes.
internal suspend fun Kava.recordChecks(changes: List<Pair<Media, Media>>) {
    database.withTransaction {
        for ((before, checked) in changes) {
            val latest = catalog.get(before.id) ?: continue
            if (!latest.sameFileAs(before) || latest.missing != before.missing) continue
            catalog.update(latest.copy(
                missing = checked.missing, fileDigest = checked.fileDigest, size = checked.size,
            ))
        }
    }
}

internal suspend fun Kava.rejectChanged(row: Media): Nothing {
    recordChecks(listOf(row to row.copy(missing = true)))
    throw KavaError("Ce fichier a changé. Utilise « Relier le fichier » pour comparer les éditions.")
}

internal suspend fun Kava.requireOriginal(row: Media, uri: Uri = requireNotNull(row.uri).toUri()) {
    if (row.missing || inspectAccess(row, uri).missing) rejectChanged(row)
}

internal suspend fun Kava.checkLocations(
    rows: List<Media>,
    hash: Boolean = false,
    progress: (Int, Int) -> Unit = { _, _ -> },
): List<Media> =
    withContext(Dispatchers.IO) {
        val local =
            rows
                .filter { it.ready && it.uri?.startsWith("content://") == true }
                .distinctBy { it.id }
        val pending = mutableListOf<Pair<Media, Media>>()
        suspend fun flush() {
            if (pending.isEmpty()) return
            recordChecks(pending)
            pending.clear()
        }
        val result = mutableListOf<Media>()
        for ((index, row) in local.withIndex()) {
            currentCoroutineContext().ensureActive()
            val uri = requireNotNull(row.uri).toUri()
            val value =
                try {
                    inspectAccess(row, uri, hash)
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Exception) {
                    row.copy(missing = true)
                }
            if (value != row) pending.add(row to value)
            if (pending.size >= 100) flush()
            result.add(value)
            if (hash || row.fileDigest.isNotEmpty() || index % 50 == 0 || index == local.lastIndex)
                withContext(Dispatchers.Main) { progress(index + 1, local.size) }
        }
        flush()
        result
    }

@Composable
internal fun IndexStatus(model: KavaModel, rows: List<Media>, close: () -> Unit) {
    val folders by
        produceState(emptyList<LinkedFolder>(), model.importing) {
            value = model.app.files.linkedFolders()
        }
    val scope = rememberCoroutineScope()
    var task by remember { mutableStateOf<Job?>(null) }
    var state by remember { mutableStateOf("") }
    val unavailable = rows.filter { it.missing }
    KavaSheet(close) {
        SectionTitle("État de l’index") { TextAction("Retour", onClick = close) }
        LazyColumn {
            item {
                ItemText(
                    countLabel(rows.size, "fiche"),
                    countLabel(unavailable.size, "fichier à relier", "fichiers à relier"),
                )
                if (task == null)
                    SheetAction(
                        Icons.AutoMirrored.Outlined.FactCheck,
                        "Vérifier les accès",
                        "Les fichiers manquants garderont leur fiche.",
                    ) {
                        task =
                            scope.launch {
                                try {
                                    val results =
                                        model.app.checkLocations(rows) { i, total ->
                                            state = "$i sur $total"
                                        }
                                    state =
                                        countLabel(
                                            results.size,
                                            "fichier vérifié",
                                            "fichiers vérifiés",
                                        )
                                } finally {
                                    task = null
                                }
                            }
                    }
                else TextAction("Arrêter la vérification", Icons.Outlined.Stop) { task?.cancel() }
                if (state.isNotEmpty()) Text(state, style = type(13), color = Muted)
                if (folders.isNotEmpty()) SectionTitle("Dossiers autorisés")
            }
            items(folders) { folder ->
                SheetAction(
                    Icons.Outlined.Refresh,
                    folder.name,
                    if (model.importing) "Actualisation…" else "Actualiser ce dossier",
                ) {
                    if (!model.importing)
                        model.import(listOf(folder.uri), tree = true) { state = it }
                }
            }
            items(unavailable, key = { it.id }) { row ->
                ExploreRow(row, "À relier · " + row.fileName) {
                    close()
                    model.menu = row
                }
            }
        }
    }
}

@Composable
internal fun RelinkDocument(model: KavaModel, media: Media, close: () -> Unit) {
    var replacement by remember { mutableStateOf<Media?>(null) }
    var error by remember { mutableStateOf("") }
    var verifying by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    val picker =
        rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri: Uri? ->
            if (uri != null)
                scope.launch {
                    replacement = null
                    verifying = true
                    error = ""
                    try {
                        replacement = model.app.files.inspectDocument(uri)
                    } catch (e: CancellationException) {
                        throw e
                    } catch (e: Exception) {
                        error = e.userMessage()
                    } finally {
                        verifying = false
                    }
                }
        }
    KavaSheet(close) {
        SectionTitle("Relier un fichier") { TextAction("Fermer", onClick = close) }
        ItemText(
            media.fileName,
            media.title + " · " + duration(media.seconds) + " · " + fileSize(media.size),
        )
        if (verifying) {
            LinearProgressIndicator(Modifier.fillMaxWidth())
            StudioHelp("Vérification du fichier…")
        } else
            SheetAction(Icons.Outlined.FileOpen, "Choisir le fichier à comparer") {
                picker.launch(arrayOf(if (media.kind == Kind.AUDIO) "audio/*" else "video/*"))
            }
        if (error.isNotBlank()) Text(error, style = type(14), color = Danger)
        replacement?.let { row ->
            val different = media.isDifferentEdition(row)
            ItemText(
                row.fileName,
                row.title + " · " + duration(row.seconds) + " · " + fileSize(row.size),
            )
            Text(
                when {
                    different ->
                        "Le contenu est différent. Tu peux associer cette autre édition à ta fiche. La position et les playlists seront conservées. Aucun fichier ne sera effacé."
                    media.fileDigest.isNotEmpty() -> "L’empreinte correspond au fichier d’origine."
                    row.seconds != media.seconds -> "La durée diffère. Vérifie qu’il s’agit de la bonne édition."
                    else -> "Empreinte d’origine inconnue. Vérifie le titre, la durée et le poids."
                },
                Modifier.padding(vertical = 12.dp),
                style = type(14),
                color = if (different || media.fileDigest.isEmpty()) Danger else Green,
            )
            MainButton(
                if (different) "Associer cette autre édition" else "Relier en conservant ma fiche",
                Icons.Outlined.Link,
                !verifying,
                modifier = Modifier.fillMaxWidth(),
            ) {
                verifying = true
                scope.launch {
                    try {
                        model.app.files.relink(media, row, acceptReplacement = different)
                        model.app.catalog.get(media.id)?.let { model.refreshLocations(listOf(it)) }
                        close()
                        model.message("Fichier relié. La position et les playlists sont conservées.")
                    } catch (e: CancellationException) {
                        throw e
                    } catch (e: Exception) {
                        error = e.userMessage()
                    } finally {
                        verifying = false
                    }
                }
            }
        }
    }
}

@Composable
internal fun DuplicateBrowser(model: KavaModel, rows: List<Media>, close: () -> Unit) {
    val pairs by
        produceState(emptyList(), rows) {
            value = withContext(Dispatchers.Default) { compareLibrary(rows) }
        }
    var selected by remember { mutableStateOf<Comparison?>(null) }
    val scope = rememberCoroutineScope()
    var task by remember { mutableStateOf<Job?>(null) }
    var progress by remember { mutableStateOf("") }
    val playlists by model.playlists.collectAsStateWithLifecycle()
    val members by model.members.collectAsStateWithLifecycle()
    var retain by remember { mutableStateOf<Pair<Media, Media>?>(null) }
    val pair = selected
    KavaSheet({ if (pair != null) selected = null else close() }) {
        SectionTitle(pair?.relation?.label ?: "Doublons et versions") {
            TextAction("Retour") { if (selected != null) selected = null else close() }
        }
        if (pair == null) {
            LazyColumn {
                item {
                    if (task == null)
                        SheetAction(
                            Icons.Outlined.Fingerprint,
                            "Vérifier les copies identiques",
                            "Comparer les octets des fichiers de même poids. La lecture peut prendre quelques minutes.",
                        ) {
                            task =
                                scope.launch {
                                    try {
                                        val targets =
                                            rows
                                                .filter { it.availableLocally && it.size > 0 }
                                                .groupBy { it.size }
                                                .values
                                                .filter { it.size > 1 }
                                                .flatten()
                                        model.app.checkLocations(targets, true) { i, total ->
                                            progress = "$i sur $total"
                                        }
                                        progress =
                                            countLabel(
                                                targets.size,
                                                "fichier comparé",
                                                "fichiers comparés",
                                            )
                                    } finally {
                                        task = null
                                    }
                                }
                        }
                    else TextAction("Arrêter", Icons.Outlined.Stop) { task?.cancel() }
                    if (progress.isNotBlank()) Text(progress, style = type(13), color = Muted)
                    if (pairs.isEmpty())
                        Text("Aucune paire repérée.", style = type(14), color = Muted)
                }
                items(pairs, key = { it.other.id }) { item ->
                    SheetAction(
                        Icons.Outlined.Compare,
                        item.relation.label,
                        item.first.title + " · " + item.other.title,
                    ) {
                        selected = item
                    }
                }
            }
        } else
            LazyColumn {
                item {
                    Text(
                        "Aucune fusion automatique. Les fichiers sont conservés.",
                        style = type(14),
                        color = Muted,
                    )
                    Row(
                        Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        for ((first, other) in
                            listOf(pair.first to pair.other, pair.other to pair.first)) Column(
                            Modifier.weight(1f),
                            verticalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            Art(first, Modifier.fillMaxWidth().aspectRatio(1.35f))
                            Text(first.title, style = type(15, 750))
                            Text(
                                first.detail + " · " + fileSize(first.size),
                                style = type(13),
                                color = Muted,
                            )
                            Text(
                                qualityDescription(first.choice(), first.candidate(), first),
                                style = type(12),
                                color = Muted,
                            )
                            val ids =
                                members.filter { it.mediaId == first.id }.map { it.playlistId }
                            Text(
                                playlists
                                    .filter { it.id in ids }
                                    .joinToString { it.name }
                                    .ifBlank { "Sans playlist" },
                                style = type(13),
                                color = Green,
                            )
                            if (first.playable)
                                TextAction("Écouter ou voir") { model.play(first, show = false) }
                            TextAction("Garder ses listes") { retain = first to other }
                        }
                    }
                }
            }
    }
    retain?.let { (first, second) ->
        Confirm(
            "Réaffecter les playlists ?",
            "« " +
                first.title +
                " » reprendra les playlists et le favori de l’autre fiche. Aucun fichier ne sera effacé.",
            "Réaffecter",
            { retain = null },
        ) {
            model.action {
                model.app.database.reassign(first.id, second.id)
                model.app.backups.changed()
                model.message(
                    "Classement réaffecté. Tu peux comparer à nouveau avant de supprimer une copie."
                )
                retain = null
                selected = null
            }
        }
    }
}
