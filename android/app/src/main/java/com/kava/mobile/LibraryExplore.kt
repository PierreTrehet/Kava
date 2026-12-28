package com.kava.mobile

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.FactCheck
import androidx.compose.material.icons.automirrored.outlined.Label
import androidx.compose.material.icons.automirrored.outlined.ManageSearch
import androidx.compose.material.icons.automirrored.outlined.Undo
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

internal enum class BrowseBy(val label: String) {
    ARTIST("Artistes"),
    ALBUM("Albums"),
    CREATOR("Créateurs"),
    FOLDER("Dossiers");

    fun key(item: Media) =
        when (this) {
            ARTIST -> item.performer
            ALBUM -> item.album
            CREATOR -> if (!item.imported) item.creator else ""
            FOLDER -> item.folder
        }
}

private val guestMarker = Regex("""(?i)(?:\s+[\[(]?(?:feat\.?|ft\.?|featuring|avec)\s+|\s*;\s*)""")

/** Keep band names intact. Only explicit credit separators introduce another performer. */
internal fun Media.creditedPerformers(): List<String> {
    val value = performer.trim()
    if (artist.isBlank()) return listOf(value)
    val parts = value.split(guestMarker)
    if (parts.size == 1) return listOf(value)
    return parts
        .map { it.trim().trimEnd(')', ']').trimEnd() }
        .filter { it.isNotBlank() }
        .distinctBy { it.lowercase() }
}

internal data class CollectionCard(val name: String, val items: List<Media>)

internal fun collectionCards(
    items: List<Media>,
    field: BrowseBy,
    text: String,
): List<CollectionCard> {
    val query = text.trim().searchKey()
    val grouped =
        if (field == BrowseBy.ARTIST) {
            val cards = linkedMapOf<String, MutableList<Media>>()
            for (item in items) for (name in item.creditedPerformers()) cards.getOrPut(name) {
                mutableListOf()
            } += item
            cards
        } else items.groupBy(field::key)
    return grouped.entries
        .filter { it.key.isNotBlank() && it.key.searchKey().contains(query) }
        .map { (name, rows) ->
            CollectionCard(
                name,
                rows.sortedWith(
                    compareBy<Media> { it.album.searchKey() }
                        .thenBy { it.discNumber.coerceAtLeast(1) }
                        .thenBy {
                            trackNumber(it.trackNumber, it.title, it.fileName) ?: Int.MAX_VALUE
                        }
                        .thenBy { it.title.searchKey() }
                ),
            )
        }
        .sortedBy { it.name.searchKey() }
}

