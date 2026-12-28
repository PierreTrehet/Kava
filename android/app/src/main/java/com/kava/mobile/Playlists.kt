package com.kava.mobile

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.PlaylistAdd
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.delay

@Composable
fun Playlists(model: KavaModel, media: List<Media>) {
    val snapshot by model.playlistIndex.collectAsStateWithLifecycle()
    val index =
        snapshot
            ?: run {
                LinearProgressIndicator(Modifier.fillMaxWidth())
                return
            }
    val selected = index.find { it.list.id == model.selectedPlaylist }
    var create by remember { mutableStateOf(false) }
    var menu by remember { mutableStateOf<Playlist?>(null) }
    var rename by remember { mutableStateOf<Playlist?>(null) }
    var delete by remember { mutableStateOf<Playlist?>(null) }
    val universes by remember(model) { model.app.database.extras().observeGroups() }
        .collectAsStateWithLifecycle(initialValue = emptyList())
    var groupId by rememberSaveable { mutableStateOf("") }
    val selectedGroup = universes.firstOrNull { it.id == groupId }
    val filteredIndex = remember(index, selectedGroup) { if (selectedGroup == null) index
        else index.filter { it.list.groupId == selectedGroup.id } }
    var studio by rememberSaveable { mutableStateOf<PlaylistTool?>(null) }
    var sourceId by rememberSaveable { mutableStateOf<String?>(null) }
    var backup by rememberSaveable { mutableStateOf(false) }
    var folders by rememberSaveable { mutableStateOf(false) }
    var query by rememberSaveable { mutableStateOf("") }
    var scope by rememberSaveable { mutableStateOf(PlaylistScope.ALL) }
    var sort by rememberSaveable { mutableStateOf(PlaylistSort.RECENT) }
    var match by rememberSaveable { mutableStateOf<String?>(null) }
    LaunchedEffect(model.playlistMatch) {
        model.playlistMatch?.let { match = it; model.playlistMatch = null }
    }
    val state = rememberLazyListState()
    val back = { model.selectedPlaylist = null }
    var allowSort by remember { mutableStateOf(true) }
    if (selected == null) {
        PlaylistBrowser(
            filteredIndex,
            state,
            PlaylistBrowse(query, scope, sort),
            update = {
                query = it.query
                scope = it.scope
                sort = it.sort
                state.requestScrollToItem(0)
            },
            create = { create = true },
            backup = { backup = true },
            studio = { sourceId = null; studio = PlaylistTool.MENU },
            groups = {
                if (universes.isNotEmpty()) {
                    Chips {
                        PillChoice("Tous les univers", selectedGroup == null, Icons.Outlined.Workspaces) {
                            groupId = ""
                            state.requestScrollToItem(0)
                        }
                        universes.forEach { group ->
                            PillChoice(group.name, group.id == selectedGroup?.id) {
                                groupId = group.id
                                state.requestScrollToItem(0)
                            }
                        }
                    }
                    if (selectedGroup != null && selectedGroup.description.isNotBlank())
                        StudioHelp(selectedGroup.description)
                }
            },
            open = { hit ->
                match = hit.match?.id
                model.selectedPlaylist = hit.summary.list.id
            },
            menu = {
                allowSort = true
                menu = it
            },
            play = { model.play(it.playable.first(), it.playable, playlistId = it.list.id) },
        )
    } else
        key(selected.list.id) {
            PlaylistDetail(
                model,
                selected,
                media,
                model.playlistMatch ?: match,
                back,
                { folders = true },
                {
                    allowSort = it
                    menu = selected.list
                },
            )
        }
    studio?.let { tool ->
        PlaylistStudio(model, index, media, index.firstOrNull { it.list.id == sourceId }?.list, tool) {
            studio = null
        }
    }
    menu?.let { list ->
        fun show(tool: PlaylistTool) {
            menu = null
            sourceId = list.id
            studio = tool
        }
        KavaSheet({ menu = null }) {
            SectionTitle(list.name)
            Column(Modifier.weight(1f, false).verticalScroll(rememberScrollState())) {
            SheetAction(
                Icons.Outlined.PushPin,
                if (list.pinned) "Désépingler" else "Épingler en haut",
            ) {
                model.togglePin(list)
                menu = null
                if (selected == null) state.requestScrollToItem(0)
            }
            SheetAction(Icons.Outlined.Workspaces, "Ranger dans un univers",
                universes.firstOrNull { it.id == list.groupId }?.name.orEmpty()) { show(PlaylistTool.GROUPS) }
            SheetAction(Icons.Outlined.OfflinePin, "Prête hors ligne ?") { show(PlaylistTool.READY) }
            SheetAction(Icons.Outlined.Tune, "Outils des playlists", "Comparer, composer, exporter ou importer") {
                show(PlaylistTool.MENU)
            }
            if (list.rule.isNotBlank()) {
                StudioHelp("Cette playlist suit les filtres de la bibliothèque. Crée une copie pour modifier l’ordre à la main.")
                SaveStaticPlaylist(model, index.firstOrNull { it.list.id == list.id }?.entries.orEmpty(),
                    "Copie indépendante", "Créer une copie") { menu = null }
            }
            SheetAction(Icons.Outlined.Devices, "Envoyer au PC") {
                menu = null
                model.app.nearby.open(index.firstOrNull { it.list.id == list.id }?.entries.orEmpty(), list)
            }
            if (list.sourceUrl.isNotBlank())
                SheetAction(Icons.Outlined.Refresh, "Actualiser la collection", "Comparer les nouveautés sans retirer les anciens titres") {
                    menu = null
                    model.shared(list.sourceUrl, refresh = true)
                }
            if (allowSort && list.manualOrder)
                SheetAction(
                    Icons.Outlined.FormatListNumbered,
                    "Trier par numéro de piste",
                    "Retrouver l’ordre automatique",
                ) {
                    model.byTrackNumber(list)
                    menu = null
                }
            SheetAction(Icons.Outlined.Edit, "Renommer") {
                menu = null
                rename = list
            }
            SheetAction(Icons.Outlined.DeleteOutline, "Supprimer la playlist", color = Danger) {
                menu = null
                delete = list
            }
            }
        }
    }
    if (backup)
        BackupSheet(
            model,
            {
                backup = false
                folders = true
            },
        ) {
            backup = false
        }
    if (folders) RestoreFolders(model) { folders = false }
    if (create)
        NameDialog("Nouvelle playlist", "", "Nom de la playlist", { create = false }) {
            model.playlist(it) {
                query = ""
                groupId = ""
                scope = PlaylistScope.ALL
                state.requestScrollToItem(0)
            }
            create = false
        }
    rename?.let { list ->
        NameDialog("Renommer", list.name, "Nom de la playlist", { rename = null }) {
            model.playlist(it, list)
            rename = null
        }
    }
    delete?.let { list ->
        Confirm(
            "Supprimer cette playlist ?",
            "« ${list.name} » sera supprimée. Ses médias resteront dans la bibliothèque.",
            "Supprimer",
            { delete = null },
        ) {
            delete = null
            if (selected?.list?.id == list.id) back()
            model.action { model.app.catalog.removePlaylist(list.id) }
        }
    }
}

