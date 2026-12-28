package com.kava.mobile

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.automirrored.outlined.PlaylistPlay
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

internal enum class PlaylistTool {
    MENU,
    GROUPS,
    CLOCK,
    MERGE,
    READY,
    M3U,
    EXPORT,
    IMPORT,
}

@Composable
internal fun StudioSheet(
    title: String,
    back: () -> Unit,
    content: @Composable ColumnScope.() -> Unit,
) {
    KavaSheet(back) {
        SectionTitle(title) {
            ActionIcon(Icons.AutoMirrored.Outlined.ArrowBack, "Retour", onClick = back)
        }
        content()
    }
}

@Composable
internal fun StudioHelp(text: String, warning: Boolean = false) {
    Text(
        text,
        Modifier.padding(vertical = 6.dp),
        style = type(13, 600),
        color = if (warning) Danger else Muted,
    )
}

@Composable
internal fun PlaylistStudio(
    model: KavaModel,
    index: List<PlaylistSummary>,
    media: List<Media>,
    first: Playlist?,
    start: PlaylistTool,
    close: () -> Unit,
) {
    var tool by rememberSaveable { mutableStateOf(start) }
    var ids by rememberSaveable { mutableStateOf(listOfNotNull(first?.id)) }
    var choosing by rememberSaveable { mutableStateOf(false) }
    val selected =
        remember(ids, index) {
            val byId = index.associateBy { it.list.id }
            ids.mapNotNull { byId[it] }
        }
    val back = { if (tool == start) close() else tool = PlaylistTool.MENU }
    if (choosing) {
        val max =
            when (tool) {
                PlaylistTool.MERGE -> 2
                PlaylistTool.M3U -> 1
                else -> Int.MAX_VALUE
            }
        ChoosePlaylists(index, ids, max, { choosing = false }) {
            ids = it
            choosing = false
        }
        return
    }
    val choose: @Composable () -> Unit = {
        val detail =
            when {
                selected.isNotEmpty() ->
                    selected.take(2).joinToString(" · ") { it.list.name } +
                        if (selected.size > 2) " · +" + (selected.size - 2) else ""
                tool == PlaylistTool.CLOCK -> "Toute la bibliothèque"
                tool == PlaylistTool.MERGE -> "Sélectionne d’abord la première, puis la seconde."
                else -> "Aucune playlist choisie"
            }
        if (index.isNotEmpty())
            SheetAction(
                Icons.Outlined.Checklist,
                when (tool) {
                    PlaylistTool.MERGE -> "Choisir deux playlists"
                    PlaylistTool.M3U -> "Playlist à exporter"
                    else -> "Choisir les playlists"
                },
                detail,
            ) {
                choosing = true
            }
        else if (tool != PlaylistTool.CLOCK) StudioHelp("Crée ou importe une première playlist.")
    }
    when (tool) {
        PlaylistTool.MENU ->
            KavaSheet(close) {
                SectionTitle("Outils des playlists") {
                    ActionIcon(Icons.Outlined.Close, "Fermer", onClick = close)
                }
                Column(Modifier.weight(1f, false).verticalScroll(rememberScrollState())) {
                    first?.let { StudioHelp("Sélection · " + it.name) }
                    SheetAction(
                        Icons.Outlined.Workspaces,
                        "Mes univers",
                        "Regrouper les playlists sans déplacer les fichiers",
                    ) {
                        tool = PlaylistTool.GROUPS
                    }
                    SheetAction(
                        Icons.Outlined.Schedule,
                        "Composer selon la durée",
                        "Des titres entiers pour le temps disponible",
                    ) {
                        tool = PlaylistTool.CLOCK
                    }
                    if (index.size > 1)
                        SheetAction(
                            Icons.Outlined.Merge,
                            "Comparer et fusionner",
                            "Conserver les deux listes d’origine",
                        ) {
                            tool = PlaylistTool.MERGE
                        }
                    if (index.isNotEmpty())
                        SheetAction(
                            Icons.Outlined.OfflinePin,
                            "Prête hors ligne ?",
                            "Vérifier les accès et préparer un trajet",
                        ) {
                            tool = PlaylistTool.READY
                        }
                    HorizontalDivider(Modifier.padding(vertical = 8.dp), color = Rule)
                    SheetAction(
                        Icons.AutoMirrored.Outlined.PlaylistPlay,
                        "Importer ou exporter une M3U8",
                        "Les chemins des fichiers uniquement",
                    ) {
                        tool = PlaylistTool.M3U
                    }
                    if (index.isNotEmpty())
                        SheetAction(
                            Icons.Outlined.FolderZip,
                            "Emporter les fichiers",
                            "Un ZIP unique ou des volumes de 1 Gio",
                        ) {
                            tool = PlaylistTool.EXPORT
                        }
                    SheetAction(
                        Icons.Outlined.FileOpen,
                        "Importer une archive",
                        "Ouvrir un ZIP ou un dossier de volumes",
                    ) {
                        tool = PlaylistTool.IMPORT
                    }
                }
            }
        PlaylistTool.GROUPS -> PlaylistGroups(model, selected, choose, back)
        PlaylistTool.CLOCK -> TimeComposer(model, selected, media, choose, back, close)
        PlaylistTool.MERGE -> MergePlaylists(model, selected, choose, back, close)
        PlaylistTool.READY -> CheckOffline(model, selected, choose, back, close)
        PlaylistTool.M3U -> ExchangeM3u(model, selected.singleOrNull(), media, choose, back, close)
        PlaylistTool.EXPORT -> PackPlaylists(model, selected, choose, back, close)
        PlaylistTool.IMPORT -> UnpackPlaylists(model, back, close)
    }
}

