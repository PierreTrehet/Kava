package com.kava.mobile

import android.content.Intent
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.room.withTransaction

private val groupColors =
    listOf(
        "Sapin" to Green,
        "Miel" to Color(0xff925611),
        "Sauge" to Color(0xff476732),
        "Océan" to Color(0xff246078),
        "Brique" to Color(0xff9c422f),
        "Prune" to Color(0xff77466d),
        "Encre" to Ink,
        "Indigo" to Color(0xff414f84),
    )

@Composable
internal fun PlaylistGroups(
    model: KavaModel,
    selected: List<PlaylistSummary>,
    choose: @Composable () -> Unit,
    back: () -> Unit,
) {
    val extras = model.app.database.extras()
    val groups by
        remember(extras) { extras.observeGroups() }
            .collectAsStateWithLifecycle(initialValue = emptyList())
    val lists by model.playlists.collectAsStateWithLifecycle()
    val counts = remember(lists) { lists.groupingBy { it.groupId }.eachCount() }
    var edit by remember { mutableStateOf<PlaylistGroup?>(null) }
    var remove by remember { mutableStateOf<PlaylistGroup?>(null) }
    fun assign(group: PlaylistGroup?) {
        model.action {
            model.app.database.withTransaction {
                if (group != null && extras.groups().none { it.id == group.id })
                    throw KavaError("Cet univers n’existe plus.")
                selected.forEach { extras.movePlaylist(it.list.id, group?.id.orEmpty()) }
            }
            model.message(countLabel(selected.size, "playlist classée", "playlists classées"))
        }
    }
    edit?.let { group ->
        GroupEditor(model, group, groups.none { it.id == group.id }, selected, { edit = null })
        return
    }
    StudioSheet("Mes univers", back) {
        LazyColumn(Modifier.weight(1f, false)) {
            item {
                choose()
                StudioHelp(
                    if (selected.isEmpty())
                        "Choisis des playlists à classer ou crée un univers. Tes fichiers restent en place."
                    else
                        "Touche un univers pour y ranger la sélection. Les titres, l’ordre et la source restent inchangés."
                )
                SheetAction(Icons.Outlined.AddCircleOutline, "Créer un univers") {
                    edit = PlaylistGroup(name = "")
                }
                if (selected.isNotEmpty() && selected.any { it.list.groupId.isNotBlank() })
                    SheetAction(Icons.Outlined.RemoveCircleOutline, "Sortir des univers") {
                        assign(null)
                    }
            }
            items(groups, key = { it.id }) { group ->
                HorizontalDivider(color = Rule)
                val belongs = selected.isNotEmpty() && selected.all { it.list.groupId == group.id }
                val color = groupColors[group.color].second
                Row(
                    Modifier.fillMaxWidth().padding(vertical = 8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Row(
                        Modifier.weight(1f)
                            .clip(Round)
                            .clickable { if (selected.isEmpty()) edit = group else assign(group) }
                            .padding(vertical = 5.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        if (group.cover.isNotBlank()) Art(null, Modifier.size(46.dp), group.cover)
                        else
                            Box(
                                Modifier.size(46.dp).background(color, Round),
                                contentAlignment = Alignment.Center,
                            ) {
                                Text(
                                    group.name.take(1).uppercase(),
                                    style = type(20, 800),
                                    color = Cream,
                                )
                            }
                        Spacer(Modifier.width(10.dp))
                        ItemText(
                            group.name,
                            countLabel(counts[group.id] ?: 0, "playlist"),
                            Modifier.weight(1f),
                        )
                        if (belongs)
                            Icon(Icons.Outlined.CheckCircle, "Sélection classée ici", tint = color)
                    }
                    ActionIcon(Icons.Outlined.Edit, "Modifier " + group.name) { edit = group }
                    ActionIcon(Icons.Outlined.DeleteOutline, "Supprimer " + group.name, Danger) {
                        remove = group
                    }
                }
                if (group.description.isNotBlank()) StudioHelp(group.description)
            }
        }
    }
    remove?.let { group ->
        Confirm(
            "Supprimer cet univers ?",
            "Les playlists de « " + group.name + " » resteront disponibles, sans univers.",
            "Supprimer",
            { remove = null },
        ) {
            model.action {
                extras.dissolveGroup(group.id)
                remove = null
            }
        }
    }
}

@Composable
private fun GroupEditor(
    model: KavaModel,
    original: PlaylistGroup,
    create: Boolean,
    selected: List<PlaylistSummary>,
    back: () -> Unit,
) {
    var name by rememberSaveable { mutableStateOf(original.name) }
    var description by rememberSaveable { mutableStateOf(original.description) }
    var cover by rememberSaveable { mutableStateOf(original.cover) }
    var color by rememberSaveable { mutableIntStateOf(original.color) }
    var add by rememberSaveable { mutableStateOf(create && selected.isNotEmpty()) }
    var message by remember { mutableStateOf("") }
    val image =
        rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
            if (uri?.scheme == "content") {
                runCatching {
                        model.app.contentResolver.takePersistableUriPermission(
                            uri,
                            Intent.FLAG_GRANT_READ_URI_PERMISSION,
                        )
                        cover = uri.toString()
                        message = ""
                    }
                    .onFailure { message = "Image inaccessible. Choisis un autre fichier." }
            }
        }
    StudioSheet(if (create) "Nouvel univers" else "Modifier l’univers", back) {
        Column(
            Modifier.weight(1f, false).verticalScroll(rememberScrollState()),
            verticalArrangement = Arrangement.spacedBy(9.dp),
        ) {
            OutlinedTextField(
                name,
                { name = it.take(80) },
                label = { Text("Nom de l’univers") },
                singleLine = true,
                shape = Round,
                modifier = Modifier.fillMaxWidth(),
            )
            OutlinedTextField(
                description,
                { description = it.take(500) },
                label = { Text("Description facultative") },
                maxLines = 4,
                shape = Round,
                modifier = Modifier.fillMaxWidth(),
            )
            Text("Couleur · " + groupColors[color].first, style = type(14, 700))
            Chips {
                groupColors.forEachIndexed { i, (label, tint) ->
                    Box(
                        Modifier.size(48.dp)
                            .clip(CircleShape)
                            .background(tint)
                            .clickable { color = i }
                            .semantics {
                                contentDescription = label
                                this.selected = color == i
                            },
                        contentAlignment = Alignment.Center,
                    ) {
                        if (color == i) Icon(Icons.Outlined.Check, null, tint = Cream)
                    }
                }
            }
            Row(verticalAlignment = Alignment.CenterVertically) {
                if (cover.isNotBlank()) Art(null, Modifier.size(50.dp), cover)
                TextAction(
                    if (cover.isBlank()) "Choisir une image" else "Changer l’image",
                    Icons.Outlined.AddPhotoAlternate,
                ) {
                    image.launch(arrayOf("image/*"))
                }
                if (cover.isNotBlank())
                    ActionIcon(Icons.Outlined.Close, "Enlever l’image") { cover = "" }
            }
            if (create && selected.isNotEmpty())
                OptionSwitch("Y ranger ma sélection", add, countLabel(selected.size, "playlist")) {
                    add = it
                }
            if (message.isNotBlank()) StudioHelp(message, true)
            MainButton(
                if (create) "Créer" else "Enregistrer",
                Icons.Outlined.Check,
                name.isNotBlank(),
                Modifier.fillMaxWidth(),
            ) {
                model.action {
                    val group =
                        original.copy(
                            name = name.playlistName(),
                            color = color,
                            cover = cover,
                            description = description.playlistName(500),
                        )
                    model.app.database.withTransaction {
                        val extras = model.app.database.extras()
                        if (create) extras.createGroup(group) else extras.editGroup(group)
                        if (add) selected.forEach { extras.movePlaylist(it.list.id, group.id) }
                    }
                    back()
                }
            }
        }
    }
}