@Composable
private fun PlaylistDetail(
    model: KavaModel,
    summary: PlaylistSummary,
    media: List<Media>,
    match: String?,
    back: () -> Unit,
    folders: () -> Unit,
    options: (Boolean) -> Unit,
) {
    val selected = summary.list
    val entries = summary.entries
    val state = rememberLazyListState()
    var edit by rememberSaveable { mutableStateOf(false) }
    var add by rememberSaveable { mutableStateOf(false) }
    var query by rememberSaveable { mutableStateOf("") }
    var kind by rememberSaveable { mutableStateOf<Kind?>(null) }
    val filter = TrackFilter(query, kind)
    val result = filteredTracks(entries, filter)
    val belowTools by remember(state) { derivedStateOf { state.firstVisibleItemIndex >= 2 } }
    if (result == null && belowTools) {
        LinearProgressIndicator(Modifier.fillMaxWidth())
        return
    }
    val visible = result?.visible.orEmpty()
    val ready = result?.playable.orEmpty()
    val canReorder = result?.canReorder == true && selected.rule.isEmpty()
    val menu = { options(canReorder) }
    val update: (TrackFilter) -> Unit = {
        edit = false
        query = it.query
        kind = it.kind
        state.requestScrollToItem(0)
    }
    val clear = { update(TrackFilter()) }
    val top = { state.requestScrollToItem(0) }
    val openAdd = {
        if (selected.rule.isNotEmpty()) options(false)
        else add = true
    }
    BackHandler(edit || filter.active) { if (edit) edit = false else clear() }
    val onBack = { if (edit) edit = false else back() }
    val compact by remember(state) { derivedStateOf { state.firstVisibleItemIndex > 0 } }
    val typing = compactPlaylistSearch()
    // Header + tools precede the tracks. Both remain keyed even with the keyboard open.
    var target by rememberSaveable { mutableStateOf(match) }
    val viewportEnd by remember(state) { derivedStateOf { state.layoutInfo.viewportEndOffset } }
    LaunchedEffect(target, result != null, viewportEnd) {
        val id = target ?: return@LaunchedEffect
        if (result == null || viewportEnd <= 0) return@LaunchedEffect
        val index = visible.indexOfFirst { it.id == id }
        if (index >= 0) {
            // A shortened app bar or the disappearing keyboard changes the viewport
            // after the first measurement, especially for one of the last tracks.
            withFrameNanos {}
            if (
                state.layoutInfo.visibleItemsInfo.none {
                    it.key == id &&
                        it.offset >= 0 &&
                        it.offset + it.size <= state.layoutInfo.viewportEndOffset
                }
            )
                state.scrollToItem(index + 2)
            delay(2500)
        }
        target = null
    }
    val player = model.player
    val playback =
        remember(player, model.playerVersion) {
            player?.currentMediaItem?.mediaId to
                when {
                    player?.isPlaying == true -> "En cours"
                    player?.playbackState == androidx.media3.common.Player.STATE_ENDED -> "Terminé"
                    else -> "En pause"
                }
        }
    val current = playback.first
    val currentIndex = remember(current, visible) { visible.indexOfFirst { it.id == current } }
    val outside by
        remember(state, current) {
            derivedStateOf { state.layoutInfo.visibleItemsInfo.none { it.key == current } }
        }
    Column(Modifier.fillMaxSize()) {
        if (compact && !typing)
            CompactPlaylistBar(selected.name, onBack, top) {
                if (selected.rule.isBlank()) ActionIcon(Icons.Outlined.Add, "Ajouter des titres", Cream, onClick = openAdd)
                ActionIcon(Icons.Outlined.MoreVert, "Options de la playlist", Cream, onClick = menu)
            }
        PlaylistTracks(
            model,
            selected,
            visible,
            edit,
            canReorder,
            state,
            showCurrent = currentIndex >= 0 && outside,
            onCurrent = { target = current },
        ) { selection, drag ->
            item(key = "playlist.header") {
                if (!typing)
                    Header(
                        selected.name,
                        back = onBack,
                        actions = {
                            if (selected.rule.isBlank()) HeaderAction(Icons.Outlined.Add, "Ajouter des titres", openAdd)
                            HeaderAction(Icons.Outlined.MoreVert, "Options de la playlist", menu)
                        },
                    )
            }
            item(key = "playlist.controls") {
                if (summary.missing > 0)
                    Column(Modifier.padding(horizontal = 18.dp)) {
                        SheetAction(
                            Icons.Outlined.FolderOpen,
                            "Relier les dossiers",
                            countLabel(summary.missing, "titre") + " en attente",
                            onClick = folders,
                        )
                    }
                if (entries.isEmpty() && summary.missing == 0)
                    Hint(
                        "Aucun titre",
                        if (selected.rule.isEmpty()) "Choisis les médias à ajouter depuis ta bibliothèque." else "Aucun média ne correspond aux filtres de cette playlist pour l’instant.",
                        Icons.AutoMirrored.Outlined.PlaylistAdd,
                    ) {
                        if (selected.rule.isBlank()) MainButton("Ajouter des titres", Icons.Outlined.Add, onClick = openAdd)
                    }
                if (entries.isNotEmpty()) {
                    Column(
                        Modifier.fillMaxWidth().padding(start = 17.dp, end = 17.dp, top = 14.dp)
                    ) {
                        if (!edit) {
                            PlaylistSearchAndChoices(
                                query,
                                "Rechercher dans la playlist…",
                                { update(filter.copy(query = it)) },
                                if (summary.mixed || kind != null) {
                                    { PlaylistTrackFilters(filter, result, update) }
                                } else null,
                            )
                        }
                        if (result == null) LinearProgressIndicator(Modifier.fillMaxWidth())
                        else if (visible.isEmpty()) PlaylistNoResults(reset = clear)
                        else
                            Row(
                                Modifier.fillMaxWidth().padding(top = 7.dp, bottom = 13.dp),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                val playText =
                                    when {
                                        !filter.active -> "Tout lire"
                                        kind == Kind.VIDEO ->
                                            if (ready.size == 1) "Lire la vidéo"
                                            else "Lire les ${ready.size} vidéos"
                                        kind == Kind.AUDIO ->
                                            if (ready.size == 1) "Écouter le titre"
                                            else "Écouter les ${ready.size} titres"
                                        ready.isEmpty() -> "Lire"
                                        ready.size == 1 -> "Lire le titre"
                                        else -> "Lire les ${ready.size} titres"
                                    }
                                MainButton(
                                    playText,
                                    Icons.Outlined.PlayArrow,
                                    ready.isNotEmpty(),
                                    modifier = Modifier.weight(1f, fill = false),
                                ) {
                                    model.play(ready.first(), ready, playlistId = selected.id)
                                }
                                if (canReorder)
                                    TextAction(
                                        if (edit) "Terminé" else "Modifier",
                                        if (edit) Icons.Outlined.Check else Icons.Outlined.Edit,
                                    ) {
                                        edit = !edit
                                    }
                                else if (result.seconds > 0)
                                    Text(
                                        duration(result.seconds),
                                        style = type(13, 700),
                                        color = Muted,
                                        modifier = Modifier.padding(start = 6.dp),
                                    )
                            }
                    }
                    HorizontalDivider(color = Rule)
                }
            }
            itemsIndexed(visible, key = { _, item -> item.id }) { i, item ->
                if (edit) {
                    Row(
                        Modifier.fillMaxWidth()
                            .padding(start = 18.dp, end = 6.dp, top = 12.dp, bottom = 12.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        ItemText(item.title, item.creator, Modifier.weight(1f))
                        ActionIcon(Icons.Outlined.KeyboardArrowUp, "Monter", enabled = i > 0) {
                            model.reorder(
                                selected,
                                entries.toMutableList().apply { add(i - 1, removeAt(i)) },
                            )
                        }
                        ActionIcon(
                            Icons.Outlined.KeyboardArrowDown,
                            "Descendre",
                            enabled = i < entries.lastIndex,
                        ) {
                            model.reorder(
                                selected,
                                entries.toMutableList().apply { add(i + 1, removeAt(i)) },
                            )
                        }
                        ActionIcon(
                            Icons.Outlined.RemoveCircleOutline,
                            "Retirer de la playlist",
                            Danger,
                        ) {
                            model.toggleMember(selected, item, true)
                        }
                    }
                    HorizontalDivider(Modifier.padding(horizontal = 18.dp), color = Rule)
                } else
                    Column(Modifier.reordering(drag, i)) {
                        MediaRow(
                            item,
                            {
                                if (!item.playable) model.menu = item
                                else model.playFromPlaylist(item, ready, selected.id)
                            },
                            { model.menu = item },
                            selection = selection,
                            drag = canReorder,
                            playlist = true,
                            playback = if (current == item.id) playback.second else null,
                            found = target == item.id,
                        )
                    }
            }
        }
    }
    if (add) PlaylistAdd(model, summary, media) { add = false }
}

@Composable
internal fun PlaylistTrackText(media: Media, playback: String?, modifier: Modifier) {
    Column(modifier, verticalArrangement = Arrangement.spacedBy(3.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(
                media.title,
                style = type(15, 800),
                modifier = Modifier.weight(1f, fill = false),
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
            if (playback != null && labelWidth() >= 350.dp)
                Row(
                    Modifier.padding(start = 7.dp)
                        .background(Green, Pill)
                        .padding(horizontal = 7.dp, vertical = 3.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    val icon =
                        when (playback) {
                            "En pause" -> Icons.Outlined.Pause
                            "Terminé" -> Icons.Outlined.Check
                            else -> Icons.Outlined.Equalizer
                        }
                    Icon(icon, null, Modifier.size(14.dp), Cream)
                    Spacer(Modifier.width(3.dp))
                    Text(playback, style = type(11, 750), color = Cream)
                }
        }
        val status = playback.takeIf { labelWidth() < 350.dp }
        val detail =
            listOfNotNull(
                status,
                media.kind.label,
                media.creator.ifBlank { media.source },
                if (media.seconds > 0) duration(media.seconds) else null,
                when {
                    media.missing -> "À relier"
                    !media.ready -> media.phase.label
                    media.onlineOnly -> "En ligne"
                    else -> null
                },
            )
        Text(
            detail.joinToString(" · "),
            style = type(12, 600),
            color = Muted,
            maxLines = if (status != null || !media.ready) 2 else 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}