@Composable
private fun ChoosePlaylists(
    index: List<PlaylistSummary>,
    initial: List<String>,
    max: Int,
    back: () -> Unit,
    apply: (List<String>) -> Unit,
) {
    var ids by remember { mutableStateOf(initial.take(max)) }
    var query by remember { mutableStateOf("") }
    val rows =
        remember(index, query) {
            val key = query.searchKey().trim()
            if (key.isEmpty()) index else index.filter { it.nameKey.contains(key) }
        }
    val positions = remember(ids) { ids.withIndex().associate { it.value to it.index + 1 } }
    StudioSheet("Choisir les playlists", back) {
        OutlinedTextField(
            query,
            { query = it },
            label = { Text("Rechercher") },
            singleLine = true,
            shape = Round,
            modifier = Modifier.fillMaxWidth(),
        )
        if (max == 2) StudioHelp("L’ordre de sélection détermine la première playlist.")
        LazyColumn(Modifier.weight(1f, false)) {
            items(rows, key = { it.list.id }) { row ->
                val id = row.list.id
                val number = positions[id]
                Row(
                    Modifier.fillMaxWidth()
                        .heightIn(min = 60.dp)
                        .toggleable(
                            number != null,
                            enabled = number != null || ids.size < max || max == 1,
                            role = Role.Checkbox,
                            onValueChange = {
                                ids =
                                    when {
                                        number != null -> ids - id
                                        max == 1 -> listOf(id)
                                        ids.size < max -> ids + id
                                        else -> ids
                                    }
                            },
                        ),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Checkbox(
                        number != null,
                        null,
                        enabled = number != null || ids.size < max || max == 1,
                    )
                    Spacer(Modifier.width(10.dp))
                    ItemText(row.list.name, row.detail, Modifier.weight(1f))
                    if (number != null)
                        Text(number.toString(), style = type(15, 800), color = Green)
                }
            }
        }
        Row(
            Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            TextAction("Effacer") { ids = emptyList() }
            MainButton("Valider · " + ids.size) { apply(ids) }
        }
    }
}

@Composable
internal fun SaveStaticPlaylist(
    model: KavaModel,
    entries: List<Media>,
    title: String = "Créer une playlist",
    action: String = "Créer une playlist",
    done: () -> Unit,
) {
    var opened by remember { mutableStateOf(false) }
    MainButton(action, Icons.Outlined.Save, enabled = entries.isNotEmpty()) { opened = true }
    if (opened)
        NameDialog(title, "", "Nom de la playlist", { opened = false }) { name ->
            model.action {
                val list = model.app.database.staticPlaylist(name, entries)
                opened = false
                model.message("Playlist créée · " + list.name)
                done()
            }
        }
}

