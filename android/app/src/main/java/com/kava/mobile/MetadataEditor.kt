package com.kava.mobile

import android.content.Intent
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
import androidx.core.net.toUri
import androidx.room.withTransaction
import org.json.JSONArray

/** Leaving an editor untouched must not turn a fallback value into a permanent correction. */
internal fun editField(
    value: String,
    displayed: String,
    previous: String,
    single: Boolean,
    reset: Boolean,
): String =
    when {
        reset -> ""
        single && value == displayed || !single && value.isBlank() -> previous
        else -> value.trim()
    }

internal data class Overrides(
    val title: String,
    val artist: String,
    val cover: String,
    val labels: Set<String>,
    val category: String,
) {
    constructor(
        row: Media
    ) : this(row.customTitle, row.customArtist, row.customCover, row.labels, row.category)

    fun apply(row: Media) =
        row.copy(
            customTitle = title,
            customArtist = artist,
            customCover = cover,
            tags = JSONArray(labels.toSortedSet()).toString(),
            category = category,
        )
}

internal suspend fun KavaDatabase.applyOverrides(
    changes: Map<String, Overrides>
): Map<String, Overrides> = withTransaction {
    val previous = mutableMapOf<String, Overrides>()
    val dao = catalog()
    for ((id, values) in changes) {
        val original = dao.get(id) ?: continue
        previous[id] = Overrides(original)
        dao.update(values.apply(original))
    }
    previous
}

internal fun Set<String>.renameLabel(old: String, replacement: String?): Set<String> =
    when {
        old !in this -> this
        replacement.isNullOrBlank() -> this - old
        else -> (this - old) + replacement
    }

/** A label belongs to the profile, never to a file path. Rules follow a rename too. */
internal suspend fun KavaDatabase.renameLabel(old: String, replacement: String?) = withTransaction {
    val dao = catalog()
    for (row in dao.allMedia()) {
        if (old in row.labels)
            dao.update(
                row.copy(tags = JSONArray(row.labels.renameLabel(old, replacement)).toString())
            )
    }
    for (list in dao.allPlaylists().filter { it.rule.isNotEmpty() }) {
        val (rule, ref) = decodeRule(list.rule)
        if (old in rule.labels)
            dao.updatePlaylist(
                list.copy(
                    rule =
                        rule
                            .copy(labels = rule.labels.renameLabel(old, replacement))
                            .encodeRule(ref)
                )
            )
    }
}

@Composable
internal fun MetadataEditor(model: KavaModel, rows: List<Media>, close: () -> Unit) {
    val first = rows.firstOrNull() ?: return
    val single = rows.size == 1
    val original by produceState<Media?>(null, first.id) { value = model.app.catalog.get(first.id) }
    var title by remember { mutableStateOf(if (single) first.title else "") }
    var artist by remember { mutableStateOf(if (single) first.performer else "") }
    var cover by remember { mutableStateOf<String?>(null) }
    var label by remember { mutableStateOf("") }
    var reset by remember { mutableStateOf(false) }
    var category by remember { mutableStateOf<String?>(if (single) first.category else null) }
    val common = remember(rows) { rows.map { it.labels }.reduce { a, b -> a.intersect(b) } }
    val choices = remember(rows) { model.media.value.flatMap { it.labels }.toSortedSet() }
    var selected by remember { mutableStateOf(common) }
    val image =
        rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
            if (uri != null && uri.scheme == "content") cover = uri.toString()
        }
    fun values(row: Media) =
        Overrides(
            editField(title, first.title, row.customTitle, single, reset),
            editField(artist, first.performer, row.customArtist, single, reset),
            if (reset) "" else cover ?: row.customCover,
            (row.labels - (common - selected)) +
                selected +
                label.playlistName(60).let { if (it.isBlank()) emptySet() else setOf(it) },
            category ?: row.category,
        )
    KavaSheet(close) {
        SectionTitle(if (single) "Modifier la fiche" else "Modifier " + rows.size + " fiches") {
            ActionIcon(Icons.Outlined.Close, "Fermer", onClick = close)
        }
        Column(
            Modifier.weight(1f, false).verticalScroll(rememberScrollState()),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Text(
                "Seule la bibliothèque change. Les fichiers conservent leurs métadonnées.",
                style = type(13),
                color = Muted,
            )
            val preview = values(first).apply(original ?: first).withReadableTags()
            Row(verticalAlignment = Alignment.CenterVertically) {
                Art(preview, Modifier.size(68.dp))
                Spacer(Modifier.width(12.dp))
                ItemText(
                    preview.title,
                    preview.performer.ifBlank { preview.source },
                    Modifier.weight(1f),
                )
                ActionIcon(
                    Icons.Outlined.AddPhotoAlternate,
                    "Choisir une couverture",
                    enabled = !reset,
                ) {
                    image.launch(arrayOf("image/*"))
                }
            }
            if (!single)
                Text(
                    "Aperçu du premier titre. Un champ vide conserve chaque valeur actuelle.",
                    style = type(13),
                    color = Muted,
                )
            OptionSwitch(
                "Rétablir les valeurs du fichier",
                reset,
                "Titre, artiste et couverture.",
            ) {
                reset = it
            }
            if (!reset) {
                OutlinedTextField(
                    title,
                    { title = it.take(400) },
                    label = { Text(if (single) "Titre" else "Titre commun") },
                    shape = Round,
                    modifier = Modifier.fillMaxWidth(),
                )
                OutlinedTextField(
                    artist,
                    { artist = it.take(200) },
                    label = { Text("Artiste") },
                    shape = Round,
                    modifier = Modifier.fillMaxWidth(),
                )
            }
            Text("Catégorie de lecture", style = type(14, 750))
            Chips {
                if (!single) PillChoice("Inchangée", category == null) { category = null }
                PillChoice("Automatique", category == "") { category = "" }
                listOf("Musique", "Parole", "Cours", "Vidéo").forEach { value ->
                    PillChoice(value, value == category) { category = value }
                }
            }
            Text("Étiquettes", style = type(14, 750))
            if (choices.isNotEmpty())
                Chips {
                    (choices + selected).forEach { value ->
                        PillChoice(value, value in selected) {
                            selected = if (value in selected) selected - value else selected + value
                        }
                    }
                }
            OutlinedTextField(
                label,
                { label = it.take(60) },
                label = { Text("Nouvelle étiquette") },
                shape = Round,
                modifier = Modifier.fillMaxWidth(),
                singleLine = true,
                trailingIcon = {
                    ActionIcon(
                        Icons.Outlined.Add,
                        "Ajouter l’étiquette",
                        enabled = label.isNotBlank(),
                    ) {
                        selected = selected + label.playlistName(60)
                        label = ""
                    }
                },
            )
            if (choices.isEmpty() && selected.isNotEmpty())
                Chips {
                    selected.forEach { value ->
                        PillChoice(value, true) { selected = selected - value }
                    }
                }
        }
        MainButton(
            "Appliquer",
            Icons.Outlined.Check,
            modifier = Modifier.fillMaxWidth().padding(top = 10.dp),
        ) {
            model.action {
                if (!reset)
                    cover?.let { uri ->
                        model.app.contentResolver.takePersistableUriPermission(
                            uri.toUri(),
                            Intent.FLAG_GRANT_READ_URI_PERMISSION,
                        )
                    }
                model.undoEdits =
                    model.app.database.applyOverrides(rows.associate { it.id to values(it) })
                model.app.backups.changed()
                model.message(
                    "Fiches mises à jour. Annulation disponible dans les outils de la bibliothèque."
                )
                close()
            }
        }
    }
}
