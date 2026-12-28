package com.kava.mobile

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.QueueMusic
import androidx.compose.material.icons.automirrored.outlined.Sort
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

// Header and search tools occupy the first two lazy items. No extra rows for pinned lists.
private const val LISTS_START = 2

@Composable
internal fun PlaylistBrowser(
    index: List<PlaylistSummary>,
    state: LazyListState,
    browse: PlaylistBrowse,
    update: (PlaylistBrowse) -> Unit,
    create: () -> Unit,
    backup: () -> Unit,
    studio: () -> Unit,
    groups: @Composable () -> Unit,
    open: (PlaylistHit) -> Unit,
    menu: (Playlist) -> Unit,
    play: (PlaylistSummary) -> Unit,
) {
    val focus = LocalFocusManager.current
    var sorting by rememberSaveable { mutableStateOf(false) }
    val typing = compactPlaylistSearch()
    val large = remember(index) { index.size > 300 || index.sumOf { it.entries.size } > 1200 }
    val hits =
        if (large) {
            val computed by
                produceState<Pair<PlaylistBrowse, List<PlaylistHit>>?>(null, index, browse) {
                    value = browse to withContext(Dispatchers.Default) { browse.applyTo(index) }
                }
            computed?.takeIf { it.first == browse }?.second
        } else remember(index, browse) { browse.applyTo(index) }
    // Do not lay out a list containing only the toolbar while restoring a deep scroll anchor.
    val belowTools by
        remember(state) { derivedStateOf { state.firstVisibleItemIndex >= LISTS_START } }
    if (hits == null && belowTools) {
        LinearProgressIndicator(Modifier.fillMaxWidth())
        return
    }
    val clear = { update(browse.copy(query = "", scope = PlaylistScope.ALL)) }
    val compact by remember(state) { derivedStateOf { state.firstVisibleItemIndex > 0 } }
    val sections =
        remember(hits, browse.sort) {
            if (browse.sort == PlaylistSort.NAME && hits != null && hits.size >= 10)
                playlistLetters(hits).takeIf { it.size > 1 }.orEmpty()
            else emptyList()
        }
    val chosen = remember(state, sections) { mutableStateOf<LetterSection?>(null) }
    val current =
        remember(sections, state) {
            derivedStateOf {
                val first = state.firstVisibleItemIndex - LISTS_START
                chosen.value?.takeIf { !state.canScrollForward && it.first >= first }
                    ?: sections.atGridItem(first)
            }
        }
    val jump: (LetterSection) -> Unit = {
        focus.clearFocus()
        chosen.value = it
        state.requestScrollToItem(it.first + LISTS_START)
    }
    val toTop = {
        chosen.value = null
        state.requestScrollToItem(0)
    }
    LaunchedEffect(state, chosen) {
        state.interactionSource.interactions.collect {
            if (it is androidx.compose.foundation.interaction.DragInteraction.Start) {
                chosen.value = null
                focus.clearFocus()
            }
        }
    }
    BackHandler(browse.query.isNotEmpty() || browse.scope != PlaylistScope.ALL) { clear() }
    Column(Modifier.fillMaxSize()) {
        if (compact && !typing)
            CompactPlaylistBar("Playlists", toTop = toTop) {
                ActionIcon(Icons.Outlined.Tune, "Outils des playlists", Cream, onClick = studio)
                ActionIcon(Icons.Outlined.Restore, "Playlists et dossiers", Cream, onClick = backup)
                ActionIcon(Icons.Outlined.Add, "Nouvelle playlist", Cream, onClick = create)
            }
        Box(Modifier.weight(1f)) {
            LazyColumn(Modifier.fillMaxSize(), state = state) {
                item(key = "playlists.header") {
                    if (!typing)
                        Header(
                            "Playlists",
                            actions = {
                                HeaderAction(Icons.Outlined.Tune, "Outils des playlists", studio)
                                HeaderAction(
                                    Icons.Outlined.Restore,
                                    "Playlists et dossiers",
                                    backup,
                                )
                                HeaderAction(Icons.Outlined.Add, "Nouvelle playlist", create)
                            },
                        )
                }
                if (index.isEmpty()) {
                    item {
                        Column(Modifier.padding(horizontal = 17.dp)) { groups() }
                        Hint(
                            "Tes playlists",
                            "Rassemble des morceaux et des vidéos, puis choisis leur ordre de lecture.",
                            Icons.AutoMirrored.Outlined.QueueMusic,
                        ) {
                            MainButton("Créer une playlist", Icons.Outlined.Add, onClick = create)
                            TextAction("Outils et importation", Icons.Outlined.Tune, onClick = studio)
                            TextAction(
                                "Retrouver mes playlists",
                                Icons.Outlined.Restore,
                                onClick = backup,
                            )
                        }
                    }
                } else {
                    item(key = "playlists.tools") {
                        Column(Modifier.padding(start = 17.dp, end = 17.dp, top = 14.dp)) {
                            groups()
                            PlaylistSearchAndChoices(
                                browse.query,
                                "Playlist, titre ou artiste…",
                                { update(browse.copy(query = it)) },
                            ) {
                                PlaylistChoices(
                                    PlaylistScope.entries.map { it.label },
                                    browse.scope.ordinal,
                                ) {
                                    update(browse.copy(scope = PlaylistScope.entries[it]))
                                }
                            }
                            Row(
                                Modifier.fillMaxWidth().heightIn(min = 46.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                if (sections.isNotEmpty()) LetterPicker(sections, current, jump)
                                val number = hits?.size ?: 0
                                val label =
                                    if (browse.query.isNotBlank()) "résultat" else "playlist"
                                Text(
                                    if (hits == null) "Recherche…"
                                    else if (sections.isNotEmpty() && labelWidth() < 380.dp)
                                        "$number"
                                    else countLabel(number, label),
                                    modifier =
                                        Modifier.weight(1f)
                                            .padding(
                                                start = if (sections.isNotEmpty()) 8.dp else 0.dp
                                            )
                                            .semantics { liveRegion = LiveRegionMode.Polite },
                                    color = Muted,
                                    style = type(14, 700),
                                )
                                Row(
                                    Modifier.clip(Pill)
                                        .clickable {
                                            focus.clearFocus()
                                            sorting = true
                                        }
                                        .heightIn(min = 48.dp)
                                        .padding(horizontal = 4.dp)
                                        .semantics {
                                            contentDescription = "Trier les playlists"
                                            stateDescription = browse.sort.label
                                        },
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Icon(
                                        Icons.AutoMirrored.Outlined.Sort,
                                        null,
                                        Modifier.size(18.dp),
                                        Green,
                                    )
                                    Spacer(Modifier.width(6.dp))
                                    Text(browse.sort.short, style = type(14, 750), color = Green)
                                    Icon(
                                        Icons.Outlined.ExpandMore,
                                        null,
                                        Modifier.size(20.dp),
                                        Green,
                                    )
                                }
                            }
                        }
                        HorizontalDivider(color = Rule)
                    }
                    if (hits?.isEmpty() == true)
                        item { PlaylistNoResults("Aucune playlist trouvée", clear) }
                    if (hits != null)
                        items(hits, key = { it.summary.list.id }) { hit ->
                            Box(
                                Modifier.padding(end = if (sections.isEmpty()) 0.dp else RailWidth)
                            ) {
                                PlaylistLine(
                                    hit,
                                    {
                                        focus.clearFocus()
                                        open(hit)
                                    },
                                    { menu(hit.summary.list) },
                                    {
                                        focus.clearFocus()
                                        play(hit.summary)
                                    },
                                )
                            }
                        }
                }
            }
            if (sections.isNotEmpty()) {
                // Only occupy the list. Freeze the rail under the finger while a jump hides
                // the toolbar, or the same position would suddenly select another letter.
                val density = LocalDensity.current
                val top by
                    remember(state, density) {
                        derivedStateOf {
                            val tools =
                                state.layoutInfo.visibleItemsInfo.lastOrNull {
                                    it.index < LISTS_START
                                }
                            with(density) {
                                if (tools == null) 0.dp
                                else (tools.offset + tools.size).coerceAtLeast(0).toDp()
                            }
                        }
                    }
                var heldTop by remember(sections) { mutableStateOf<Dp?>(null) }
                val bar = if (compact) 52.dp else 0.dp
                Box(
                    Modifier.fillMaxSize()
                        .padding(top = heldTop?.minus(bar)?.coerceAtLeast(0.dp) ?: top)
                ) {
                    AlphabetRail(
                        sections,
                        current,
                        false,
                        "Playlists A–Z",
                        onHold = { heldTop = if (it) top + bar else null },
                        select = jump,
                    )
                }
            }
        }
    }
    if (sorting)
        KavaSheet({ sorting = false }) {
            Column(Modifier.verticalScroll(rememberScrollState()).selectableGroup()) {
                SectionTitle("Trier les playlists")
                PlaylistSort.entries.forEach { item ->
                    val on = item == browse.sort
                    Row(
                        Modifier.fillMaxWidth()
                            .heightIn(min = 54.dp)
                            .selectable(on, role = Role.RadioButton) {
                                sorting = false
                                update(browse.copy(sort = item))
                            }
                            .padding(horizontal = 8.dp, vertical = 8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        RadioButton(on, null)
                        Spacer(Modifier.width(15.dp))
                        Text(item.label, style = type(15, 700))
                    }
                }
            }
        }
}

@Composable
private fun PlaylistLine(hit: PlaylistHit, open: () -> Unit, menu: () -> Unit, play: () -> Unit) {
    val summary = hit.summary
    val list = summary.list
    val entry = summary.playable.firstOrNull() ?: summary.entries.firstOrNull()
    val tight = labelWidth() < 340.dp
    val side = if (tight) 48.dp else 60.dp
    Column {
        Row(
            Modifier.fillMaxWidth()
                .clickable(onClick = open)
                .padding(
                    start = if (tight) 12.dp else 17.dp,
                    end = 5.dp,
                    top = 11.dp,
                    bottom = 11.dp,
                ),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            if (entry != null) Art(entry, Modifier.size(side))
            else
                Box(
                    Modifier.size(side).background(Soft, Round),
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(Icons.AutoMirrored.Outlined.QueueMusic, null, Modifier.size(28.dp), Green)
                }
            Spacer(Modifier.width(if (tight) 9.dp else 13.dp))
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    if (list.pinned) {
                        Icon(Icons.Outlined.PushPin, "Épinglée", Modifier.size(16.dp), Green)
                        Spacer(Modifier.width(4.dp))
                    }
                    Text(
                        list.name,
                        style = type(15, 800),
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                Row(verticalAlignment = Alignment.CenterVertically) {
                    val icon =
                        when (summary.scope) {
                            PlaylistScope.AUDIO -> Icons.Outlined.MusicNote
                            PlaylistScope.VIDEO -> Icons.Outlined.Videocam
                            PlaylistScope.MIXED -> Icons.Outlined.Collections
                            else -> if (summary.missing > 0) Icons.Outlined.FolderOpen else null
                        }
                    if (icon != null) {
                        Icon(icon, null, Modifier.size(16.dp), Green)
                        Spacer(Modifier.width(5.dp))
                    }
                    Text(summary.detail, style = type(12, 600), color = Muted)
                }
                hit.match?.let { found ->
                    Text(
                        listOf(found.title, found.creator)
                            .filter(String::isNotBlank)
                            .joinToString(" · "),
                        style = type(13, 750),
                        color = Green,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
            if (hit.match != null)
                ActionIcon(
                    Icons.Outlined.ChevronRight,
                    "Voir le titre dans ${list.name}",
                    onClick = open,
                )
            else {
                if (summary.playable.isNotEmpty())
                    ActionIcon(Icons.Outlined.PlayCircle, "Lire ${list.name}", onClick = play)
                ActionIcon(Icons.Outlined.MoreVert, "Options de ${list.name}", onClick = menu)
            }
        }
        HorizontalDivider(Modifier.padding(horizontal = 17.dp), color = Rule)
    }
}