@Composable
private fun TimeComposer(
    model: KavaModel,
    lists: List<PlaylistSummary>,
    media: List<Media>,
    choose: @Composable () -> Unit,
    back: () -> Unit,
    close: () -> Unit,
) {
    var minutes by rememberSaveable { mutableStateOf("35") }
    var audio by rememberSaveable { mutableStateOf<Kind?>(null) }
    var favorite by rememberSaveable { mutableStateOf(false) }
    var search by rememberSaveable { mutableStateOf("") }
    val source =
        remember(lists, media) { if (lists.isEmpty()) media else lists.flatMap { it.entries } }
    val seconds = minutes.toLongOrNull()?.takeIf { it in 1..1440 }?.times(60)
    val plan by
        produceState<TimeMix?>(null, source, audio, favorite, seconds, search) {
            value = null
            if (seconds == null) return@produceState
            value =
                withContext(Dispatchers.Default) {
                    val words = search.searchKey().trim().split(" ").filter { it.isNotEmpty() }
                    val pool =
                        source.filter { row ->
                            row.availableLocally &&
                                (!favorite || row.favorite) &&
                                (audio == null || audio == row.kind) &&
                                (words.isEmpty() || words.all(row.searchableText()::contains))
                        }
                    composeForTime(pool, seconds)
                }
        }
    val result = plan
    StudioSheet("Composer une écoute", back) {
        LazyColumn(Modifier.weight(1f, false), verticalArrangement = Arrangement.spacedBy(7.dp)) {
            item { choose() }
            item {
                OutlinedTextField(
                    minutes,
                    { minutes = it.filter(Char::isDigit).take(4) },
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                    label = { Text("Durée en minutes") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                    shape = Round,
                    isError = seconds == null,
                )
                if (seconds == null) StudioHelp("Entre 1 et 1 440 minutes.", true)
                Chips {
                    PillChoice("Tous", audio == null) { audio = null }
                    Kind.entries.forEach { kind ->
                        PillChoice(kind.label, kind == audio) { audio = kind }
                    }
                    PillChoice("Favoris", favorite, Icons.Outlined.FavoriteBorder) {
                        favorite = !favorite
                    }
                }
                OutlinedTextField(
                    search,
                    { search = it },
                    label = { Text("Artiste, titre, étiquette…") },
                    singleLine = true,
                    shape = Round,
                    modifier = Modifier.fillMaxWidth(),
                )
                StudioHelp(
                    "Fichiers locaux entiers, en privilégiant ceux que tu n’as pas écoutés récemment."
                )
                if (result != null && seconds != null) {
                    ItemText(
                        countLabel(result.items.size, "titre") +
                            " · " +
                            duration(seconds - result.left),
                        "Marge · " + duration(result.left),
                    )
                    if (result.unknown > 0)
                        StudioHelp(
                            countLabel(result.unknown, "durée inconnue", "durées inconnues") +
                                " · non inclus"
                        )
                }
            }
            if (result != null && result.items.isNotEmpty()) {
                item {
                    Chips {
                        MainButton("Lire", Icons.Outlined.PlayArrow) {
                            close()
                            model.play(result.items.first(), result.items)
                        }
                        SaveStaticPlaylist(model, result.items, done = close)
                    }
                }
                items(result.items, key = { it.id }) { row ->
                    ExploreRow(row) {
                        close()
                        model.menu = row
                    }
                }
            }
        }
    }
}

@Composable
private fun MergePlaylists(
    model: KavaModel,
    lists: List<PlaylistSummary>,
    choose: @Composable () -> Unit,
    back: () -> Unit,
    close: () -> Unit,
) {
    var alternate by rememberSaveable { mutableStateOf(false) }
    StudioSheet("Comparer et fusionner", back) {
        choose()
        if (lists.size != 2) {
            StudioHelp(
                "Choisis deux playlists. Tu pourras créer une nouvelle liste avec leurs titres."
            )
            return@StudioSheet
        }
        val first = lists[0].entries
        val second = lists[1].entries
        val a = remember(first) { first.mapTo(hashSetOf()) { it.id } }
        val b = remember(second) { second.mapTo(hashSetOf()) { it.id } }
        val shared = remember(a, b) { a.intersect(b) }
        val merged = remember(first, second, alternate) { mergePlaylists(first, second, alternate) }
        LazyColumn(Modifier.weight(1f, false)) {
            item {
                ItemText(
                    countLabel(shared.size, "titre en commun", "titres en commun"),
                    "Première seulement · " +
                        (a.size - shared.size) +
                        "    Seconde · " +
                        (b.size - shared.size),
                )
                if (lists.any { it.missing > 0 })
                    StudioHelp(
                        "Seuls les titres identifiés sont inclus. Les références à retrouver restent dans les listes d’origine."
                    )
                Chips {
                    PillChoice("Première puis seconde", !alternate) { alternate = false }
                    PillChoice("Alterner", alternate) { alternate = true }
                }
                SaveStaticPlaylist(
                    model,
                    merged,
                    action = "Créer la fusion · " + merged.size,
                    done = close,
                )
            }
            items(merged, key = { it.id }) { row ->
                val where =
                    when (row.id) {
                        in shared -> "En commun"
                        in a -> "Première"
                        else -> "Seconde"
                    }
                ExploreRow(row, "$where · " + row.detail + " · " + row.fileName) {
                    close()
                    model.menu = row
                }
            }
        }
    }
}
