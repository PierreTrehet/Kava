@file:androidx.annotation.OptIn(androidx.media3.common.util.UnstableApi::class)
@file:OptIn(coil.annotation.ExperimentalCoilApi::class)

package com.kava.mobile

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import coil.imageLoader
import java.io.File
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

private data class TravelCheck(val review: OfflineReview, val free: Long, val missing: Int)

@Composable
internal fun CheckOffline(
    model: KavaModel,
    lists: List<PlaylistSummary>,
    choose: @Composable () -> Unit,
    back: () -> Unit,
    close: () -> Unit,
) {
    var minutes by rememberSaveable { mutableStateOf("") }
    var gigabytes by rememberSaveable { mutableStateOf("") }
    var revision by remember { mutableIntStateOf(0) }
    val rows = remember(lists) { lists.flatMap { it.entries }.distinctBy { it.id } }
    // The check itself updates the missing flag. Do not start another pass on that change.
    val keys = remember(rows) { rows.map { listOf(it.id, it.uri, it.size, it.phase, it.fileDigest) } }
    var checking by remember { mutableStateOf("") }
    var failure by remember { mutableStateOf("") }
    val checked by
        produceState<Pair<List<Media>, Long>?>(null, keys, revision) {
            value = null
            failure = ""
            if (lists.isEmpty()) return@produceState
            try {
                val local =
                    model.app
                        .checkLocations(rows) { i, n -> checking = "$i sur $n" }
                        .associateBy { it.id }
                val free = withContext(Dispatchers.IO) { model.app.filesDir.freeForWork }
                value = rows.map { local[it.id] ?: it } to free
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                failure = "Vérification incomplète. Autorise les dossiers puis réessaie."
            }
        }
    val seconds = minutes.toLongOrNull()?.takeIf { it > 0 }?.times(60)
    val bytes =
        gigabytes
            .replace(',', '.')
            .toDoubleOrNull()
            ?.takeIf { it > 0 }
            ?.times(1_000_000_000)
            ?.toLong()
    val invalid = minutes.isNotEmpty() && seconds == null || gigabytes.isNotEmpty() && bytes == null
    val result =
        remember(checked, seconds, bytes, lists) {
            checked?.let { (current, free) ->
                TravelCheck(
                    offlineReview(current, seconds, bytes),
                    free,
                    lists.sumOf { it.missing },
                )
            }
        }
    val ready = result?.review
    StudioSheet("Prête hors ligne ?", back) {
        LazyColumn(Modifier.weight(1f, false)) {
            item { choose() }
            if (lists.isNotEmpty())
                item {
                    StudioHelp(
                        "Kava vérifie l’accès, la taille et les empreintes déjà connues. Un titre partagé entre plusieurs listes ne compte qu’une fois."
                    )
                    Row(
                        Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        OutlinedTextField(
                            minutes,
                            { minutes = it.filter(Char::isDigit).take(6) },
                            label = { Text("Minutes") },
                            singleLine = true,
                            shape = Round,
                            modifier = Modifier.weight(1f),
                            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                        )
                        OutlinedTextField(
                            gigabytes,
                            {
                                gigabytes =
                                    it.filter { c -> c.isDigit() || c == ',' || c == '.' }.take(8)
                            },
                            label = { Text("Go") },
                            singleLine = true,
                            shape = Round,
                            modifier = Modifier.weight(1f),
                            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                        )
                    }
                    StudioHelp(
                        if (invalid) "Utilise un nombre positif ou laisse le champ vide."
                        else
                            "Limites facultatives. Les titres sans durée ou taille connue sont exclus si la limite correspondante est active.",
                        invalid,
                    )
                    if (failure.isNotEmpty()) StudioHelp(failure, true)
                    else if (ready == null) {
                        LinearProgressIndicator(Modifier.fillMaxWidth())
                        StudioHelp("Vérification des accès · $checking")
                    }
                }
            if (result != null && ready != null && !invalid) {
                val blocked = ready.estimate.insufficient(result.free)
                val access = ready.access.count { it.missing || it.ready }
                val transfers = ready.access.size - access
                item {
                    SectionTitle(countLabel(ready.ready.size, "titre local", "titres locaux")) {
                        ActionIcon(Icons.Outlined.Refresh, "Revérifier les accès") { revision++ }
                    }
                    val info =
                        listOfNotNull(
                            countLabel(
                                ready.downloads.size,
                                "lien à télécharger",
                                "liens à télécharger",
                            ),
                            (access + result.missing).takeIf { it > 0 }?.let { "$it à relier" },
                            transfers.takeIf { it > 0 }?.let { "$it transferts en attente" },
                            ready.excluded.size.takeIf { it > 0 }?.let { "$it hors budget" },
                        )
                    Text(info.joinToString(" · "), style = type(15, 700))
                    if (ready.downloads.isNotEmpty()) {
                        StudioHelp(ready.estimate.summary(result.free), blocked)
                        if (blocked)
                            StudioHelp(
                                "Espace insuffisant. Réduis le budget ou choisis moins de playlists.",
                                true,
                            )
                        if (ready.estimate.unknown > 0)
                            StudioHelp(
                                "Certaines tailles restent inconnues. L’espace nécessaire peut augmenter."
                            )
                        MainButton(
                            "Télécharger la sélection",
                            Icons.Outlined.Download,
                            !blocked && !model.saving,
                            Modifier.fillMaxWidth(),
                        ) {
                            model.keepSelection(ready.downloads)
                            close()
                        }
                    } else if (
                        ready.ready.isNotEmpty() && ready.access.isEmpty() && result.missing == 0
                    ) {
                        StudioHelp(
                            "Les fichiers sélectionnés sont accessibles. Aucune copie supplémentaire nécessaire."
                        )
                    }
                    if (ready.selection.isNotEmpty()) {
                        Spacer(Modifier.height(8.dp))
                        SaveStaticPlaylist(
                            model,
                            ready.selection,
                            "Sélection à emporter",
                            "Garder cette sélection",
                            close,
                        )
                    }
                    if (result.missing > 0)
                        StudioHelp(
                            "Certaines références attendent leur dossier. Rouvre la playlist pour les retrouver."
                        )
                }
                items(
                    ready.access + ready.downloads + ready.excluded + ready.ready,
                    key = { it.id },
                ) { item ->
                    val detail =
                        when {
                            item.missing -> "Accès à vérifier"
                            !item.ready -> item.phase.label
                            item in ready.excluded -> "Hors budget ou information inconnue"
                            item.onlineOnly ->
                                "En ligne · " +
                                    if (item.estimatedBytes > 0) fileSize(item.estimatedBytes)
                                    else "poids inconnu"
                            else -> "Accessible · " + fileSize(item.size)
                        }
                    ExploreRow(item, detail) {
                        close()
                        model.menu = item
                    }
                }
            }
        }
    }
}

