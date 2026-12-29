package com.kava.mobile

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

internal enum class NearbyLocation(val label: String) {
    ALL("Tout"), PC("Sur le PC"), BOTH("Sur les deux"), PHONE("Sur ce téléphone"), LINK("Liens")
}

private fun List<String>.visibleTitle() = nearbyCount(size, "titre")

// A single row in an offer still belongs to that offer. The PC must check
// that it is current and receive a receipt for just this title.
internal fun NearbyItem.menuSelection(mode: NearbyMode, batch: NearbyBatch?) =
    NearbySelection(listOf(id), mode, batch = batch?.id.orEmpty())

// Keep the same numbers as Chrome. Compute labels before search and filtering
// so a homonym from another publication cannot change rank as the user types.
internal fun List<NearbyItem>.nearbyTitles(): Map<String, String> {
    val names = associate { item ->
        item.id to if (item.part > 0) "Nº ${item.part} · ${item.title}" else item.title
    }
    val occurrences = names.values.groupingBy { it }.eachCount()
    if (occurrences.size == names.size) return names
    return buildMap {
        this@nearbyTitles.forEachIndexed { index, item ->
            val name = names.getValue(item.id)
            val label = if (occurrences.getValue(name) > 1)
                "${index + 1}/${this@nearbyTitles.size} · ${item.kind.label} · $name"
            else name
            put(item.id, label)
        }
    }
}

private fun NearbyItem.subtitle(local: Boolean, cached: String?, transferable: Boolean): String = listOfNotNull(
    when {
        local && file -> "Sur les deux"
        local -> "Sur ce téléphone"
        webCandidate != null -> "Lien du PC · En ligne"
        !transferable && file && stream -> "PC · Lecture seule"
        file -> "Sur le PC"
        candidate != null -> "En ligne"
        else -> "Indisponible"
    },
    if (file) format.uppercase() else null,
    if (seconds > 0) duration(seconds) else null,
    cached,
).joinToString(" · ")

private fun NearbyItem.searchText() = "$title $artist $creator ${tags.joinToString(" ")}".searchKey()

internal fun List<NearbyItem>.nearbyFilter(
    matches: Map<String, Media>, query: String, location: NearbyLocation,
): List<NearbyItem> {
    val terms = query.searchKey().split(" ").filter { it.isNotBlank() }
    return filter { card ->
        val local = matches[card.id]?.availableLocally == true
        val keep = when (location) {
            NearbyLocation.ALL -> true
            NearbyLocation.PC -> (card.file || card.webCandidate != null) && !local
            NearbyLocation.BOTH -> card.file && local
            NearbyLocation.PHONE -> local
            NearbyLocation.LINK -> card.candidate != null || card.webCandidate != null
        }
        keep && (terms.isEmpty() || card.searchText().let { key -> terms.all { it in key } })
    }
}

@Composable
internal fun NearbySearch(query: String, set: (String) -> Unit) {
    OutlinedTextField(
        value = query, onValueChange = set, modifier = Modifier.fillMaxWidth(),
        singleLine = true, leadingIcon = { Icon(Icons.Outlined.Search, null) },
        placeholder = { Text("Titre ou artiste") },
        trailingIcon = {
            if (query.isNotEmpty()) ActionIcon(Icons.Outlined.Close, "Vider la recherche") { set("") }
        },
        shape = Round,
    )
}

@Composable
private fun NearbySelectBar(
    visible: List<String>, chosen: Set<String>, total: Int = visible.size, select: (Set<String>) -> Unit,
) {
    val all = visible.isNotEmpty() && visible.all(chosen::contains)
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Text(nearbyCount(total, "titre") + if (total > visible.size) " · ${visible.size} à recevoir" else "",
            style = type(14, 800), modifier = Modifier.weight(1f))
        if (visible.isNotEmpty()) TextButton(
            enabled = visible.isNotEmpty(),
            onClick = { select(if (all) chosen - visible.toSet() else chosen + visible) },
        ) { Text(if (all) "Désélectionner" else "Tout cocher") }
        if (chosen.isNotEmpty()) ActionIcon(Icons.Outlined.Close, "Effacer la sélection") { select(emptySet()) }
    }
}

