package com.kava.mobile

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle

@Composable
internal fun ResumeHome(model: KavaModel, library: List<Media>) {
    val memory = model.app.memory
    val last by memory.last.collectAsStateWithLifecycle()
    val history by memory.history.collectAsStateWithLifecycle()
    val discreet by model.app.discreet.collectAsStateWithLifecycle()
    val lists by model.playlists.collectAsStateWithLifecycle()
    val lookup = remember(library) { library.associateBy { it.id } }
    val resumed =
        remember(library, last.ids, last.currentId, last.position) { last.restore(library) }
    val current = resumed.items.getOrNull(resumed.current)
    val ongoing =
        remember(library) {
            library
                .filter { it.playable && !it.finished && !it.resumeHidden && it.position > 0 }
                .sortedByDescending { it.lastPlayed }
                .take(10)
        }
    val additions =
        remember(library) {
            library.filter { !it.finished && it.lastPlayed == 0L && it.playable }.take(12)
        }
    val pinned = lists.filter { it.pinned }
    val recent = if (discreet) emptyList() else history.mapNotNull(lookup::get)
    val leave = { model.resumeHome = false }
    BackHandler(onBack = leave)
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 22.dp)) {
        item {
            Header(
                "Reprendre",
                back = leave,
                actions = {
                    HeaderAction(Icons.Outlined.Search, "Chercher partout") {
                        model.globalSearch = true
                    }
                },
            )
        }
        if (last.ids.isNotEmpty())
            item {
                Column(Modifier.padding(horizontal = 18.dp)) {
                    SectionTitle("Dernière session")
                    if (current != null)
                        ExploreRow(
                            current,
                            duration(resumed.position / 1000) +
                                " · " +
                                countLabel(resumed.items.size, "titre"),
                        ) {
                            model.restoreSession(last, resumed)
                        }
                    if (resumed.unavailable > 0)
                        Text(
                            countLabel(
                                resumed.unavailable,
                                "titre indisponible",
                                "titres indisponibles",
                            ),
                            style = type(13),
                            color = Danger,
                        )
                    if (current != null)
                        MainButton(
                            "Reprendre la session en pause",
                            Icons.Outlined.Restore,
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            model.restoreSession(last, resumed)
                        }
                    TextAction("Commencer ailleurs") {
                        memory.forgetCurrent()
                        leave()
                    }
                }
            }
        if (ongoing.isNotEmpty()) {
            item { SectionTitle("En cours", Modifier.padding(horizontal = 18.dp)) }
            items(ongoing, key = { "resume-" + it.id }) { row ->
                MediaRow(row, { model.playFromLibrary(row) }, { model.menu = row })
            }
        }
        if (pinned.isNotEmpty()) {
            item { SectionTitle("Playlists épinglées", Modifier.padding(horizontal = 18.dp)) }
            items(pinned, key = { "pin-" + it.id }) { list ->
                Box(Modifier.padding(horizontal = 16.dp)) {
                    SheetAction(Icons.Outlined.PushPin, list.name) {
                        model.selectedPlaylist = list.id
                        model.page = Page.PLAYLISTS
                    }
                }
            }
        }
        if (additions.isNotEmpty()) {
            item { SectionTitle("À découvrir", Modifier.padding(horizontal = 18.dp)) }
            items(additions, key = { "new-" + it.id }) { row ->
                MediaRow(row, { model.playFromLibrary(row, additions) }, { model.menu = row })
            }
        }
        if (recent.isNotEmpty()) {
            item {
                SectionTitle("Historique local", Modifier.padding(horizontal = 18.dp)) {
                    TextAction("Effacer") { memory.clearHistory() }
                }
            }
            items(recent, key = { "history-" + it.id }) { row ->
                MediaRow(row, { model.playFromLibrary(row) }, { model.menu = row })
            }
        }
        if (
            last.ids.isEmpty() &&
                ongoing.isEmpty() &&
                pinned.isEmpty() &&
                additions.isEmpty() &&
                recent.isEmpty()
        )
            item {
                Hint(
                    "Aucune session",
                    "Retrouve ici tes lectures, tes prochains titres et les playlists épinglées.",
                    Icons.Outlined.History,
                ) {
                    TextAction("Parcourir la bibliothèque", onClick = leave)
                }
            }
    }
}

@Composable
internal fun QueueToPlaylist(
    model: KavaModel,
    ids: List<String>,
    current: Int,
    library: List<Media>,
    close: () -> Unit,
) {
    val rows = remember(ids, library) { queueEntries(ids, library) }
    val available = remember(rows) { rows.mapTo(hashSetOf()) { it.id } }
    val after =
        remember(ids, current, available) {
            ids.drop(current + 1).filter { it in available }.toSet()
        }
    var name by remember { mutableStateOf("") }
    var picked by remember(ids) { mutableStateOf(available.toSet()) }
    val selected = remember(picked, available) { picked.intersect(available) }
    KavaSheet(close) {
        SectionTitle("Enregistrer la file") { TextAction("Retour", onClick = close) }
        OutlinedTextField(
            name,
            { name = it.take(80) },
            label = { Text("Nom de la playlist") },
            shape = Round,
            singleLine = true,
            modifier = Modifier.fillMaxWidth(),
        )
        Chips {
            PillChoice("Tout", rows.isNotEmpty() && selected.size == rows.size) {
                picked = available
            }
            PillChoice(
                "La suite",
                after.isNotEmpty() && selected == after && selected.size < rows.size,
            ) {
                picked = after
            }
            PillChoice("Aucun", selected.isEmpty()) { picked = emptySet() }
        }
        val excluded = ids.count { it !in available }
        if (excluded > 0)
            Text(
                countLabel(
                    excluded,
                    "titre temporaire ou indisponible exclu",
                    "titres temporaires ou indisponibles exclus",
                ),
                style = type(13),
                color = Muted,
            )
        LazyColumn(Modifier.weight(1f, fill = false)) {
            items(rows, key = { it.id }) { row ->
                val active = row.id in picked
                SheetAction(
                    if (active) Icons.Outlined.CheckBox else Icons.Outlined.CheckBoxOutlineBlank,
                    row.title,
                    if (ids.getOrNull(current) == row.id) "Titre actuel" else row.detail,
                ) {
                    picked = if (active) picked - row.id else picked + row.id
                }
            }
        }
        MainButton(
            "Créer la playlist · " + selected.size,
            enabled = selected.isNotEmpty() && name.isNotBlank(),
            modifier = Modifier.fillMaxWidth(),
        ) {
            model.action {
                model.app.database.staticPlaylist(name, rows.filter { it.id in picked })
                close()
                model.message("File enregistrée dans son ordre actuel.")
            }
        }
    }
}
