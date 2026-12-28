package com.kava.mobile

import android.content.Context
import android.content.Intent
import android.provider.DocumentsContract
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.CancellationException

private object OpenArchive : ActivityResultContracts.OpenDocument() {
    override fun createIntent(context: Context, input: Array<String>): Intent =
        super.createIntent(context, input)
            .putExtra(
                DocumentsContract.EXTRA_INITIAL_URI,
                DocumentsContract.buildDocumentUri(
                    "com.android.externalstorage.documents",
                    "primary:" + backupPath.trimEnd('/'),
                ),
            )
}

@Composable
internal fun BackupSheet(model: KavaModel, relink: () -> Unit, dismiss: () -> Unit) {
    val copies = model.app.backups
    val status by copies.status.collectAsStateWithLifecycle()
    val missing by model.waiting.collectAsStateWithLifecycle()
    val folders by model.foldersToLink.collectAsStateWithLifecycle()
    var selected by remember { mutableStateOf<LibraryArchive?>(null) }
    var busy by remember { mutableStateOf(false) }
    var message by remember { mutableStateOf("") }
    var problem by remember { mutableStateOf(false) }
    var restored by remember { mutableStateOf(false) }
    fun run(failure: String, work: suspend () -> String) {
        if (busy) return
        busy = true
        message = ""
        problem = false
        model.action {
            try {
                message = work()
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                problem = true
                message = failure
            } finally {
                busy = false
            }
        }
    }
    val picker =
        rememberLauncherForActivityResult(OpenArchive) { uri ->
            if (uri != null)
                run("Fichier illisible. Choisis une sauvegarde JSON créée par Kava.") {
                    selected = copies.preview(uri)
                    ""
                }
        }
    KavaSheet(dismiss) {
        Column(Modifier.verticalScroll(rememberScrollState())) {
            val archive = selected
            SectionTitle(if (archive == null) "Playlists et dossiers" else "Vérifier la sauvegarde")
            if (archive == null) {
                Row(
                    modifier = Modifier.optionToggle(status.enabled, !busy) { enabled ->
                        model.action { copies.enable(enabled) }
                    },
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Column(Modifier.weight(1f).padding(end = 12.dp)) {
                        Text("Sauvegarde automatique", style = type(16, 800))
                        Text(
                            "Conserve les listes et leur ordre, règles, univers, favoris, reprises, étiquettes et repères dans $backupPath sur ce téléphone.",
                            style = type(14),
                            color = Muted,
                        )
                    }
                    Switch(
                        checked = status.enabled,
                        onCheckedChange = null,
                        enabled = !busy,
                        colors = SwitchDefaults.colors(checkedTrackColor = Green),
                    )
                }
                Text(
                    "Deux copies automatiques. Les noms, notes de repères et chemins relatifs sont lisibles dans le JSON. Les médias, accès aux comptes, adresses de liens et images en sont exclus. Si un chemin contient un identifiant sensible, Kava garde une empreinte du chemin et omet le dossier. Relie-le à nouveau après restauration.",
                    Modifier.padding(vertical = 9.dp),
                    style = type(13),
                    color = Muted,
                )
                if (status.problem)
                    Text(
                        "Dernière sauvegarde impossible. Vérifie l’espace disponible et réessaie.",
                        style = type(14, 700),
                        color = Danger,
                    )
                if (status.lastFile.isNotBlank())
                    Text(
                        "Dernière copie · " + status.lastFile,
                        style = type(13, 600),
                        color = Muted,
                    )
                if (!busy) {
                    SheetAction(
                        Icons.Outlined.Save,
                        "Sauvegarder maintenant",
                        "Créer une copie à conserver",
                    ) {
                        run("Sauvegarde impossible. Vérifie le stockage disponible.") {
                            val name = copies.save(manual = true)
                            "Copie enregistrée dans $backupPath" + name
                        }
                    }
                    HorizontalDivider(color = Rule)
                    SheetAction(
                        Icons.Outlined.Restore,
                        "Choisir une sauvegarde",
                        "Retrouver les playlists et les dossiers après une réinstallation",
                    ) {
                        picker.launch(
                            arrayOf("application/json", "application/octet-stream", "text/plain")
                        )
                    }
                }
            } else {
                val count = archive.playlists.size
                val folderCount = archive.folders.size
                Text(
                    listOf(
                            if (archive.states.isNotEmpty()) countLabel(archive.states.size, "fiche personnelle", "fiches personnelles") else "Sans données de lecture",
                            if (count == 1) "1 playlist" else "$count playlists",
                            if (folderCount == 1) "1 dossier lié" else "$folderCount dossiers liés",
                        )
                        .joinToString(" · "),
                    style = type(15, 750),
                )
                archive.playlists.take(5).forEach {
                    val size = it.files.size
                    Text(
                        it.name + if (size == 1) " · 1 titre" else " · $size titres",
                        Modifier.padding(top = 6.dp),
                        style = type(14),
                        color = Muted,
                    )
                }
                if (count > 5)
                    Text("Et " + (count - 5) + " autres…", style = type(14), color = Muted)
                archive.folders.take(4).forEach {
                    Text(it.name, Modifier.padding(top = 5.dp), style = type(14), color = Muted)
                }
                if (archive.folder.isNotBlank())
                    Text(
                        "Sous-dossier par défaut · " + archive.folder,
                        style = type(14),
                        color = Muted,
                    )
                Text(
                    "Les playlists identiques sont ignorées. Une copie est créée en cas de conflit. Les favoris et repères s’ajoutent, la reprise la plus récente est conservée. Les titres manquants attendent leur dossier ou l’ajout du même lien.",
                    Modifier.padding(vertical = 16.dp),
                    style = type(14),
                    color = Muted,
                )
                MainButton(
                    "Restaurer",
                    Icons.Outlined.Restore,
                    enabled = !busy && !model.importing,
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    run("Restauration impossible. Vérifie ta sauvegarde.") {
                        val added = copies.restore(archive)
                        selected = null
                        restored = true
                        when (added) {
                            0 -> "Sauvegarde lue. Aucune nouvelle playlist."
                            1 -> "Une playlist restaurée."
                            else -> "$added playlists restaurées."
                        }
                    }
                }
                TextAction("Annuler") {
                    if (!busy) {
                        selected = null
                        message = ""
                    }
                }
            }
            if (busy || status.saving) LinearProgressIndicator(Modifier.fillMaxWidth())
            if (message.isNotBlank())
                Text(
                    message,
                    Modifier.padding(vertical = 10.dp),
                    style = type(14, 700),
                    color = if (problem) Danger else Green,
                )
            if (archive == null && !busy) {
                if (missing.isNotEmpty() || folders.isNotEmpty()) {
                    val files = missing.distinctBy { it.location }.size
                    val info =
                        when (files) {
                            0 -> "Des dossiers restent à autoriser."
                            1 ->
                                "Un fichier à retrouver. Autorise son dossier ou ajoute le fichier depuis la bibliothèque."
                            else ->
                                "$files fichiers à retrouver. Autorise leurs dossiers ou ajoute les fichiers depuis la bibliothèque."
                        }
                    Text(info, Modifier.padding(bottom = 8.dp), style = type(14, 700))
                    MainButton(
                        "Relier les dossiers",
                        Icons.Outlined.FolderOpen,
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        relink()
                    }
                } else if (restored) {
                    MainButton("Voir mes playlists", modifier = Modifier.fillMaxWidth()) {
                        dismiss()
                        model.selectedPlaylist = null
                        model.page = Page.PLAYLISTS
                    }
                }
            }
        }
    }
}