@Composable
internal fun NearbyRow(
    title: String,
    detail: String,
    where: String,
    checked: Boolean,
    toggle: (() -> Unit)?,
    cover: @Composable () -> Unit,
    play: (@Composable () -> Unit)? = null,
    open: (() -> Unit)? = null,
) {
    val action = when {
        toggle != null -> Modifier.toggleable(checked, role = Role.Checkbox) { toggle() }
        open != null -> Modifier.clickable(onClick = open)
        else -> Modifier
    }
    Row(
        Modifier.fillMaxWidth().clip(Round)
            .background(if (checked) Soft else Sheet)
            .then(action)
            .padding(vertical = 10.dp, horizontal = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        if (toggle != null) Checkbox(checked, onCheckedChange = null, modifier = Modifier.size(20.dp))
        else Icon(Icons.Outlined.Computer, null, Modifier.size(20.dp), Green)
        cover()
        Column(Modifier.weight(1f)) {
            Text(title, style = type(14, 800), maxLines = 2, overflow = TextOverflow.Ellipsis)
            if (detail.isNotEmpty()) Text(
                detail, style = type(12, 600), color = Muted, maxLines = 1, overflow = TextOverflow.Ellipsis
            )
            Text(where, style = type(11, 700), color = Green, maxLines = 2, overflow = TextOverflow.Ellipsis)
        }
        play?.invoke()
    }
}

@Composable
private fun NearbyCover(nearby: Nearby, card: NearbyItem, connected: Boolean) {
    Box(
        Modifier.size(44.dp).clip(RoundedCornerShape(9.dp)).background(Paper),
        contentAlignment = Alignment.Center,
    ) {
        Icon(
            if (card.kind == Kind.VIDEO) Icons.Outlined.Movie else Icons.Outlined.MusicNote,
            null, tint = Green,
        )
        if (connected && card.artwork)
            NearbyPoster(nearby, card.playbackId, Modifier.matchParentSize(), forPlayback = false)
    }
}

@Composable
private fun NearbyPlay(
    nearby: Nearby, model: KavaModel, ui: NearbyUi, card: NearbyItem,
    batch: NearbyBatch?, title: String,
) {
    var options by remember { mutableStateOf(false) }
    val stream = ui.canPlayPc(card.playbackId)
    val transferable = card.shared || batch != null
    val local = ui.localPlayback(card)
    val resume = ui.remoteBookmark(card)?.millis?.takeIf { it > 0 }
    Box {
        ActionIcon(Icons.Outlined.MoreVert, "Options de $title") { options = true }
        DropdownMenu(expanded = options, onDismissRequest = { options = false }) {
            if (local != null) DropdownMenuItem(
                text = { Text("Lire sur ce téléphone") },
                leadingIcon = { Icon(Icons.Outlined.PlayArrow, null) },
                onClick = { options = false; model.play(local); nearby.close() }
            )
            if (card.playableFromPc) {
                DropdownMenuItem(
                    text = { Text(if (card.webCandidate != null) "Lire en ligne" else "Lire depuis mon PC") },
                    leadingIcon = { Icon(Icons.Outlined.Computer, null) },
                    enabled = stream && !ui.working,
                    onClick = { options = false; nearby.play(model, listOf(card.id), 0L) },
                )
                if (resume != null) DropdownMenuItem(
                    text = { Text("Reprendre à ${duration(resume / 1000)}") },
                    enabled = stream && !ui.working,
                    onClick = { options = false; nearby.play(model, listOf(card.id), resume) },
                )
                if (card.shared && ui.local.prefs.positions && ui.catalog.policy.positions &&
                    card.position > 0 && card.position != resume) DropdownMenuItem(
                    text = { Text("Reprendre comme sur le PC à ${duration(card.position / 1000)}") },
                    enabled = stream && !ui.working,
                    onClick = { options = false; nearby.play(model, listOf(card.id), card.position) },
                )
            }
            if (transferable && card.file) DropdownMenuItem(
                text = { Text("Copier sur ce téléphone") },
                leadingIcon = { Icon(Icons.Outlined.Download, null) },
                enabled = ui.connected && !ui.working && ui.local.receiving.isEmpty(),
                onClick = {
                    options = false
                    nearby.review(card.menuSelection(NearbyMode.COPY, batch))
                },
            )
            if (transferable && card.candidate != null) DropdownMenuItem(
                text = { Text("Enregistrer le lien public") },
                leadingIcon = { Icon(Icons.Outlined.Link, null) },
                enabled = ui.connected && !ui.working && ui.local.receiving.isEmpty(),
                onClick = {
                    options = false
                    nearby.review(card.menuSelection(NearbyMode.LINKS, batch))
                },
            )
            if (transferable && card.file && card.candidate != null) DropdownMenuItem(
                text = { Text("Recevoir le fichier et le lien") },
                leadingIcon = { Icon(Icons.Outlined.LibraryAdd, null) },
                enabled = ui.connected && !ui.working && ui.local.receiving.isEmpty(),
                onClick = {
                    options = false
                    nearby.review(card.menuSelection(NearbyMode.BOTH, batch))
                }
            )
            if (!ui.connected) DropdownMenuItem(
                text = { Text("Reconnecter le PC") }, enabled = !ui.working,
                onClick = { options = false; nearby.reconnect() }
            )
            if (local == null && !card.playableFromPc && (!transferable || !card.file && card.candidate == null)) DropdownMenuItem(
                text = { Text("Indisponible sur le PC") }, enabled = false, onClick = {},
            )
        }
    }
}

@Composable
private fun NearbyOptions.Modes(mode: NearbyMode, choose: (NearbyMode) -> Unit) {
    Chips(Modifier.fillMaxWidth().background(Sheet).padding(horizontal = 14.dp)) {
        for (choice in NearbyMode.entries) {
            NearbyChoice(choice.label, choice == mode && enabled(choice), enabled(choice)) {
                choose(choice)
            }
        }
    }
}

@Composable
private fun NearbyBrowseBatch(
    nearby: Nearby, model: KavaModel, ui: NearbyUi, batch: NearbyBatch?, back: () -> Unit,
) {
    val catalog = ui.catalog
    val all = remember(catalog, batch?.id, ui.hasLiveCatalog) {
        when {
            batch != null -> batch.ids.mapNotNull(catalog.items::get)
            ui.hasLiveCatalog -> catalog.browsable
            else -> catalog.shared
        }
    }
    val lists = batch?.lists ?: remember(catalog) {
        catalog.lists.map { list -> list.copy(ids = list.ids.filter { catalog.items[it]?.shared == true }) }
    }
    val names = remember(all) { all.nearbyTitles() }
    var preferred by remember(batch?.id) {
        mutableStateOf(if (batch == null) NearbyMode.COPY else NearbyMode.BOTH)
    }
    var chosen by remember { mutableStateOf(batch?.ids?.toSet().orEmpty()) }
    var selectedLists by remember { mutableStateOf(batch?.lists?.map { it.id }?.toSet().orEmpty()) }
    var query by remember { mutableStateOf("") }
    var filter by remember { mutableStateOf(NearbyLocation.ALL) }
    var listFilter by remember { mutableStateOf("") }
    val rows by model.media.collectAsStateWithLifecycle()
    val stamp = remember(ui.checkedAt, catalog.updated) {
        nearbyDate(ui.checkedAt.takeIf { it > 0 } ?: catalog.updated)
    }
    val mapping by produceState(ui.matches to ui.ambiguousIds, rows, catalog, ui.matches, ui.local.refs, ui.connected) {
        value = withContext(Dispatchers.Default) {
            val matched = nearbyMatched(rows, ui.local, catalog)
            matched to NearbyBindings(catalog, matched).blocked
        }
    }
    val matches = mapping.first
    val playback = ui.copy(matches = matches, ambiguousIds = mapping.second)
    val visible by produceState(all, all, matches, query, filter, listFilter, lists) {
        value = withContext(Dispatchers.Default) {
            val source = lists.firstOrNull { it.id == listFilter }?.ids?.mapNotNull(catalog.items::get) ?: all
            source.nearbyFilter(matches, query, filter)
        }
    }
    val localOnly by produceState(emptyList<Media>(), rows, matches, query, filter, listFilter) {
        value = if (batch == null && filter == NearbyLocation.PHONE && listFilter.isEmpty())
            withContext(Dispatchers.Default) {
                val shared = matches.values.mapTo(hashSetOf()) { it.id }
                val terms = query.searchKey().split(' ').filter { it.isNotBlank() }
                rows.filter { item ->
                    item.availableLocally && item.id !in shared &&
                        "${item.title} ${item.performer}".searchKey().let { key -> terms.all { it in key } }
                }
            }
        else emptyList()
    }
    val visibleIds = remember(visible, batch?.id) { visible.filter { batch != null || it.shared }.map { it.id } }
    val active = lists.firstOrNull { it.id == listFilter }
    val selection = remember(chosen, all, batch?.id) { all.filter { it.id in chosen && (batch != null || it.shared) } }
    val selected = remember(selection) { selection.map { it.id } }
    val outside = remember(visibleIds, chosen, selected) { selected.size - visibleIds.count { it in chosen } }
    LaunchedEffect(selection) {
        // A refreshed grant cannot leave a streaming-only title selected for transfer.
        if (chosen.size != selected.size) chosen = selected.toSet()
    }
    val options = remember(selection) { selection.nearbyOptions({ it.file }, { it.candidate != null }) }
    val mode = options.available(preferred)
    val total = remember(selection, mode) {
        if (mode == NearbyMode.LINKS) 0L else selection.filter { it.file }.sumOf { it.size }
    }
    val filterTabs = rememberLazyListState()
    LaunchedEffect(filter) {
        if (filterTabs.layoutInfo.visibleItemsInfo.none {
                it.index == filter.ordinal && it.offset >= 0 &&
                    it.offset + it.size <= filterTabs.layoutInfo.viewportEndOffset
            }) filterTabs.animateScrollToItem(filter.ordinal)
    }
    Column(Modifier.fillMaxSize()) {
        LazyColumn(
            Modifier.weight(1f).fillMaxWidth(), contentPadding = PaddingValues(14.dp),
            verticalArrangement = Arrangement.spacedBy(7.dp),
        ) {
            if (batch != null) item {
                TextButton(onClick = back) { Text("Toutes les réceptions") }
                SectionTitle(batch.title)
                NearbyHint("Vérifie les titres et le type de contenu avant d’accepter.")
            } else item {
                SectionTitle(ui.device?.name ?: "Mon PC") {
                    ActionIcon(Icons.Outlined.Sync, "Actualiser le catalogue", enabled = !ui.working) {
                        nearby.reconnect()
                    }
                }
                NearbyHint(
                    (if (ui.connected) "Connecté" else "Hors ligne") +
                        " · Catalogue du $stamp"
                )
            }
            if (batch == null) item {
                LazyRow(state = filterTabs, horizontalArrangement = Arrangement.spacedBy(7.dp)) {
                    items(NearbyLocation.entries, key = { it.name }) { place ->
                        NearbyChoice(place.label, filter == place) { filter = place }
                    }
                }
            }
            if (all.isNotEmpty() || filter == NearbyLocation.PHONE) {
                item { NearbySearch(query) { query = it } }
            }
            if (lists.isNotEmpty()) item {
                LazyRow(horizontalArrangement = Arrangement.spacedBy(7.dp)) {
                    item { NearbyChoice("Toutes les listes", active == null) { listFilter = "" } }
                    items(lists, key = { it.id }) { list ->
                        NearbyChoice(
                            "${if (list.id in selectedLists) "✓ " else ""}${list.name}", active?.id == list.id
                        ) { listFilter = if (active?.id == list.id) "" else list.id }
                    }
                }
                if (active != null) NearbyToggle(
                    "Recevoir cette playlist", active.id in selectedLists,
                    detail = "Garder son nom et son ordre pour les titres cochés."
                ) { enabled ->
                    if (enabled) {
                        selectedLists = selectedLists + active.id
                        chosen = chosen + active.ids
                    } else selectedLists = selectedLists - active.id
                }
            }
            if (all.isEmpty() && filter != NearbyLocation.PHONE) {
                item {
                    Hint(
                        "Aucun titre partagé",
                        if (ui.connected) "Choisis des titres ou des playlists dans Mes appareils sur le PC."
                        else "Ouvre Kava sur le PC et reconnecte-le sur le même Wi-Fi.",
                        Icons.Outlined.Computer,
                    )
                }
            } else {
                if (visibleIds.isNotEmpty() || chosen.isNotEmpty()) item {
                    NearbySelectBar(visibleIds, chosen, visible.size) { chosen = it }
                }
                if (visible.isEmpty() && localOnly.isEmpty()) item { NearbyHint("Aucun titre pour ces filtres.") }
                items(visible, key = { it.id }) { card ->
                    val copy = matches[card.id]
                    val name = names[card.id] ?: card.title
                    val transferable = batch != null || card.shared
                    NearbyRow(
                        name, card.artist.ifEmpty { card.creator },
                        card.subtitle(copy?.availableLocally == true, stamp.takeUnless { ui.connected }, transferable),
                        transferable && card.id in chosen,
                        if (transferable) ({ chosen = if (card.id in chosen) chosen - card.id else chosen + card.id }) else null,
                        cover = { NearbyCover(nearby, card, ui.connected) },
                        play = { NearbyPlay(nearby, model, playback, card, batch, name) },
                        open = if (!transferable && card.playableFromPc && ui.connected && !ui.working) ({
                            val local = playback.localPlayback(card)
                            if (local != null) {
                                model.play(local)
                                nearby.close()
                            } else nearby.play(model, listOf(card.id))
                        }) else null,
                    )
                }
                if (localOnly.isNotEmpty()) {
                    item { SectionTitle("Seulement sur ce téléphone") }
                    items(localOnly, key = { "phone-${it.id}" }) { media ->
                        Row(
                            Modifier.fillMaxWidth().clip(Round).background(Sheet)
                                .clickable { model.play(media); nearby.close() }.padding(12.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            ItemText(media.title, media.detail, Modifier.weight(1f))
                            Icon(Icons.Outlined.PlayArrow, "Lire sur ce téléphone", tint = Green)
                        }
                    }
                }
            }
        }
        if (selected.isNotEmpty()) {
            options.Modes(mode) { preferred = it }
            val sets = selectedLists.size
            val count = options.count(mode)
            NearbyBar(
                selected.visibleTitle() + if (sets > 0) " · ${nearbyCount(sets, "playlist")}" else "",
                when {
                    count == 0 -> "Aucun fichier ni lien disponible"
                    outside > 0 -> "$outside hors des résultats"
                    count < selected.size -> "$count sur ${selected.size} avec ce choix"
                    mode == NearbyMode.LINKS -> "Liens publics uniquement"
                    else -> "Avant comparaison · ${fileSize(total)}"
                },
                selectionCount = selected.size
            ) {
                Button(
                    onClick = {
                        if (!ui.connected) nearby.reconnect()
                        else nearby.review(NearbySelection(selected, mode, selectedLists.toList(), batch?.id.orEmpty()))
                    },
                    enabled = count > 0 && !ui.working && ui.local.receiving.isEmpty() && ui.local.sending.isEmpty(),
                ) { Text(if (ui.connected) "Comparer" else "Se reconnecter") }
            }
        }
    }
}

@Composable
internal fun NearbyBrowse(nearby: Nearby, model: KavaModel, ui: NearbyUi) {
    NearbyBrowseBatch(nearby, model, ui, null, {})
}

@Composable
internal fun NearbyInbox(nearby: Nearby, model: KavaModel, ui: NearbyUi) {
    var open by remember { mutableStateOf("") }
    var decline by remember { mutableStateOf<NearbyBatch?>(null) }
    val batches = ui.catalog.batches
    val focused = batches.firstOrNull { it.id == open }
    if (focused != null) {
        androidx.activity.compose.BackHandler { open = "" }
        key(focused.id) { NearbyBrowseBatch(nearby, model, ui, focused) { open = "" } }
        return
    }
    LazyColumn(
        Modifier.fillMaxSize(), contentPadding = PaddingValues(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        item {
            SectionTitle("À recevoir") {
                ActionIcon(Icons.Outlined.Refresh, "Actualiser les réceptions", enabled = !ui.working) {
                    nearby.reconnect()
                }
            }
            NearbyHint("Les offres sont conservées sur le PC jusqu’à leur réception, leur refus ou leur retrait.")
        }
        if (batches.isEmpty()) item {
            Hint("Aucun envoi en attente", "Sur le PC, sélectionne des titres ou une playlist et choisis ton téléphone.", Icons.Outlined.Inbox)
        }
        items(batches, key = { it.id }) { batch ->
            val cards = batch.ids.mapNotNull(ui.catalog.items::get)
            val queue = batch.queuePosition
            NearbyCard {
                Text(
                    when {
                        queue != null -> "Suite de la lecture"
                        batch.origin.equals("chrome", true) -> "Depuis Chrome"
                        else -> "Depuis le PC"
                    } + " · ${nearbyDate(batch.created)}",
                    style = type(12, 750), color = Green
                )
                Text(batch.title, style = type(18, 850))
                val size = cards.sumOf { it.size }
                NearbyHint(
                    batch.ids.visibleTitle() +
                        (if (size > 0) " · ${fileSize(size)} avant comparaison" else " · Liens ou copies en attente")
                )
                val names = remember(cards) { cards.nearbyTitles() }
                if (cards.isNotEmpty()) Text(
                    cards.take(3).joinToString(" · ") { names.getValue(it.id) },
                    style = type(13, 600), maxLines = 3, overflow = TextOverflow.Ellipsis
                )
                if (queue != null) {
                    MainButton(
                        "Reprendre à ${duration(queue / 1000)}", Icons.Outlined.PlayArrow, !ui.working,
                        Modifier.fillMaxWidth(),
                    ) { nearby.play(model, batch.ids, queue, batch.id) }
                    NearbyHint("Kava utilise les copies locales correspondantes ou lit depuis le PC.")
                    if (batch.status == "accepted") OutlinedButton(
                        onClick = { nearby.finishHandoff(batch) },
                        enabled = !ui.working, modifier = Modifier.fillMaxWidth(),
                    ) { Text("Lecture terminée, prévenir le PC") }
                }
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    TextButton(onClick = { decline = batch }, enabled = !ui.working) {
                        Text("Refuser", color = Danger)
                    }
                    Spacer(Modifier.weight(1f))
                    OutlinedButton(onClick = { open = batch.id }) { Text("Voir les titres") }
                }
            }
        }
    }
    decline?.let { batch ->
        NearbyConfirm(
            "Refuser la sélection ?", "Le PC sera informé. Les titres déjà reçus seront conservés.",
            "Refuser", { decline = null }
        ) { nearby.decline(batch) }
    }
}
@Composable
internal fun NearbyOutgoing(nearby: Nearby, model: KavaModel, ui: NearbyUi) {
    val library by model.media.collectAsStateWithLifecycle()
    val lists by model.playlists.collectAsStateWithLifecycle()
    val members by model.members.collectAsStateWithLifecycle()
    val items = remember(library, ui.selected) {
        val remote = ui.selected.filter { it.fromPc }
        (library.filter { it.inLibrary } + remote).associateBy { it.id }
    }
    var playlist by remember(ui.playlist, ui.selected) { mutableStateOf(ui.playlist) }
    var chosen by remember(ui.selected) { mutableStateOf(ui.selected.map { it.id }.toSet()) }
    var resume by remember(ui.queuePosition) { mutableStateOf(ui.queuePosition) }
    var query by remember { mutableStateOf("") }
    var preferred by remember(ui.selected) { mutableStateOf(NearbyMode.COPY) }
    var confirm by remember { mutableStateOf(false) }
    val source = remember(playlist, members, items, resume) {
        val list = playlist
        when {
            resume != null -> ui.selected.mapNotNull { items[it.id] }
            list != null -> playlistEntries(list, members.filter { it.playlistId == list.id }, items)
            else -> items.values.toList()
        }
    }
    val visible by produceState(source, source, query) {
        value = withContext(Dispatchers.Default) {
            val terms = query.searchKey().split(" ").filter { it.isNotBlank() }
            if (terms.isEmpty()) source else source.filter { media ->
                val key = "${media.title} ${media.performer} ${media.album}".searchKey()
                terms.all { it in key }
            }
        }
    }
    val selected = remember(chosen, source) { source.filter { it.id in chosen } }
    val ids = remember(selected) { selected.map { it.id } }
    val hidden = remember(visible, chosen) { chosen.size - visible.count { it.id in chosen } }
    val references = remember(selected) {
        selected.count { it.fromPc }
    }
    val options = remember(selected) {
        selected.nearbyOptions({ it.availableLocally }, { it.identity != null })
    }
    val mode = options.available(preferred)
    val missing = selected.size - references - options.count(mode)
    val total = remember(selected, mode) {
        if (mode == NearbyMode.LINKS) 0L else selected.filter { it.availableLocally }.sumOf { it.size.coerceAtLeast(0) }
    }
    val unavailable = chosen.size != selected.size || (resume != null && selected.size != ui.selected.size)
    val eligible = ids.isNotEmpty() && !ui.working && !unavailable && missing == 0 &&
        ui.local.sending.isEmpty() && ui.local.receiving.isEmpty()
    Column(Modifier.fillMaxSize()) {
        LazyColumn(
            Modifier.weight(1f).fillMaxWidth(), contentPadding = PaddingValues(14.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            item {
                SectionTitle(if (resume == null) "Envoyer au PC" else "Passer la main")
                NearbyHint(
                    if (resume == null) "Choisis des titres ou une playlist. Les fichiers ne quitteront le téléphone qu’après ton accord sur Windows."
                    else "La suite de la file et la position actuelle seront proposées sur le PC. La lecture ne démarrera qu’à ta demande."
                )
            }
            if (resume == null) item {
                LazyRow(horizontalArrangement = Arrangement.spacedBy(7.dp)) {
                    item {
                        NearbyChoice("Bibliothèque", playlist == null) {
                            playlist = null
                            chosen = emptySet()
                            query = ""
                        }
                    }
                    items(lists, key = { it.id }) { list ->
                        NearbyChoice(list.name, list.id == playlist?.id) {
                            playlist = list
                            chosen = members.filter { it.playlistId == list.id && it.mediaId in items }
                                .map { it.mediaId }.toSet()
                            query = ""
                        }
                    }
                }
                if (playlist != null) NearbyHint("L’ordre des titres cochés sera conservé sur le PC.")
            } else item {
                NearbyCard {
                    Text("Reprendre à ${duration((resume ?: 0L) / 1000)}", style = type(18, 800))
                    NearbyHint("Continue d’abord cette file sur le PC avant d’arrêter le téléphone.")
                    TextButton(onClick = { resume = null; chosen = emptySet() }) { Text("Faire une autre sélection") }
                }
            }
            if (resume == null) item {
                NearbySearch(query) { query = it }
                NearbySelectBar(visible.map { it.id }, chosen) { chosen = it }
            }
            if (source.isEmpty()) item { NearbyHint("Aucun titre disponible dans cette sélection.") }
            items(visible, key = { it.id }) { media ->
                NearbyRow(
                    media.title, media.performer,
                    when {
                        media.fromPc -> "Déjà sur le PC"
                        media.availableLocally -> "${media.format} · ${fileSize(media.size)}"
                        media.identity != null -> "Lien public seulement"
                        else -> "Indisponible"
                    },
                    media.id in chosen,
                    {
                        if (resume == null) chosen =
                            if (media.id in chosen) chosen - media.id else chosen + media.id
                    },
                    cover = { Art(media, Modifier.size(44.dp).clip(RoundedCornerShape(9.dp))) },
                )
            }
        }
        if (chosen.isNotEmpty()) {
            if (resume == null && selected.any { it.phoneStreamable } && !unavailable)
                TextButton(
                    onClick = { nearby.openStreaming(selected, playlist?.takeIf { selected.size == source.size }) },
                    enabled = !ui.working, modifier = Modifier.fillMaxWidth(),
                ) {
                    Icon(Icons.Outlined.Wifi, null)
                    Spacer(Modifier.width(8.dp))
                    Text("Partager en streaming")
                }
            if (options.links > 0) options.Modes(mode) { preferred = it }
            NearbyBar(
                ids.visibleTitle() + if (total > 0) " · ${fileSize(total)}" else "",
                when {
                    unavailable -> "Sélection modifiée. Vérifie les titres."
                    missing > 0 -> nearbyCount(missing, "indisponible") + " avec ce choix"
                    hidden > 0 -> "$hidden hors de la recherche"
                    mode == NearbyMode.LINKS && options.links > 0 -> "Liens publics uniquement"
                    else -> "Avant comparaison sur le PC"
                },
                selectionCount = ids.size,
            ) {
                Button(onClick = { confirm = true }, enabled = eligible) { Text("Proposer") }
            }
        }
    }
    if (confirm) NearbyConfirm(
        "Envoyer à ${ui.device?.name} ?",
        ids.visibleTitle() + ". " + when {
            references == selected.size -> "Le PC reprendra les titres qu’il partage déjà."
            mode == NearbyMode.LINKS -> "Le PC recevra ${nearbyCount(options.links, "lien public", "liens publics")} sans les fichiers."
            else -> "${fileSize(total)} avant comparaison. " +
                (if (mode == NearbyMode.BOTH) nearbyCount(options.links, "lien public sera joint", "liens publics seront joints") + ". " else "") +
                "Le PC recevra d’abord les titres, les tailles et les empreintes des fichiers."
        },
        "Proposer", { confirm = false }
    ) {
        if (eligible) nearby.send(ids, playlist?.id, resume, mode)
    }
}
