@file:OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)

package com.kava.mobile

import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.grid.*
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.Sort
import androidx.compose.material.icons.automirrored.outlined.ViewList
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

@Composable
internal fun Library(
    model: KavaModel,
    shelf: MediaShelf,
    options: Options,
    playlists: List<Playlist>,
    members: List<Member>,
) {
    val nearby by model.app.nearby.ui.collectAsStateWithLifecycle()
    val connected = nearby.hasLiveCatalog
    var place by rememberSaveable(connected, nearby.device?.id) { mutableStateOf(LibraryDeviceFilter.ALL) }
    val location = if (connected) place else LibraryDeviceFilter.ALL
    val revision = nearby.catalog.updated.takeIf { connected }
    val media = if (!connected) shelf.library else key(location, nearby.device?.id, revision) {
        // Keep Room immediately available while a large PC catalogue is projected off the UI thread.
        val initial = if (location == LibraryDeviceFilter.ALL) shelf.library else emptyList()
        val rows by produceState(initial, shelf, nearby.catalog, nearby.local.refs, nearby.local.playback, nearby.local.prefs) {
            value = withContext(Dispatchers.Default) { nearby.libraryRows(shelf, location) }
        }
        rows
    }
    val hasLibrary = connected || media.isNotEmpty()
    var query by rememberSaveable { mutableStateOf("") }
    var searching by rememberSaveable { mutableStateOf(false) }
    var kind by rememberSaveable { mutableStateOf<Kind?>(null) }
    var favorites by rememberSaveable { mutableStateOf(false) }
    var source by rememberSaveable { mutableStateOf("") }
    var folder by rememberSaveable { mutableStateOf("") }
    var format by rememberSaveable { mutableStateOf("") }
    var playlistId by rememberSaveable { mutableStateOf<String?>(null) }
    val playlist = playlists.find { it.id == playlistId }
    val playlistMedia =
        remember(playlist, members) {
            playlist?.let { list ->
                members.filter { it.playlistId == list.id }.mapTo(hashSetOf()) { it.mediaId }
            }
        }
    var filters by remember { mutableStateOf(false) }
    var selectedLabels by rememberSaveable { mutableStateOf(emptyArray<String>()) }
    val labels = shelf.labels
    var availability by rememberSaveable { mutableStateOf(Availability.ANY) }
    var minimum by rememberSaveable { mutableStateOf("") }
    var started by rememberSaveable { mutableStateOf(false) }
    var unclassified by rememberSaveable { mutableStateOf(false) }
    var saveView by remember { mutableStateOf(false) }
    val classified = remember(members, unclassified) {
        if (unclassified) members.mapTo(hashSetOf()) { it.mediaId } else emptySet()
    }
    var add by remember { mutableStateOf(false) }
    var restore by rememberSaveable { mutableStateOf(false) }
    var detach by remember { mutableStateOf<LinkedFolder?>(null) }
    var order by rememberSaveable { mutableStateOf(Order.NEW) }
    val open =
        rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) {
            model.import(it)
        }
    val tree =
        rememberLauncherForActivityResult(ActivityResultContracts.OpenDocumentTree()) {
            if (it != null) model.import(listOf(it), true)
        }
    val filter = LibraryFilter(order, kind, favorites, query, folder, source, format, playlistMedia,
        selectedLabels.toSet(), availability, (minimum.toLongOrNull() ?: 0) * 60, started, unclassified, classified)
    val filtered = filter.filtered || location != LibraryDeviceFilter.ALL
    val resume = shelf.resume
    // Keep the common recent view immediate. Sorting and searching several thousand
    // rows must not block touch events, including while playback updates a bookmark.
    val index =
        if (!filter.filtered && order == Order.NEW) LibraryIndex(media)
        else
            key(filter, location, nearby.device?.id, revision) {
                val result by
                    produceState<LibraryIndex?>(null, media) {
                        value = withContext(Dispatchers.Default) { filter.applyTo(media) }
                    }
                result
            }
    val results = index?.items.orEmpty()
    val selection = rememberTrackSelection("library", shelf.library)
    val reset = {
        place = LibraryDeviceFilter.ALL
        kind = null
        favorites = false
        source = ""
        folder = ""
        format = ""
        playlistId = null
        selectedLabels = emptyArray()
        availability = Availability.ANY
        minimum = ""
        started = false
        unclassified = false
        query = ""
        searching = false
    }
    LaunchedEffect(model.libraryFolder) {
        val chosen = model.libraryFolder ?: return@LaunchedEffect
        reset()
        folder = chosen
        model.libraryFolder = null
    }
    val play: (Media) -> Unit = { m ->
        if (m.playable) model.playFromLibrary(m, results) else model.menu = m
    }
    val closeSearch = {
        query = ""
        searching = false
    }
    val toggleSearch = {
        searching = !searching
        query = ""
    }
    BackHandler(searching || filtered || order.alphabetical) {
        when {
            searching -> closeSearch()
            filtered -> reset()
            else -> order = Order.NEW
        }
    }
    val grid = rememberLazyGridState()
    val typing = searching && WindowInsets.isImeVisible
    val mosaic = options.grid && !typing
    val window = LocalWindowInfo.current.containerSize
    val width = with(LocalDensity.current) { window.width.toDp() }
    val landscape = window.width > window.height
    val cellWidth = if (LocalDensity.current.fontScale > 1.4f) 202.dp else 158.dp
    val columns = if (mosaic) (width / cellWidth).toInt().coerceAtLeast(1) else 1
    val actions: @Composable RowScope.() -> Unit = {
        ActionIcon(Icons.Outlined.Explore, "Explorer la bibliothèque") { model.browsing = true }
        ActionIcon(Icons.Outlined.Tune, "Trier et filtrer") { filters = true }
        ActionIcon(
            if (options.grid) Icons.AutoMirrored.Outlined.ViewList else Icons.Outlined.GridView,
            if (options.grid) "Vue liste" else "Vue mosaïque",
        ) {
            model.app.configure(options.copy(grid = !options.grid))
        }
    }
    val emptyResults: @Composable () -> Unit = {
        if (index == null) LinearProgressIndicator(Modifier.fillMaxWidth())
        else if (!filter.filtered && location == LibraryDeviceFilter.PC)
            Hint("Aucun titre à lire depuis le PC",
                "Sur Windows, choisis des fichiers dans Mes appareils → Streaming. Les copies déjà présentes se lisent sur ce téléphone.",
                Icons.Outlined.Computer) {
                TextAction("Tout afficher") { place = LibraryDeviceFilter.ALL }
            }
        else if (!filter.filtered && location == LibraryDeviceFilter.PHONE)
            Hint("Aucun fichier sur ce téléphone",
                "Ajoute des fichiers du téléphone ou retrouve les dossiers Kava.",
                Icons.Outlined.LibraryMusic) {
                TextAction("Retrouver mes médias") { restore = true }
            }
        else
            Hint("Aucun média", "Modifie les filtres ou la recherche.", Icons.Outlined.SearchOff) {
                TextAction("Réinitialiser") { reset() }
            }
    }
    val mediaItem: @Composable (Int, Media) -> Unit = { i, m ->
        LibraryItem(
            m,
            i,
            columns,
            mosaic,
            landscape,
            order,
            selection,
            { play(m) },
            { model.menu = m },
        )
    }
    val deviceFilters: (@Composable () -> Unit)? = if (!connected) null else ({
        LibraryDeviceFilters(location) {
            place = it
            availability = Availability.ANY
        }
    })
    val quickFilters: @Composable () -> Unit = {
        if (deviceFilters != null) {
            deviceFilters()
            Spacer(Modifier.height(4.dp))
        }
        Chips {
            PillChoice(if (connected) "Tous médias" else "Tout", kind == null && !favorites) {
                kind = null
                favorites = false
            }
            PillChoice("Audio", kind == Kind.AUDIO) {
                kind = if (kind == Kind.AUDIO) null else Kind.AUDIO
            }
            PillChoice("Vidéos", kind == Kind.VIDEO) {
                kind = if (kind == Kind.VIDEO) null else Kind.VIDEO
            }
            PillChoice(
                "Favoris",
                favorites,
                if (favorites) Icons.Outlined.Favorite else Icons.Outlined.FavoriteBorder,
            ) {
                favorites = !favorites
            }
        }
    }
    val activeFilters: @Composable () -> Unit = {
        if (availability != Availability.ANY || selectedLabels.isNotEmpty() || started || unclassified || minimum.isNotBlank())
            Chips {
                if (availability != Availability.ANY)
                    PillChoice(availability.label, true, Icons.Outlined.Close) { availability = Availability.ANY }
                selectedLabels.forEach { label ->
                    PillChoice(label, true, Icons.Outlined.Close) { selectedLabels = selectedLabels.filterNot { it == label }.toTypedArray() }
                }
                if (started) PillChoice("En cours", true, Icons.Outlined.Close) { started = false }
                if (unclassified) PillChoice("Sans playlist", true, Icons.Outlined.Close) { unclassified = false }
                if (minimum.isNotBlank()) PillChoice("+ $minimum min", true, Icons.Outlined.Close) { minimum = "" }
            }
        if (source.isNotEmpty() || folder.isNotEmpty() || format.isNotEmpty() || playlist != null) {
            Chips {
                if (playlist != null)
                    PillChoice(playlist.name, true, Icons.Outlined.Close) { playlistId = null }
                if (source.isNotEmpty())
                    PillChoice(source, true, Icons.Outlined.Close) { source = "" }
                if (folder.isNotEmpty())
                    PillChoice(folder, true, Icons.Outlined.Close) { folder = "" }
                if (format.isNotEmpty())
                    PillChoice(format, true, Icons.Outlined.Close) { format = "" }
            }
        }
    }
    val searchField: @Composable () -> Unit = {
        if (searching)
            SearchField(query, "Titre, artiste, fichier…", { query = it }, onClose = closeSearch)
    }
    Column(Modifier.fillMaxSize()) {
        Box(Modifier.weight(1f)) {
            if (order.alphabetical && hasLibrary) {
                val alphaGrid =
                    key(order, kind, favorites, query, folder, source, format, playlistId, location) {
                        rememberLazyGridState()
                    }
                Column(Modifier.fillMaxSize()) {
                    LibraryTabs(order) {
                        if (it == order) alphaGrid.requestScrollToItem(0)
                        order = it
                    }
                    AlphabeticalResults(
                        index ?: LibraryIndex(emptyList()),
                        alphaGrid,
                        columns,
                        mosaic,
                        typing,
                        order,
                        filtered,
                        toggleSearch,
                        searchField,
                        deviceFilters,
                        quickFilters,
                        activeFilters,
                        actions,
                        emptyResults,
                        mediaItem,
                    )
                }
            } else
                LazyVerticalGrid(
                    columns = GridCells.Fixed(columns),
                    state = grid,
                    contentPadding = PaddingValues(bottom = 18.dp),
                    modifier = Modifier.fillMaxSize(),
                ) {
                    item(key = "head", span = { GridItemSpan(maxLineSpan) }) {
                        Header(
                            "Bibliothèque",
                            actions = {
                                HeaderAction(Icons.Outlined.Search, "Rechercher", toggleSearch)
                                HeaderAction(Icons.Outlined.Add, "Ajouter des médias") {
                                    if (!model.importing) add = true
                                }
                            },
                        )
                    }
                    if (hasLibrary)
                        stickyHeader(key = "library-tabs") {
                            LibraryTabs(order) {
                                if (it == Order.NEW) grid.requestScrollToItem(0)
                                order = it
                            }
                        }
                    item(key = "library-filters", span = { GridItemSpan(maxLineSpan) }) {
                        Column(Modifier.padding(start = 17.dp, end = 14.dp, top = 10.dp)) {
                            if (model.importing) {
                                Text(
                                    "Ajout des fichiers…",
                                    style = type(14, 700),
                                    modifier = Modifier.padding(vertical = 8.dp),
                                )
                                LinearProgressIndicator(Modifier.fillMaxWidth())
                            }
                            searchField()
                            if (hasLibrary) quickFilters()
                            activeFilters()
                        }
                    }
                    if (!filtered && resume.isNotEmpty())
                        item(key = "resume", span = { GridItemSpan(maxLineSpan) }) {
                            Column {
                                SectionTitle(
                                    "Reprendre la lecture",
                                    Modifier.padding(horizontal = 18.dp),
                                )
                                LazyRow(
                                    contentPadding = PaddingValues(horizontal = 18.dp),
                                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                                ) {
                                    items(resume, key = { it.id }) { item ->
                                        Column(
                                            Modifier.width(205.dp)
                                                .clip(Round)
                                                .trackAction(item, selection, { play(item) })
                                        ) {
                                            SelectableCover(
                                                item,
                                                Modifier.fillMaxWidth().aspectRatio(1.77f),
                                                selection,
                                            )
                                            Text(
                                                item.title,
                                                Modifier.padding(top = 6.dp),
                                                style = type(14, 800),
                                                maxLines = 1,
                                                overflow = TextOverflow.Ellipsis,
                                            )
                                            Text(
                                                "À ${duration(item.position / 1000)}",
                                                style = type(12, 600),
                                                color = Muted,
                                            )
                                        }
                                    }
                                }
                            }
                        }
                    item(key = "library-actions", span = { GridItemSpan(maxLineSpan) }) {
                        when {
                            (!hasLibrary || !filtered && media.isEmpty()) && !model.importing ->
                                Hint(
                                    "Ta bibliothèque",
                                    "Retrouve les morceaux et les vidéos de tes dossiers Kava ou ajoute d’autres fichiers du téléphone.",
                                    Icons.Outlined.LibraryMusic,
                                ) {
                                    MainButton("Retrouver mes médias", Icons.Outlined.FolderOpen) {
                                        restore = true
                                    }
                                    TextAction("Ajouter des médias", Icons.Outlined.Add) {
                                        add = true
                                    }
                                }
                            hasLibrary ->
                                Column {
                                    SectionTitle(
                                        if (filtered) "Résultats · ${results.size}"
                                        else order.label,
                                        Modifier.padding(
                                            start = 18.dp,
                                            end = 6.dp,
                                            top = 4.dp,
                                            bottom = 4.dp,
                                        ),
                                        actions = actions,
                                    )
                                    if (results.isEmpty()) emptyResults()
                                }
                        }
                    }
                    itemsIndexed(results, key = { _, m -> m.id }) { i, m -> mediaItem(i, m) }
                }
        }
        SelectionBar(model, selection, shelf.library)
    }
    if (model.browsing) LibraryExplore(model, shelf.library, onRename = { old, new ->
        selectedLabels = selectedLabels.toSet().renameLabel(old, new).toTypedArray()
    }) { model.browsing = false }
    if (saveView) NameDialog("Enregistrer cette vue", "", "Nom de la playlist dynamique", { saveView = false }) { name ->
        model.action {
            val saved = if (location == LibraryDeviceFilter.PHONE) filter.copy(mode = Availability.LOCAL) else filter
            val list = Playlist(name = name.playlistName(), rule = saved.encodeRule(playlistId))
            model.app.catalog.create(list)
            saveView = false
            filters = false
            model.message("Vue enregistrée. Elle suivra les changements de la bibliothèque.")
        }
    }
    if (restore) RestoreFolders(model) { restore = false }
    if (add)
        KavaSheet({ add = false }) {
            val folders by
                produceState(emptyList<LinkedFolder>()) { value = model.app.files.linkedFolders() }
            Column(Modifier.verticalScroll(rememberScrollState())) {
                SectionTitle("Ajouter à la bibliothèque")
                Text(
                    "Kava lit les fichiers à leur emplacement d’origine.",
                    style = type(14),
                    color = Muted,
                )
                SheetAction(Icons.Outlined.AudioFile, "Choisir des fichiers", "Audio et vidéo") {
                    add = false
                    open.launch(arrayOf("audio/*", "video/*"))
                }
                SheetAction(
                    Icons.Outlined.FolderOpen,
                    "Choisir un dossier",
                    "Inclure les sous-dossiers",
                ) {
                    add = false
                    tree.launch(null)
                }
                SheetAction(
                    Icons.Outlined.Restore,
                    "Retrouver mes médias",
                    "Music/Kava et Movies/Kava",
                ) {
                    add = false
                    restore = true
                }
                SheetAction(Icons.Outlined.Link, "Télécharger depuis un lien") {
                    add = false
                    model.page = Page.DOWNLOADS
                }
                if (folders.isNotEmpty()) {
                    HorizontalDivider(color = Rule)
                    SectionTitle("Dossiers liés")
                    Text(
                        "Actualise un dossier pour ajouter ses nouveaux fichiers.",
                        style = type(14),
                        color = Muted,
                    )
                    folders.forEach { linked ->
                        Row(
                            Modifier.fillMaxWidth().padding(vertical = 6.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            ItemText(linked.name, "", Modifier.weight(1f))
                            ActionIcon(Icons.Outlined.Refresh, "Actualiser ${linked.name}") {
                                add = false
                                model.import(listOf(linked.uri), tree = true)
                            }
                            ActionIcon(Icons.Outlined.LinkOff, "Dissocier ${linked.name}") {
                                add = false
                                detach = linked
                            }
                        }
                    }
                }
            }
        }
    detach?.let { linked ->
        Confirm(
            "Dissocier « ${linked.name} » ?",
            "Les médias ajoutés depuis ce dossier seront retirés de Kava et de ses playlists. Les fichiers resteront sur le téléphone.",
            "Dissocier",
            { detach = null },
        ) {
            detach = null
            model.detach(linked)
        }
    }
    if (filters)
        KavaSheet({ filters = false }) {
            androidx.compose.foundation.lazy.LazyColumn {
                item {
                    SectionTitle("Trier et filtrer") {
                        TextAction("Réinitialiser") {
                            reset()
                            order = Order.NEW
                        }
                    }
                    Chips {
                        Order.entries.forEach { o ->
                            PillChoice(o.label, order == o, Icons.AutoMirrored.Outlined.Sort) {
                                order = o
                            }
                        }
                    }
                    quickFilters()
                    if (location == LibraryDeviceFilter.ALL) Chips {
                        Availability.entries.filterNot { connected && it == Availability.LOCAL }.forEach { mode ->
                            PillChoice(mode.label, mode == availability) { availability = mode }
                        }
                    }
                    OptionSwitch("Lecture commencée", started) { started = it }
                    OptionSwitch("Sans playlist", unclassified) {
                        unclassified = it
                        if (it) playlistId = null
                    }
                    OutlinedTextField(minimum, { minimum = it.filter(Char::isDigit).take(5) },
                        singleLine = true, label = { Text("Durée supérieure à… (minutes)") },
                        modifier = Modifier.fillMaxWidth(), shape = Round)
                    if (labels.isNotEmpty()) {
                        SectionTitle("Étiquettes à combiner")
                        Chips { labels.forEach { label ->
                            PillChoice(label, label in selectedLabels) {
                                selectedLabels = if (label in selectedLabels)
                                    selectedLabels.filterNot { it == label }.toTypedArray() else selectedLabels + label
                            }
                        } }
                    }
                    FilterSection("Sources", shelf.library.map { it.source }, source) { source = it }
                    FilterSection(
                        "Playlists",
                        playlists.filter { it.rule.isEmpty() }.map { it.name },
                        playlist?.name.orEmpty(),
                    ) { selected ->
                        playlistId = playlists.find { it.name == selected }?.id
                        if (playlistId != null) unclassified = false
                    }
                    FilterSection("Dossiers", media.map { it.folder }, folder) { folder = it }
                    FilterSection("Formats", media.map { it.format }, format) { format = it }
                    if (location != LibraryDeviceFilter.PC) SheetAction(Icons.Outlined.BookmarkAdd, "Enregistrer cette vue",
                        if (connected) "Créer une playlist dynamique sur ce téléphone" else "Créer une playlist dynamique") {
                        saveView = true
                    }
                    MainButton(
                        "Afficher les résultats (${results.size})",
                        modifier = Modifier.fillMaxWidth().padding(top = 12.dp),
                    ) {
                        filters = false
                    }
                }
            }
        }
}