private fun File.bytesInTree() = walkTopDown().filter { it.isFile }.sumOf { it.length() }

internal data class StorageUsage(
    val originals: Long,
    val copies: Long,
    val covers: Long,
    val streaming: Long,
    val interrupted: Long,
    val active: Long,
    val extracts: Long,
    val free: Long,
) {
    val reclaimable
        get() = covers + streaming + extracts
}

internal suspend fun Kava.storageUsage(clean: Boolean): StorageUsage =
    withContext(Dispatchers.IO) {
        recovered.await()
        val rows = catalog.allMedia()
        val files = rows.filter { it.availableLocally }.distinctBy { it.reference()?.key ?: it.uri }
        val pending = rows.filterNot { it.ready }.associateBy { it.id }
        var interrupted = 0L
        var active = 0L
        var available = 0L
        for (folder in File(noBackupFilesDir, "transfers").listFiles().orEmpty()) {
            val row = pending[folder.name] ?: continue
            val bytes = folder.bytesInTree()
            if (row.active || row.phase == Phase.SAVING) active += bytes else interrupted += bytes
        }
        val store = streams.cache.store
        val keys = store.keys.toSet()
        val sessions = withContext(Dispatchers.Main) { streams.sessions.keys.toSet() }
        val protected = pending.keys + sessions
        if (clean) {
            // Only the resources present in our snapshot are eligible. New streams are untouched.
            keys.filter { it.substringBefore('/') !in protected }.forEach(store::removeResource)
        }
        for (key in store.keys) {
            val id = key.substringBefore('/')
            val bytes = store.getCachedSpans(key).sumOf { it.length }
            val transfer = pending[id]
            when {
                transfer != null && !transfer.active && transfer.phase != Phase.SAVING ->
                    interrupted += bytes
                id in protected -> active += bytes
                else -> available += bytes
            }
        }
        val covers = File(cacheDir, "covers")
        val shown = File(cacheDir, "shown-art")
        val nearbyCovers = File(cacheDir, NEARBY_ART_DIR)
        val copies = File(cacheDir, "shared-clips")
        val cache = imageLoader.diskCache
        if (clean) {
            covers
                .listFiles()
                ?.filter { it.isFile && it.extension == "jpg" }
                ?.forEach { it.delete() }
            shown.listFiles()?.forEach { clearShownArtwork(cacheDir, it.name) }
            nearby.clearPosterCache()
            copies.listFiles()?.filter { it.isShareCopy() }?.forEach { it.delete() }
            SeekFrames.clear()
            cache?.clear()
            imageLoader.memoryCache?.clear()
        }
        StorageUsage(
            files.filter { it.imported }.sumOf { it.size },
            files.filterNot { it.imported }.sumOf { it.size },
            covers.bytesInTree() + shown.bytesInTree() + nearbyCovers.bytesInTree() + (cache?.size ?: 0),
            available,
            interrupted,
            active,
            copies.listFiles()?.filter { it.isShareCopy() }?.sumOf { it.length() } ?: 0,
            filesDir.freeForWork,
        )
    }

