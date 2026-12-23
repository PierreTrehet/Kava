package com.kava.mobile

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.foundation.selection.toggleable
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * Search and filters only change what is visible. Commit the complete draft once, on confirmation.
 */
@Composable
internal fun PlaylistAdd(
    model: KavaModel,
    row: PlaylistSummary,
    media: List<Media>,
    dismiss: () -> Unit,
) {
    val present = remember(row.entries) { row.entries.mapTo(hashSetOf()) { it.id } }
    val candidates =
        remember(media, present) {
            media.filter { it.ready && it.uri != null && it.id !in present }
        }
    val available = remember(candidates) { candidates.associateBy { it.id } }
    val draft = rememberTrackSelection(row.list.id, candidates)
    val choices = remember(draft.ids, available) { draft.ids.mapNotNull(available::get) }
    var query by rememberSaveable { mutableStateOf("") }
    var kind by rememberSaveable { mutableStateOf<Kind?>(null) }
    var saving by remember { mutableStateOf(false) }
    var problem by rememberSaveable { mutableStateOf<String?>(null) }
    val state = rememberLazyListState()
    val filter = TrackFilter(query, kind)
    val update: (TrackFilter) -> Unit = {
        query = it.query
        kind = it.kind
        state.requestScrollToItem(0)
    }
    val hits = filteredTracks(candidates, filter)
    val close = { if (!saving) dismiss() }
    val confirm = {
        if (choices.isNotEmpty() && !saving) {
            problem = null
            saving = true
            model.action {
                try {
                    val count = model.addItems(row.list, choices)
                    model.message(
                        when (count) {
                            0 -> "Ces titres sont déjà présents."
                            1 -> "1 titre ajouté à « ${row.list.name} »."
                            else -> "$count titres ajoutés à « ${row.list.name} »."
                        }
                    )
                    dismiss()
                } catch (cancel: kotlinx.coroutines.CancellationException) {
                    throw cancel
                } catch (failure: Exception) {
                    problem = failure.userMessage()
                } finally {
                    saving = false
                }
            }
        }
    }
    Dialog(
        onDismissRequest = close,
        properties =
            DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false),
    ) {
        BoxWithConstraints(
            Modifier.fillMaxSize()
                .background(Forest)
                .safeDrawingPadding()
                .imePadding()
                .background(Sheet)
        ) {
            val compact = maxHeight < 390.dp
            val tiny = maxHeight < 220.dp
            val label =
                when {
                    saving -> "Ajout…"
                    choices.isEmpty() -> "Ajouter des titres"
                    choices.size == 1 -> "Ajouter le titre"
                    else -> "Ajouter les ${choices.size} titres"
                }
            Column(Modifier.fillMaxSize()) {
                if (!compact)
                    Row(
                        Modifier.fillMaxWidth()
                            .padding(start = 18.dp, end = 8.dp, top = 10.dp, bottom = 10.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Column(Modifier.weight(1f)) {
                            Text("Ajouter des titres", style = type(21, 800))
                            Text(
                                row.list.name,
                                style = type(13, 600),
                                color = Muted,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                        ActionIcon(
                            Icons.Outlined.Close,
                            "Annuler les ajouts",
                            enabled = !saving,
                            onClick = close,
                        )
                    }
                Row(
                    Modifier.fillMaxWidth()
                        .padding(
                            start = 17.dp,
                            end = if (compact) 5.dp else 17.dp,
                            top = if (compact) 4.dp else 0.dp,
                        ),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Box(Modifier.weight(1f)) {
                        PlaylistSearch(query, "Titre ou artiste…") {
                            update(filter.copy(query = it))
                        }
                    }
                    if (compact)
                        ActionIcon(
                            Icons.Outlined.Close,
                            "Annuler les ajouts",
                            enabled = !saving,
                            onClick = close,
                        )
                }
                if (!compact)
                    Column(Modifier.padding(horizontal = 17.dp, vertical = 5.dp)) {
                        PlaylistTrackFilters(filter, null, update)
                        Text(
                            "Disponibles",
                            style = type(14, 750),
                            color = Muted,
                            modifier = Modifier.padding(vertical = 7.dp),
                        )
                    }
                LazyColumn(Modifier.weight(1f), state = state) {
                    if (compact && !tiny)
                        item {
                            Box(Modifier.padding(horizontal = 17.dp)) {
                                PlaylistTrackFilters(filter, null, update)
                            }
                        }
                    when {
                        candidates.isEmpty() ->
                            item {
                                Text(
                                    if (present.isEmpty())
                                        "Ajoute d’abord des médias à la bibliothèque."
                                    else
                                        "Tous les titres disponibles sont déjà dans cette playlist.",
                                    style = type(14),
                                    color = Muted,
                                    modifier = Modifier.padding(18.dp),
                                )
                            }
                        hits == null -> item { LinearProgressIndicator(Modifier.fillMaxWidth()) }
                        hits.visible.isEmpty() ->
                            item { PlaylistNoResults { update(TrackFilter()) } }
                        else ->
                            items(hits.visible, key = { it.id }) { track ->
                                val checked = track.id in draft.ids
                                Row(
                                    Modifier.fillMaxWidth()
                                        .toggleable(
                                            checked,
                                            enabled = !saving,
                                            role = Role.Checkbox,
                                        ) {
                                            draft.toggle(track.id)
                                        }
                                        .padding(horizontal = 17.dp, vertical = 10.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Art(track, Modifier.size(55.dp))
                                    Spacer(Modifier.width(13.dp))
                                    ItemText(track.title, track.detail, Modifier.weight(1f))
                                    Spacer(Modifier.width(9.dp))
                                    Checkbox(checked, null)
                                }
                                HorizontalDivider(
                                    Modifier.padding(horizontal = 17.dp),
                                    color = Rule,
                                )
                            }
                    }
                }
                HorizontalDivider(color = Rule)
                Column(
                    Modifier.padding(horizontal = 17.dp, vertical = if (compact) 3.dp else 13.dp)
                ) {
                    if (!compact && present.isNotEmpty())
                        Text(
                            if (present.size == 1) "1 titre déjà présent est masqué."
                            else "${present.size} titres déjà présents sont masqués.",
                            style = type(13, 600),
                            color = Muted,
                            modifier = Modifier.padding(bottom = 10.dp),
                        )
                    problem?.let { Text(it, color = Danger, style = type(14, 650)) }
                    MainButton(
                        label,
                        Icons.Outlined.Add,
                        enabled = choices.isNotEmpty() && !saving,
                        modifier = Modifier.fillMaxWidth(),
                        onClick = confirm,
                    )
                }
            }
        }
    }
}

@Composable
internal fun filteredTracks(tracks: List<Media>, filter: TrackFilter): TrackResults? {
    if (tracks.size <= 500) return remember(tracks, filter) { filter.applyTo(tracks) }
    // A new query cannot operate on the previous result while background filtering finishes.
    val current by
        produceState<Pair<TrackFilter, TrackResults>?>(null, tracks, filter) {
            value = filter to withContext(Dispatchers.Default) { filter.applyTo(tracks) }
        }
    return current?.takeIf { it.first == filter }?.second
}