@Composable
private fun LibraryDeviceFilters(location: LibraryDeviceFilter, choose: (LibraryDeviceFilter) -> Unit) {
    Row(
        Modifier.fillMaxWidth().selectableGroup().background(Soft, Round).padding(3.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        for (option in LibraryDeviceFilter.entries) {
            val selected = option == location
            Box(
                Modifier.weight(if (option == LibraryDeviceFilter.ALL) .5f else 1.15f)
                    .clip(Round)
                    .background(if (selected) Green else Color.Transparent)
                    .selectable(selected, role = Role.Tab) { choose(option) }
                    .heightIn(min = 42.dp)
                    .padding(horizontal = 3.dp, vertical = 5.dp),
                contentAlignment = Alignment.Center,
            ) {
                Text(option.label, style = type(13, if (selected) 800 else 650),
                    color = if (selected) Cream else Green, textAlign = TextAlign.Center)
            }
        }
    }
}

@Composable
private fun AlphabeticalResults(
    index: LibraryIndex,
    grid: LazyGridState,
    columns: Int,
    mosaic: Boolean,
    typing: Boolean,
    order: Order,
    filtered: Boolean,
    toggleSearch: () -> Unit,
    search: @Composable () -> Unit,
    deviceFilters: (@Composable () -> Unit)?,
    quickFilters: @Composable () -> Unit,
    activeFilters: @Composable () -> Unit,
    actions: @Composable RowScope.() -> Unit,
    empty: @Composable () -> Unit,
    media: @Composable (Int, Media) -> Unit,
) {
    val focus = LocalFocusManager.current
    val sections = index.sections
    val chosen = remember(grid, sections) { mutableStateOf<LetterSection?>(null) }
    val current =
        remember(grid, sections) {
            derivedStateOf {
                val first = grid.firstVisibleItemIndex
                chosen.value?.takeIf { !grid.canScrollForward && it.header >= first }
                    ?: sections.atGridItem(first)
            }
        }
    // Keep a tapped short final section selected even when it cannot reach the very top.
    val select: (LetterSection) -> Unit = {
        chosen.value = it
        grid.requestScrollToItem(it.header)
    }
    BoxWithConstraints(Modifier.fillMaxSize()) {
        val compact = maxHeight < 440.dp
        // Use the existing toolbar on wide, short screens. This keeps the A–Z
        // picker and does not take height away from the tracks or mini-player.
        val labelSpace = maxWidth / LocalDensity.current.fontScale.coerceAtLeast(1f)
        val inlineDevices = compact && deviceFilters != null && labelSpace >= 620.dp
        Column(Modifier.fillMaxSize()) {
            Column(Modifier.padding(horizontal = 16.dp)) {
                search()
                if (!compact) {
                    quickFilters()
                    activeFilters()
                }
            }
            if (!typing)
                Row(
                    Modifier.fillMaxWidth()
                        .padding(start = 14.dp, end = 5.dp, top = 5.dp, bottom = 5.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    if (sections.size > 1) LetterPicker(sections, current, select)
                    val count = index.items.size
                    if (inlineDevices) Box(Modifier.weight(1f).padding(horizontal = 8.dp)) {
                        deviceFilters?.invoke()
                    }
                    if (!inlineDevices || labelSpace >= 750.dp) Text(
                        when {
                            labelWidth() < 185.dp && sections.size > 1 -> ""
                            labelWidth() < 350.dp -> count.toString()
                            filtered -> if (count == 1) "1 résultat" else "$count résultats"
                            else -> if (count == 1) "1 titre" else "$count titres"
                        },
                        if (inlineDevices) Modifier else Modifier.weight(1f).padding(start = 10.dp),
                        style = type(14, 700),
                        color = Muted,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    ActionIcon(Icons.Outlined.Search, "Rechercher", onClick = toggleSearch)
                    actions()
                }
            HorizontalDivider(color = Rule)
            Box(Modifier.weight(1f)) {
                if (sections.isEmpty()) {
                    Column(Modifier.verticalScroll(rememberScrollState())) { empty() }
                    return@Box
                }
                val hasRail = sections.size > 1
                LazyVerticalGrid(
                    columns = GridCells.Fixed(columns),
                    state = grid,
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                    contentPadding =
                        PaddingValues(
                            start = if (mosaic) 16.dp else 0.dp,
                            end = if (!mosaic) 0.dp else if (hasRail) 2.dp else 16.dp,
                            bottom = 14.dp,
                        ),
                    modifier =
                        Modifier.fillMaxSize().padding(end = if (hasRail) RailWidth else 0.dp),
                ) {
                    sections.forEach { section ->
                        item(
                            key = "group-${section.letter}",
                            span = { GridItemSpan(maxLineSpan) },
                            contentType = "letter",
                        ) {
                            Row(
                                Modifier.fillMaxWidth()
                                    .padding(
                                        start = if (mosaic) 0.dp else 16.dp,
                                        end = if (mosaic) 0.dp else 6.dp,
                                        top = 7.dp,
                                        bottom = 6.dp,
                                    )
                                    .semantics(mergeDescendants = true) { heading() },
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Text(
                                    section.letter.toString(),
                                    style = type(22, 800),
                                    color = Green,
                                )
                                HorizontalDivider(
                                    Modifier.weight(1f).padding(horizontal = 12.dp),
                                    color = Rule,
                                )
                                Text(
                                    if (section.count == 1) "1 titre"
                                    else "${section.count} titres",
                                    style = type(12, 650),
                                    color = Muted,
                                )
                            }
                        }
                        items(section.count, key = { index.items[section.first + it].id }) { i ->
                            media(i, index.items[section.first + i])
                        }
                    }
                }
                if (hasRail) AlphabetRail(sections, current, order == Order.ARTIST, select = select)
            }
        }
    }
    LaunchedEffect(grid, chosen) {
        grid.interactionSource.interactions.collect {
            if (it is androidx.compose.foundation.interaction.DragInteraction.Start) {
                chosen.value = null
                focus.clearFocus()
            }
        }
    }
}

@Composable
private fun LibraryItem(
    media: Media,
    i: Int,
    columns: Int,
    mosaic: Boolean,
    landscape: Boolean,
    order: Order,
    selection: TrackSelection,
    play: () -> Unit,
    menu: () -> Unit,
) {
    val artist = order == Order.ARTIST
    val name = media.performer.ifBlank { if (artist) "Artiste inconnu" else media.source }
    val title = if (artist) name else media.title
    val detail = when {
        media.missing -> "À relier"
        media.onlineOnly -> "En ligne · " + if (artist) media.title else name
        artist -> media.title
        else -> name
    }
    if (!mosaic) {
        MediaRow(media, play, menu, artistFirst = artist, selection = selection)
        return
    }
    val left = if (order.alphabetical) 0.dp else if (i % columns == 0) 16.dp else 6.dp
    val right = if (order.alphabetical) 0.dp else if (i % columns == columns - 1) 16.dp else 6.dp
    Column(
        Modifier.padding(start = left, end = right, bottom = 12.dp).alpha(if (media.missing) .55f else 1f)
            .clip(RoundedCornerShape(12.dp))
            .trackAction(media, selection, play)
    ) {
        SelectableCover(
            media,
            Modifier.fillMaxWidth().aspectRatio(if (landscape) 1.78f else 1f),
            selection,
        )
        Row(
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier.padding(top = 5.dp),
        ) {
            Column(Modifier.weight(1f)) {
                Text(
                    title,
                    style = type(14, 800),
                    maxLines = if (artist) 1 else 2,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    detail,
                    style = type(12, 550),
                    color = Muted,
                    maxLines = if (artist) 2 else 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            if (!selection.active)
                IconButton(menu, modifier = Modifier.width(38.dp)) {
                    Icon(Icons.Outlined.MoreHoriz, "Options de ${media.title}", tint = Green)
                }
        }
    }
}

@Composable
private fun SelectableCover(media: Media, modifier: Modifier, selection: TrackSelection) {
    Box {
        MediaCover(media, modifier)
        if (selection.active && !media.fromPc)
            SelectionMark(
                media.id in selection.ids,
                Modifier.align(Alignment.TopStart).padding(7.dp),
            )
    }
}

@Composable
private fun FilterSection(
    title: String,
    values: List<String>,
    selected: String,
    change: (String) -> Unit,
) {
    val choices = values.filter { it.isNotBlank() }.distinct().sorted()
    if (choices.isNotEmpty()) {
        SectionTitle(title)
        Chips {
            PillChoice("Tout", selected == "") { change("") }
            choices.forEach { option ->
                PillChoice(option, option == selected) {
                    change(if (option == selected) "" else option)
                }
            }
        }
    }
}

@Composable
fun MediaCover(media: Media, modifier: Modifier) {
    Box(modifier.clip(RoundedCornerShape(12.dp))) {
        Art(media, Modifier.matchParentSize())
        if (media.fromPc) PcBadge(Modifier.align(Alignment.TopStart).padding(7.dp))
        if (media.favorite)
            Box(
                Modifier.align(Alignment.TopStart)
                    .padding(7.dp)
                    .background(Forest.copy(alpha = .84f), CircleShape)
                    .padding(6.dp)
            ) {
                Icon(Icons.Outlined.Favorite, "Favori", Modifier.size(16.dp), Gold)
            }
        Row(
            Modifier.align(Alignment.BottomEnd)
                .padding(7.dp)
                .background(Color.Black.copy(.72f), RoundedCornerShape(6.dp))
                .padding(horizontal = 5.dp, vertical = 3.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(
                if (media.kind == Kind.AUDIO) Icons.Outlined.MusicNote else Icons.Outlined.Movie,
                media.kind.label,
                Modifier.size(14.dp),
                Color.White,
            )
            if (media.seconds > 0)
                Text(
                    duration(media.seconds),
                    Modifier.padding(start = 3.dp),
                    style = type(11, 750),
                    color = Color.White,
                )
        }
        if (media.position > 0 && media.seconds > 0)
            LinearProgressIndicator(
                { (media.position / (1000f * media.seconds)).coerceIn(0f, 1f) },
                Modifier.align(Alignment.BottomStart).fillMaxWidth().height(4.dp),
                Gold,
                Color.Black.copy(.45f),
                drawStopIndicator = {},
            )
    }
}

@Composable
private fun PcBadge(modifier: Modifier = Modifier) {
    Row(
        modifier.background(Forest, RoundedCornerShape(6.dp))
            .padding(horizontal = 6.dp, vertical = 3.dp),
        horizontalArrangement = Arrangement.spacedBy(4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(Icons.Outlined.Computer, null, Modifier.size(14.dp), Gold)
        Text("PC", color = Cream, style = type(11, 800))
    }
}

@Composable
internal fun MediaRow(
    media: Media,
    play: () -> Unit,
    menu: () -> Unit,
    artistFirst: Boolean = false,
    selection: TrackSelection? = null,
    drag: Boolean = false,
    playlist: Boolean = false,
    playback: String? = null,
    found: Boolean = false,
    extra: @Composable RowScope.() -> Unit = {},
) {
    val checked = selection?.ids?.contains(media.id) == true
    Row(
        Modifier.fillMaxWidth()
            .background(
                when {
                    checked -> Soft
                    found -> Gold.copy(alpha = .23f)
                    playback != null && selection?.active != true -> Soft
                    else -> Color.Transparent
                }
            )
            .alpha(if (media.missing) .55f else 1f)
            .trackAction(media, selection, play, drag)
            .padding(
                start = if (selection?.active == true) 10.dp else 18.dp,
                end = 6.dp,
                top = 11.dp,
                bottom = 11.dp,
            ),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (selection?.active == true && !media.fromPc) {
            SelectionMark(checked)
            Spacer(Modifier.width(8.dp))
        }
        Art(media, Modifier.size(60.dp))
        Spacer(Modifier.width(12.dp))
        if (playlist) PlaylistTrackText(media, playback, Modifier.weight(1f))
        else if (artistFirst)
            ItemText(media.performer.ifBlank { "Artiste inconnu" }, media.title, Modifier.weight(1f))
        else ItemText(media.title, media.detail, Modifier.weight(1f))
        if (media.fromPc) PcBadge(Modifier.padding(start = 6.dp))
        extra()
        if (selection?.active != true)
            ActionIcon(Icons.Outlined.MoreVert, "Options de ${media.title}", onClick = menu)
        else if (drag)
            Icon(
                Icons.Outlined.DragHandle,
                "Déplacer ${media.title}",
                Modifier.padding(horizontal = 6.dp),
                Green,
            )
        else Spacer(Modifier.width(8.dp))
    }
    HorizontalDivider(Modifier.padding(horizontal = 18.dp), color = Rule)
}
