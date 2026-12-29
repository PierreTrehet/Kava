package com.kava.mobile

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.PlaylistPlay
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

@Composable
internal fun NearbyPhoneScreen(nearby: Nearby, model: KavaModel, ui: NearbyUi) {
    val media by model.media.collectAsStateWithLifecycle()
    val selected = ui.phoneDraft ?: ui.local.streaming
    val all = selected.wholeLibrary
    val index = if (all) null else model.playlistIndex.collectAsStateWithLifecycle().value
    // Parsing large sets of public URLs belongs off the UI thread. A title
    // appearing in many playlists still only needs to be validated once.
    val eligible by produceState<List<Media>?>(null, media) {
        value = withContext(Dispatchers.Default) { media.filter { it.phoneStreamable } }
    }
    val titles = eligible.orEmpty()
    val lists = remember(index, titles) {
        if (index == null) emptyList() else {
            val ids = titles.mapTo(hashSetOf()) { it.id }
            index.map { list -> list.list to list.entries.filter { it.id in ids } }
        }
    }
    val fromLists = remember(lists, selected.playlistIds) {
        lists.filter { it.first.id in selected.playlistIds }
            .flatMap { it.second }.mapTo(hashSetOf()) { it.id }
    }
    val rows = remember(titles, fromLists, selected) {
        titles.filter { selected.includes(it.id, it.id in fromLists) }
    }
    val active = ui.phone
    val filesOnly = active?.webStreaming == false && rows.any { it.onlineOnly }
    val changed = selected != ui.local.streaming
    val limit = rows.size > NEARBY_MAX_ITEMS
    val loaded = eligible != null && (all || index != null)
    val ready = loaded && !ui.working && (!limit || all) && selected.libraryExcludedIds.size <= NEARBY_MAX_ITEMS
    var playlists by remember(all) { mutableStateOf(false) }
    var chosenOnly by remember(all) { mutableStateOf(false) }
    var query by remember(all) { mutableStateOf("") }
    val tracks by produceState(titles, titles, rows, selected, query, chosenOnly) {
        value = withContext(Dispatchers.Default) {
            val scope = when {
                !chosenOnly -> titles
                all -> titles.filter { it.id in selected.libraryExcludedIds }
                else -> rows
            }
            TrackFilter(query).applyTo(scope).visible
        }
    }
    val visibleLists = remember(lists, selected.playlistIds, query, chosenOnly) {
        val words = query.searchKey().split(" ").filter { it.isNotBlank() }
        lists.filter { (list, _) ->
            (!chosenOnly || list.id in selected.playlistIds) && words.all(list.name.searchKey()::contains)
        }
    }

    Column(Modifier.fillMaxSize()) {
        LazyColumn(
            Modifier.weight(1f).fillMaxWidth(), contentPadding = PaddingValues(14.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            item {
                SectionTitle("Vers ${ui.device?.name}") {
                    if (all && selected.libraryExcludedIds.isNotEmpty()) {
                        TextAction("Tout inclure") { nearby.editStreaming(selected.copy(libraryExcludedIds = emptySet())) }
                    } else if (!all && (selected.ids.isNotEmpty() || selected.playlistIds.isNotEmpty())) {
                        TextAction("Tout décocher") { nearby.editStreaming(selected.copy(
                            ids = emptySet(), playlistIds = emptySet(), excludedIds = emptySet(),
                        )) }
                    }
                }
                Chips {
                    NearbyChoice("Toute la bibliothèque", all, !ui.working) {
                        nearby.editStreaming(selected.copy(wholeLibrary = true))
                    }
                    NearbyChoice("Ma sélection", !all, !ui.working) {
                        nearby.editStreaming(selected.copy(wholeLibrary = false))
                    }
                }
                NearbyHint(
                    if (filesOnly) "Ce PC peut lire tes fichiers. Mets Kava à jour sur le PC pour lire aussi tes liens."
                    else if (all) "Ce PC pourra lire tes fichiers en Wi-Fi et tes liens publics sur Internet. Les ajouts sont inclus, sauf exclusions."
                    else "Ce PC pourra lire les titres cochés sans copie. Les fichiers passent par le Wi-Fi et les liens publics par Internet.",
                )
                if (active != null && changed) NearbyHint("Les changements prendront effet avec « Appliquer ».")
                if (!ui.connected) TextButton(onClick = { nearby.reconnect() }, enabled = !ui.working) {
                    Text("Reconnecter le PC")
                }
                Chips {
                    if (all) {
                        NearbyChoice("Tous les titres", !chosenOnly) { chosenOnly = false }
                        NearbyChoice("Exclusions", chosenOnly) { chosenOnly = true }
                    } else {
                        NearbyChoice("Titres", !playlists) { playlists = false; query = "" }
                        NearbyChoice("Playlists", playlists) { playlists = true; query = "" }
                        NearbyChoice("Sélection", chosenOnly) { chosenOnly = !chosenOnly }
                    }
                }
                if (playlists) {
                    OutlinedTextField(
                        query, { query = it }, modifier = Modifier.fillMaxWidth(), singleLine = true,
                        placeholder = { Text("Nom de la playlist") }, shape = Round,
                    )
                    NearbyHint("Un retrait prend effet automatiquement. Pour inclure les ajouts, actualise le partage.")
                } else NearbySearch(query) { query = it }
            }
            if (!loaded) item { LinearProgressIndicator(Modifier.fillMaxWidth()) }
            else if (playlists) {
                if (visibleLists.isEmpty()) item { NearbyHint("Aucune playlist pour ce choix.") }
                items(visibleLists, key = { "group-${it.first.id}" }) { (list, entries) ->
                    NearbyRow(
                        list.name, nearbyCount(entries.size, "titre disponible", "titres disponibles"),
                        if (entries.isEmpty()) "Aucun titre à partager" else "Playlist",
                        list.id in selected.playlistIds,
                        { nearby.editStreaming(selected.togglePlaylist(list.id)) },
                        cover = { Icon(Icons.AutoMirrored.Outlined.PlaylistPlay, null, tint = Green) },
                    )
                }
            } else {
                if (tracks.isEmpty()) item { NearbyHint("Aucun titre disponible pour ce choix.") }
                items(tracks, key = { it.id }) { media ->
                    val viaList = media.id in fromLists
                    val checked = selected.includes(media.id, viaList)
                    NearbyRow(
                        media.title, media.performer,
                        when {
                            (all || viaList) && !checked -> "Exclu du streaming"
                            media.onlineOnly && filesOnly -> "Mise à jour du PC requise"
                            media.onlineOnly && viaList && media.id !in selected.ids -> "Lien inclus par playlist"
                            media.onlineOnly -> "Lien · ${media.source}"
                            viaList && media.id !in selected.ids -> "Inclus par playlist"
                            else -> "${media.format} · ${fileSize(media.size)}"
                        },
                        checked, { nearby.editStreaming(selected.toggleTitle(media.id, viaList)) },
                        cover = { Art(media, Modifier.size(44.dp).clip(RoundedCornerShape(9.dp))) },
                    )
                }
            }
        }
        if (active != null) {
            val checking = active.checked < active.total
            val waiting = ui.local.streaming.wholeLibrary && !checking && active.published == 0
            val detail = when {
                checking -> "Vérification · ${active.checked} / ${active.total}"
                filesOnly -> "Fichiers uniquement"
                ui.local.streaming.wholeLibrary -> "Ajouts automatiques"
                active.published < active.total -> nearbyCount(
                    active.total - active.published, "titre non partagé", "titres non partagés",
                )
                else -> ""
            }
            NearbyBar(
                when {
                    waiting -> "En attente de titres"
                    active.published == 0 -> "Préparation"
                    else -> "En streaming · ${active.published}"
                },
                detail,
            ) { TextAction("Arrêter", color = Danger) { nearby.stopStreaming() } }
        }
        NearbyBar(
            nearbyCount(rows.size, "titre"),
            when {
                limit -> "12 000 titres maximum à la fois"
                all -> nearbyCount(selected.libraryExcludedIds.size, "exclusion")
                else -> nearbyCount(selected.playlistIds.size, "playlist")
            },
            selectionCount = rows.size,
        ) {
            if (active == null && changed) TextButton(
                onClick = { nearby.applyStreaming(selected, rows, publish = false) }, enabled = ready,
            ) { Text("Enregistrer") }
            val clear = active != null && changed && !all && rows.isEmpty()
            if (active == null || changed || !all) Button(
                enabled = ready && (clear || ui.hasLiveCatalog && (all || rows.isNotEmpty())),
                onClick = { nearby.applyStreaming(selected, rows, publish = !clear) },
            ) {
                Text(when {
                    active == null -> "Partager"
                    changed -> "Appliquer"
                    else -> "Actualiser"
                })
            }
        }
    }
}
