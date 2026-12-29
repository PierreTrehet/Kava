package com.kava.mobile

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.PlaylistAdd
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.listSaver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle

@Stable
internal class TrackSelection(initial: List<String> = emptyList()) {
    var ids by mutableStateOf(initial.toSet())
        private set

    val active
        get() = ids.isNotEmpty()

    fun toggle(id: String) {
        ids = if (id in ids) ids - id else ids + id
    }

    fun clear() {
        ids = emptySet()
    }

    fun retain(available: Set<String>) {
        ids = ids.intersect(available)
    }
}

@Composable
internal fun rememberTrackSelection(key: String, media: List<Media>): TrackSelection {
    val selection =
        rememberSaveable(
            key,
            saver =
                listSaver<TrackSelection, String>(
                    save = { it.ids.toList() },
                    restore = { TrackSelection(it) },
                ),
        ) {
            TrackSelection()
        }
    LaunchedEffect(media, selection.active) {
        if (selection.active && media.isNotEmpty())
            selection.retain(media.mapTo(hashSetOf()) { it.id })
    }
    return selection
}

internal fun Modifier.trackAction(
    item: Media,
    selection: TrackSelection?,
    click: () -> Unit,
    drag: Boolean = false,
): Modifier {
    // A streamed PC item can be played but cannot be moved, edited or added to a local playlist.
    if (item.fromPc) return clickable(enabled = selection?.active != true, onClick = click)
    if (selection == null) return clickable(onClick = click)
    val toggle = { selection.toggle(item.id) }
    val action = if (selection.active) toggle else click
    val label = if (item.id in selection.ids) "Désélectionner" else "Sélectionner"
    val base = semantics {
        if (selection.active) selected = item.id in selection.ids
        if (drag)
            onLongClick(label) {
                toggle()
                true
            }
    }
    return if (drag) base.clickable(onClick = action)
    else base.combinedClickable(onLongClickLabel = label, onLongClick = toggle, onClick = action)
}

@Composable
internal fun SelectionMark(checked: Boolean, modifier: Modifier = Modifier) {
    Box(
        modifier
            .size(24.dp)
            .background(if (checked) Green else Cream, CircleShape)
            .border(1.5.dp, if (checked) Color.White else Green.copy(alpha = .65f), CircleShape),
        contentAlignment = Alignment.Center,
    ) {
        if (checked) Icon(Icons.Outlined.Check, null, Modifier.size(17.dp), Color.White)
    }
}