@Composable
internal fun LibraryExplore(
    model: KavaModel,
    rows: List<Media>,
    onRename: (String, String) -> Unit,
    close: () -> Unit,
) {
    var mode by remember { mutableStateOf<BrowseBy?>(null) }
    var card by remember { mutableStateOf<CollectionCard?>(null) }
    var renaming by remember { mutableStateOf<String?>(null) }
    var labels by remember { mutableStateOf(false) }
    var duplicates by remember { mutableStateOf(false) }
    var check by remember { mutableStateOf(false) }
    var query by remember { mutableStateOf("") }
    val groups by
        produceState(emptyList(), rows, query, mode) {
            val active = mode
            if (active != null)
                value = withContext(Dispatchers.Default) { collectionCards(rows, active, query) }
        }
    val allLabels = remember(rows) { rows.flatMap { it.labels }.toSortedSet() }
    if (duplicates) {
        DuplicateBrowser(model, rows) { duplicates = false }
        return
    }
    if (check) {
        IndexStatus(model, rows) { check = false }
        return
    }
    fun back() {
        when {
            card != null -> card = null
            labels -> labels = false
            mode != null -> {
                mode = null
                query = ""
            }
            else -> close()
        }
    }
    KavaSheet(::back) {
        val selected = card
        SectionTitle(selected?.name ?: mode?.label ?: if (labels) "Étiquettes" else "Explorer") {
            TextAction(if (mode != null || labels) "Retour" else "Fermer", onClick = ::back)
        }
        if (selected != null) {
            val entries = selected.items
            val playable = entries.filter { it.playable }
            LazyColumn {
                item {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Art(entries.first(), Modifier.size(78.dp))
                        Spacer(Modifier.width(14.dp))
                        ItemText(
                            countLabel(entries.size, "titre"),
                            listOfNotNull(
                                    duration(entries.sumOf { it.seconds }),
                                    entries
                                        .map { it.album }
                                        .filter(String::isNotEmpty)
                                        .distinct()
                                        .size
                                        .takeIf { it > 0 }
                                        ?.let { countLabel(it, "album") },
                                )
                                .joinToString(" · "),
                            Modifier.weight(1f),
                        )
                        ActionIcon(
                            Icons.Outlined.PlayCircle,
                            "Lire dans l’ordre affiché",
                            enabled = playable.isNotEmpty(),
                        ) {
                            close()
                            model.play(playable.first(), playable)
                        }
                    }
                }
                entries
                    .groupBy { it.album to it.discNumber }
                    .forEach { (section, group) ->
                        if (section.first.isNotEmpty() || section.second > 0)
                            item {
                                SectionTitle(
                                    listOfNotNull(
                                            section.first.takeIf(String::isNotBlank),
                                            section.second.takeIf { it > 0 }?.let { "Disque $it" },
                                        )
                                        .joinToString(" · ")
                                )
                            }
                        items(group, key = { it.id }) { media ->
                            val detail =
                                when {
                                    mode == BrowseBy.ARTIST &&
                                        selected.name != media.creditedPerformers().firstOrNull() ->
                                        "Participation · " + media.performer
                                    mode == BrowseBy.ARTIST -> media.album
                                    else -> media.performer
                                }
                            ExploreRow(media, detail) {
                                close()
                                model.menu = media
                            }
                        }
                    }
            }
        } else if (mode != null) {
            SearchField(query, "Rechercher…", { query = it }) { query = "" }
            LazyColumn {
                if (groups.isEmpty())
                    item {
                        Text("Aucun résultat pour cette rubrique.", style = type(14), color = Muted)
                    }
                items(groups, key = { it.name }) { group ->
                    Row(
                        Modifier.fillMaxWidth().clickable { card = group }.padding(vertical = 8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Art(group.items.first(), Modifier.size(54.dp))
                        Spacer(Modifier.width(12.dp))
                        ItemText(
                            group.name,
                            countLabel(group.items.size, "titre"),
                            Modifier.weight(1f),
                        )
                    }
                }
            }
        } else if (labels) {
            LazyColumn {
                if (allLabels.isEmpty())
                    item {
                        Text(
                            "Ajoute une étiquette depuis « Modifier la fiche » sur un titre ou une sélection.",
                            style = type(14),
                            color = Muted,
                        )
                    }
                items(allLabels.toList()) { label ->
                    SheetAction(
                        Icons.AutoMirrored.Outlined.Label,
                        label,
                        "Renommer ou retirer sur toutes les fiches",
                    ) {
                        renaming = label
                    }
                }
            }
        } else
            LazyColumn {
                item {
                    SheetAction(
                        Icons.AutoMirrored.Outlined.ManageSearch,
                        "Chercher partout",
                        "Médias, playlists, artistes, dossiers et transferts",
                    ) {
                        close()
                        model.globalSearch = true
                    }
                    SheetAction(
                        Icons.Outlined.History,
                        "Reprendre",
                        "Session, ajouts non lus et playlists épinglées",
                    ) {
                        close()
                        model.resumeHome = true
                    }
                    SheetAction(Icons.Outlined.Person, "Artistes") { mode = BrowseBy.ARTIST }
                    SheetAction(Icons.Outlined.Album, "Albums") { mode = BrowseBy.ALBUM }
                    SheetAction(Icons.Outlined.VideoLibrary, "Créateurs") {
                        mode = BrowseBy.CREATOR
                    }
                    SheetAction(Icons.Outlined.FolderOpen, "Dossiers") { mode = BrowseBy.FOLDER }
                    HorizontalDivider(color = Rule)
                    SheetAction(Icons.AutoMirrored.Outlined.Label, "Étiquettes") { labels = true }
                    if (model.undoEdits.isNotEmpty())
                        SheetAction(
                            Icons.AutoMirrored.Outlined.Undo,
                            "Annuler les dernières corrections",
                            countLabel(model.undoEdits.size, "titre"),
                        ) {
                            model.action {
                                model.app.database.applyOverrides(model.undoEdits)
                                model.undoEdits = emptyMap()
                                model.app.backups.changed()
                                model.message("Corrections annulées.")
                            }
                        }
                    SheetAction(Icons.Outlined.Compare, "Doublons et versions") {
                        duplicates = true
                    }
                    SheetAction(
                        Icons.AutoMirrored.Outlined.FactCheck,
                        "État de l’index",
                        "Vérifier et relier les fichiers",
                    ) {
                        check = true
                    }
                }
            }
    }
    renaming?.let { old ->
        NameDialog(
            "Gérer l’étiquette",
            old,
            "Vide pour retirer l’étiquette",
            { renaming = null },
            true,
        ) { replacement ->
            renaming = null
            model.action {
                val name = replacement.playlistName(60)
                model.app.database.renameLabel(old, name)
                model.undoEdits =
                    model.undoEdits.mapValues { (_, item) ->
                        item.copy(labels = item.labels.renameLabel(old, name))
                    }
                onRename(old, name)
                model.app.backups.changed()
            }
        }
    }
}

