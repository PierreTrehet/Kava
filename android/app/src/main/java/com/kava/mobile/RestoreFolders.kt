package com.kava.mobile

import android.net.Uri
import android.provider.DocumentsContract
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.unit.dp
import androidx.core.net.toUri
import androidx.lifecycle.compose.collectAsStateWithLifecycle

/** Android grants access separately to the audio and video directories. */
@Composable
internal fun RestoreFolders(model: KavaModel, dismiss: () -> Unit) {
    var selected by rememberSaveable { mutableStateOf<Kind?>(null) }
    var status by rememberSaveable { mutableStateOf("") }
    var problem by rememberSaveable { mutableStateOf(false) }
    var backup by rememberSaveable { mutableStateOf(false) }
    var requested by rememberSaveable { mutableStateOf<String?>(null) }
    val waiting by model.foldersToLink.collectAsStateWithLifecycle()
    val linked by
        produceState(emptyList<LinkedFolder>(), model.importing) {
            if (!model.importing)
                value = model.app.files.linkedFolders().filter { kavaRoot(it.uri) == null }
        }
    val additional =
        waiting.filter { folder ->
            kavaRoot(folder.uri.toUri()) == null && linked.none { it.uri.toString() == folder.uri }
        }
    val folders by
        produceState<Map<Kind, Uri>?>(null, model.importing) {
            if (!model.importing) value = model.app.files.kavaFolders()
        }
    fun restore(uri: Uri) {
        status = ""
        problem = false
        model.import(listOf(uri), tree = true) { status = it }
    }
    val picker =
        rememberLauncherForActivityResult(ActivityResultContracts.OpenDocumentTree()) { uri ->
            val kind = selected ?: return@rememberLauncherForActivityResult
            if (uri != null) {
                if (kavaRoot(uri) == kind) restore(uri)
                else {
                    problem = true
                    status =
                        "Choisis le dossier ${mediaPath(kind, "").trimEnd('/')} du stockage interne."
                }
            }
        }
    val otherPicker =
        rememberLauncherForActivityResult(ActivityResultContracts.OpenDocumentTree()) { uri ->
            if (uri != null && uri.toString() == requested) restore(uri)
            else if (uri != null) {
                status = "Choisis le dossier d’origine pour retrouver ses fichiers."
                problem = true
            }
            requested = null
        }
    if (backup) {
        BackupSheet(model, { backup = false }) {
            backup = false
            dismiss()
        }
        return
    }
    KavaSheet(dismiss) {
        Column(Modifier.verticalScroll(rememberScrollState())) {
            SectionTitle("Retrouver mes médias")
            Text(
                "Autorise les dossiers que tu veux retrouver. Kava lit les fichiers sur place, y compris dans les sous-dossiers.",
                style = type(14),
                color = Muted,
            )
            Spacer(Modifier.height(14.dp))
            for (kind in listOf(Kind.AUDIO, Kind.VIDEO)) {
                val folder = folders?.get(kind)
                val path = mediaPath(kind, "").trimEnd('/')
                Row(
                    Modifier.fillMaxWidth()
                        .clip(Round)
                        .clickable(enabled = folders != null && !model.importing) {
                            selected = kind
                            status = ""
                            problem = false
                            if (folder != null) restore(folder)
                            else picker.launch(kavaPickerStart(kind))
                        }
                        .padding(vertical = 12.dp, horizontal = 4.dp),
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Box(
                        Modifier.size(44.dp).background(Soft, CircleShape),
                        contentAlignment = Alignment.Center,
                    ) {
                        Icon(
                            if (kind == Kind.AUDIO) Icons.Outlined.MusicNote
                            else Icons.Outlined.Movie,
                            null,
                            tint = Green,
                        )
                    }
                    Column(Modifier.weight(1f)) {
                        Text(if (kind == Kind.AUDIO) "Musique" else "Vidéos", style = type(16, 800))
                        Text(path, style = type(13), color = Muted)
                    }
                    if (folder != null) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(5.dp),
                        ) {
                            Text("Lié", style = type(13, 700), color = Green)
                            Icon(Icons.Outlined.Refresh, "Actualiser $path", tint = Green)
                        }
                    } else {
                        Text("Autoriser", style = type(14, 750), color = Green)
                    }
                }
                HorizontalDivider(color = Rule)
            }
            for (item in additional) {
                SheetAction(
                    Icons.Outlined.FolderOpen,
                    item.name,
                    "Autoriser ce dossier sauvegardé",
                ) {
                    if (!model.importing) {
                        requested = item.uri
                        val tree = item.uri.toUri()
                        // The picker is the only source of permissions. Never query a provider
                        // or open an arbitrary URI from the user-selected archive.
                        val initial =
                            if (tree.authority == "com.android.externalstorage.documents")
                                DocumentsContract.buildDocumentUri(
                                    tree.authority!!,
                                    DocumentsContract.getTreeDocumentId(tree),
                                )
                            else null
                        otherPicker.launch(initial)
                    }
                }
                HorizontalDivider(color = Rule)
            }
            for (item in linked) {
                SheetAction(Icons.Outlined.Refresh, item.name, "Dossier lié · Actualiser") {
                    if (!model.importing) restore(item.uri)
                }
                HorizontalDivider(color = Rule)
            }
            if (model.importing) {
                Text(
                    "Recherche des médias…",
                    Modifier.padding(vertical = 12.dp),
                    style = type(14, 700),
                )
                LinearProgressIndicator(Modifier.fillMaxWidth())
            } else {
                if (status.isNotBlank())
                    Text(
                        status,
                        Modifier.padding(top = 12.dp),
                        style = type(14, 750),
                        color = if (problem) Danger else Green,
                    )
                Text(
                    "Kava actualise les dossiers Musique et Vidéos autorisés à chaque ouverture.",
                    Modifier.padding(vertical = 14.dp),
                    style = type(13),
                    color = Muted,
                )
                TextAction("Playlists et dossiers", Icons.Outlined.Restore) { backup = true }
            }
            val anyLinked = !folders.isNullOrEmpty() || linked.isNotEmpty()
            MainButton(
                if (anyLinked) "Voir la bibliothèque" else "Fermer",
                modifier = Modifier.fillMaxWidth().padding(top = 6.dp),
            ) {
                dismiss()
                if (anyLinked) model.page = Page.LIBRARY
            }
        }
    }
}