@Composable
internal fun SelectionBar(model: KavaModel, selection: TrackSelection, media: List<Media>) {
    if (!selection.active) return
    DisposableEffect(model) {
        model.selecting = true
        onDispose { model.selecting = false }
    }
    val byId = remember(media) { media.associateBy { it.id } }
    val selected = remember(byId, selection.ids) { selection.ids.mapNotNull { byId[it] } }
    var playlist by rememberSaveable { mutableStateOf(false) }
    var folder by rememberSaveable { mutableStateOf(false) }
    var issue by remember { mutableStateOf("") }
    var restore by rememberSaveable { mutableStateOf(false) }
    val pending = selected.any { !it.availableLocally }
    var extra by remember { mutableStateOf(false) }
    var edit by remember { mutableStateOf(false) }
    BackHandler { selection.clear() }
    val width = labelWidth()
    val compact = width < 370.dp
    val count = selected.size
    val summary = if (count == 1) "Un titre sélectionné" else "$count titres sélectionnés"
    val actions: @Composable RowScope.() -> Unit = {
        val button = if (compact) Modifier.weight(1f) else Modifier
        TextButton(
            onClick = {
                if (pending) model.message("Seules les copies locales accessibles peuvent changer de dossier.")
                else folder = true
            },
            enabled = !model.importing && selected.isNotEmpty(),
            modifier = button.heightIn(min = 48.dp).semantics { contentDescription = "Créer un dossier" },
            contentPadding = PaddingValues(horizontal = 9.dp),
        ) {
            if (width >= 228.dp) {
                Icon(Icons.Outlined.CreateNewFolder, null, Modifier.size(20.dp), Green)
                Spacer(Modifier.width(6.dp))
            }
            Text("Dossier", style = type(14, 750), color = Green)
        }
        if (!compact) {
            ActionIcon(Icons.Outlined.MoreVert, "Autres actions de sélection") { extra = true }
        }
        Button(
            onClick = { playlist = true },
            enabled = selected.isNotEmpty(),
            colors = ButtonDefaults.buttonColors(containerColor = Green, contentColor = Cream),
            modifier = button.heightIn(min = 48.dp).semantics { contentDescription = "Créer une playlist" },
            contentPadding = PaddingValues(horizontal = 12.dp),
        ) {
            if (width >= 228.dp) {
                Icon(Icons.AutoMirrored.Outlined.PlaylistAdd, null, Modifier.size(21.dp))
                Spacer(Modifier.width(5.dp))
            }
            Text("Playlist", style = type(14, 750))
        }
    }
    Column(Modifier.fillMaxWidth().background(Soft)) {
        HorizontalDivider(color = Rule)
        Row(
            Modifier.fillMaxWidth().padding(end = 10.dp).heightIn(min = if (compact) 48.dp else 60.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            ActionIcon(Icons.Outlined.Close, "Annuler la sélection", enabled = !model.moving) {
                selection.clear()
            }
            Text(
                if (compact && !model.moving) summary else count.toString(),
                modifier = Modifier.weight(1f).clearAndSetSemantics {
                    liveRegion = LiveRegionMode.Polite
                    contentDescription = summary
                },
                color = Green,
                style = if (compact) type(14, 750) else type(17, 850),
            )
            if (model.moving) {
                Text("Déplacement…", style = type(14, 700), color = Green)
                CircularProgressIndicator(
                    Modifier.padding(horizontal = 12.dp).size(18.dp),
                    color = Green,
                    strokeWidth = 2.dp,
                )
            } else if (compact) {
                ActionIcon(Icons.Outlined.MoreVert, "Autres actions de sélection") { extra = true }
            } else actions()
        }
        if (compact && !model.moving) {
            Row(
                Modifier.fillMaxWidth().padding(start = 10.dp, end = 10.dp, bottom = 6.dp),
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalAlignment = Alignment.CenterVertically,
                content = actions,
            )
        }
    }
    if (edit) MetadataEditor(model, selected) { edit = false }
    if (extra) KavaSheet({ extra = false }) {
        Column(Modifier.verticalScroll(rememberScrollState())) {
            SectionTitle(countLabel(selected.size, "titre sélectionné", "titres sélectionnés"))
            SheetAction(Icons.Outlined.Devices, "Envoyer au PC") {
                extra = false
                model.app.nearby.open(selected)
            }
            SheetAction(Icons.Outlined.EditNote, "Modifier les fiches", "Artiste, titre, couverture et étiquettes") {
                extra = false
                edit = true
            }
            val lists by model.playlists.collectAsStateWithLifecycle()
            lists.filter { it.rule.isEmpty() }.forEach { list ->
                SheetAction(Icons.AutoMirrored.Outlined.PlaylistAdd, list.name, "Ajouter aussi à cette playlist") {
                    extra = false
                    model.action {
                        val count = model.addItems(list, selected)
                        model.message(countLabel(count, "titre ajouté", "titres ajoutés"))
                        selection.clear()
                    }
                }
            }
        }
    }
    if (playlist)
        NameDialog("Créer une playlist", "", "Nom de la playlist", { playlist = false }) { name ->
            playlist = false
            model.playlist(name, items = selected) { selection.clear() }
        }
    if (folder)
        FolderDialog(selected, { folder = false }) { name ->
            folder = false
            model.moveSelection(selected, name) { result ->
                selection.retain(result.errors.keys)
                issue = result.errors.values.distinct().joinToString("\n")
            }
        }
    if (issue.isNotEmpty())
        AlertDialog(
            onDismissRequest = { issue = "" },
            title = {
                Text(
                    if (selection.ids.size == 1) "Un titre reste à déplacer"
                    else "${selection.ids.size} titres restent à déplacer"
                )
            },
            text = { Text(issue) },
            confirmButton = {
                TextAction("Relier les dossiers") {
                    issue = ""
                    restore = true
                }
            },
            dismissButton = { TextAction("Fermer") { issue = "" } },
        )
    if (restore) RestoreFolders(model) { restore = false }
}

@Composable
private fun FolderDialog(items: List<Media>, dismiss: () -> Unit, confirm: (String) -> Unit) {
    var raw by rememberSaveable { mutableStateOf("") }
    val folder = safeName(raw, 80)
    val changed = raw.trim() != folder
    AlertDialog(
        onDismissRequest = dismiss,
        title = { Text("Créer un dossier") },
        text = {
            Column(
                Modifier.verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                OutlinedTextField(
                    raw,
                    { raw = it.take(80) },
                    singleLine = true,
                    label = { Text("Nom du dossier") },
                    shape = Round,
                    modifier = Modifier.fillMaxWidth(),
                    isError = changed,
                )
                if (changed) {
                    Text(
                        "Utilise un nom court sans barre oblique ni caractère spécial.",
                        style = type(13),
                        color = Danger,
                    )
                }
                Text(
                    if (items.size == 1) "Ce fichier sera déplacé sur le téléphone."
                    else "Ces ${items.size} fichiers seront déplacés sur le téléphone.",
                    style = type(14),
                )
                for (kind in listOf(Kind.AUDIO, Kind.VIDEO)) {
                    if (items.any { it.kind == kind })
                        Text(mediaPath(kind, folder), style = type(14, 750), color = Green)
                }
            }
        },
        confirmButton = {
            MainButton("Déplacer", enabled = folder.isNotBlank() && !changed) { confirm(folder) }
        },
        dismissButton = { TextAction("Annuler", onClick = dismiss) },
    )
}