@Composable
internal fun ExploreRow(media: Media, detail: String = media.detail, onClick: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().clickable(onClick = onClick).padding(vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Art(media, Modifier.size(49.dp))
        Spacer(Modifier.width(12.dp))
        ItemText(media.title, detail, Modifier.weight(1f))
    }
}

internal data class Moment(val item: Media, val time: Long, val text: String, val source: String)

internal fun matchingMoments(
    byId: Map<String, Media>,
    bookmarks: List<Bookmark>,
    chapters: List<RecordingMetadata>,
    query: String,
): List<Moment> {
    val words = query.searchKey().trim().split(' ').filter { it.isNotBlank() }
    fun matches(text: String) = words.all(text.searchKey()::contains)
    return bookmarks.mapNotNull { mark ->
        val item = byId[mark.mediaId] ?: return@mapNotNull null
        if (!matches(mark.name + " " + mark.note)) return@mapNotNull null
        Moment(item, mark.start, mark.name, "Repère")
    } +
        chapters.flatMap { data ->
            val item =
                byId[data.mediaId]?.takeIf { it.size == data.bytes } ?: return@flatMap emptyList()
            data
                .sections()
                .filter { matches(it.title) }
                .map { Moment(item, it.start, it.title, "Chapitre") }
        }
}

private class SearchResults(
    val media: List<Media>,
    val artists: List<CollectionCard>,
    val playlists: List<PlaylistHit>,
    val folders: List<CollectionCard>,
    val transfers: List<Media>,
    val markers: List<Moment>,
    val captions: List<Moment>,
) {
    val empty
        get() =
            media.isEmpty() &&
                artists.isEmpty() &&
                playlists.isEmpty() &&
                folders.isEmpty() &&
                transfers.isEmpty() &&
                markers.isEmpty() &&
                captions.isEmpty()
}