@Composable
internal fun StorageSheet(model: KavaModel, items: List<Media>, close: () -> Unit) {
    var clean by remember { mutableStateOf(false) }
    var revision by remember { mutableIntStateOf(0) }
    var status by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    val rows =
        remember(items) {
            items
                .filter { it.availableLocally }
                .distinctBy { it.uri }
                .sortedByDescending { it.size }
        }
    val usage by
        produceState<StorageUsage?>(null, revision) {
            value = null
            try {
                value = model.app.storageUsage(false)
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                status = "Espace de stockage inaccessible. Réessaie."
            }
        }
    val current = usage
    StudioSheet("Stockage du téléphone", close) {
        LazyColumn(Modifier.weight(1f, false)) {
            if (current == null && status.isEmpty())
                item { LinearProgressIndicator(Modifier.fillMaxWidth()) }
            if (current != null)
                item {
                    Text(fileSize(current.free) + " libres", style = type(21, 800), color = Green)
                    listOf(
                            "Originaux importés" to current.originals,
                            "Copies Kava" to current.copies,
                            "Transferts interrompus" to current.interrupted,
                            "En cours d’utilisation" to current.active,
                            "Images temporaires" to current.covers,
                            "Tampon de lecture libérable" to current.streaming,
                            "Copies de partage" to current.extracts,
                        )
                        .forEach { (name, size) ->
                            Row(Modifier.fillMaxWidth().padding(vertical = 6.dp)) {
                                Text(name, Modifier.weight(1f), style = type(14))
                                Text(
                                    if (size == 0L) "0 o" else fileSize(size),
                                    style = type(14, 700),
                                )
                            }
                        }
                    MainButton(
                        "Vider le cache",
                        Icons.Outlined.CleaningServices,
                        current.reclaimable > 0 && !busy,
                        Modifier.fillMaxWidth(),
                    ) {
                        clean = true
                    }
                    StudioHelp(
                        "Les originaux, copies hors ligne, favoris et transferts restent intacts."
                    )
                }
            item {
                if (status.isNotEmpty()) StudioHelp(status)
                SectionTitle("Les plus lourds") {
                    ActionIcon(Icons.Outlined.Refresh, "Actualiser le stockage", enabled = !busy) {
                        status = ""
                        revision++
                    }
                }
            }
            items(rows, key = { it.id }) { row ->
                ExploreRow(
                    row,
                    fileSize(row.size) +
                        if (row.imported) " · Original importé" else " · Copie Kava",
                ) {
                    close()
                    model.menu = row
                }
            }
        }
    }
    if (clean && current != null)
        Confirm(
            "Vider le cache ?",
            "Jusqu’à " +
                fileSize(current.reclaimable) +
                " seront libérés. Les aperçus seront régénérés. Les applications qui n’ont pas encore ouvert une copie de partage ne pourront plus y accéder.",
            "Vider le cache",
            { clean = false },
        ) {
            clean = false
            busy = true
            model.action {
                try {
                    val now = model.app.storageUsage(true)
                    status =
                        fileSize((current.reclaimable - now.reclaimable).coerceAtLeast(0)) +
                            " libérés."
                } finally {
                    busy = false
                    revision++
                }
            }
        }
}