@Composable
internal fun GlobalSearch(model: KavaModel, rows: List<Media>, close: () -> Unit) {
    val summaries by model.playlistIndex.collectAsStateWithLifecycle()
    val query = model.searchEverywhere
    val data = model.app.database.playback()
    val bookmarks by
        remember(model) { model.app.database.extras().observeMarks() }
            .collectAsStateWithLifecycle(initialValue = emptyList())
    val chapters by
        remember(data) { data.observeChapters() }
            .collectAsStateWithLifecycle(initialValue = emptyList())
    val active by model.app.listening.searchText.collectAsStateWithLifecycle()
    var expanded by remember(query) { mutableStateOf(setOf<String>()) }
    val results by
        produceState<SearchResults?>(null, rows, summaries, query, bookmarks, chapters, active) {
            if (query.isBlank()) {
                value = null
                return@produceState
            }
            value =
                withContext(Dispatchers.Default) {
                    val library = rows.filter { it.inLibrary }
                    val hit = LibraryFilter(Order.NEW, query = query).applyTo(rows).items
                    val byId = library.associateBy { it.id }
                    val markers = matchingMoments(byId, bookmarks, chapters, query)
                    val needle = captionsQuery(query)
                    val captions =
                        if (!active || needle.isBlank()) emptyList()
                        else
                            data.search(needle).mapNotNull { line ->
                                val item = byId[line.mediaId] ?: return@mapNotNull null
                                val source =
                                    listOf(line.name, line.language)
                                        .filter { it.isNotBlank() }
                                        .joinToString(" · ")
                                Moment(item, line.start, captionExcerpt(line.text, query), source)
                            }
                    SearchResults(
                        hit.filter { it.inLibrary },
                        collectionCards(library, BrowseBy.ARTIST, query),
                        PlaylistBrowse(query).applyTo(summaries.orEmpty()),
                        collectionCards(library, BrowseBy.FOLDER, query),
                        hit.filter { !it.hidden && !it.imported },
                        markers,
                        captions,
                    )
                }
        }
    KavaSheet(close) {
        SectionTitle("Chercher partout") { TextAction("Fermer", onClick = close) }
        SearchField(query, "Titre, artiste, repère, sous-titre…", { model.searchEverywhere = it }) {
            model.searchEverywhere = ""
        }
        val found = results
        if (found == null) {
            Text(
                "Saisis quelques mots pour rechercher dans toutes les rubriques.",
                style = type(14),
                color = Muted,
            )
        } else
            LazyColumn {
                fun <T> section(name: String, entries: List<T>, render: @Composable (T) -> Unit) {
                    if (entries.isEmpty()) return
                    item {
                        SectionTitle(name + " · " + entries.size) {
                            if (entries.size > 4)
                                TextAction(if (name in expanded) "Réduire" else "Voir tout") {
                                    expanded =
                                        if (name in expanded) expanded - name else expanded + name
                                }
                        }
                    }
                    items(if (name in expanded) entries else entries.take(4)) { render(it) }
                }
                section("Médias", found.media) { row ->
                    ExploreRow(row) {
                        close()
                        model.menu = row
                    }
                }
                val moment: @Composable (Moment) -> Unit = { match ->
                    SheetAction(
                        Icons.Outlined.PlayCircle,
                        match.text,
                        formatPosition(match.time) + " · " + match.item.title + "\n" + match.source,
                    ) {
                        close()
                        if (match.item.playable) model.playAt(match.item, match.time)
                        else model.menu = match.item
                    }
                }
                section("Repères et chapitres", found.markers, moment)
                section("Sous-titres", found.captions, moment)
                section("Playlists", found.playlists) { hit ->
                    SheetAction(
                        Icons.Outlined.LibraryMusic,
                        hit.summary.list.name,
                        hit.match?.title ?: hit.summary.detail,
                    ) {
                        close()
                        model.selectedPlaylist = hit.summary.list.id
                        model.playlistMatch = hit.match?.id
                        model.page = Page.PLAYLISTS
                    }
                }
                section("Artistes", found.artists) { artist ->
                    SheetAction(
                        Icons.Outlined.Person,
                        artist.name,
                        countLabel(artist.items.size, "titre"),
                    ) {
                        model.searchEverywhere = artist.name
                        expanded = setOf("Médias")
                    }
                }
                section("Dossiers", found.folders) { folder ->
                    SheetAction(
                        Icons.Outlined.FolderOpen,
                        folder.name,
                        countLabel(folder.items.size, "titre"),
                    ) {
                        close()
                        model.libraryFolder = folder.name
                        model.page = Page.LIBRARY
                        model.resumeHome = false
                    }
                }
                section("Transferts", found.transfers) { row ->
                    ExploreRow(row, row.phase.label) {
                        close()
                        model.menu = row
                    }
                }
                if (found.empty) item { Text("Aucun résultat.", style = type(14), color = Muted) }
            }
    }
}
