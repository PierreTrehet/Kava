package com.kava.mobile

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import org.json.JSONArray

private fun NearbyDifference.description(value: String, catalog: NearbyCatalog): String = when (field) {
    "position" -> duration((value.toLongOrNull() ?: 0) / 1000)
    "order" -> runCatching {
        val ids = JSONArray(value).nearbyStrings()
        ids.take(6).joinToString(" → ") { catalog.items[it]?.title ?: "Indisponible" } +
            (if (ids.size > 6) " … (${ids.size} titres)" else "")
    }.getOrDefault("")
    "tags" -> runCatching { JSONArray(value).nearbyStrings().joinToString(" · ") }.getOrDefault("")
    "favorite" -> if (value == "true") "Favori" else "Non favori"
    "title", "artist" -> value.ifEmpty { "Valeur du fichier" }
    else -> value
}.ifEmpty { "Vide" }

@Composable
private fun NearbyOrderComparison(change: NearbyDifference, catalog: NearbyCatalog) {
    val pc = remember(change.pc) { JSONArray(change.pc).nearbyStrings() }
    val phone = remember(change.phone) { JSONArray(change.phone).nearbyStrings() }
    val differences = remember(pc, phone) { nearbyChangedRanks(pc, phone) }
    var opened by remember(change.key) { mutableStateOf(false) }
    if (differences.isEmpty()) return
    OutlinedButton(onClick = { opened = true }, modifier = Modifier.fillMaxWidth()) {
        Text(if (differences.size == 1) "Voir le titre différent" else "Comparer les ${differences.size} places différentes")
    }
    if (!opened) return
    fun describe(key: String?): String {
        if (key == null) return "Aucun titre"
        val card = catalog.items[key] ?: return "Indisponible"
        return listOf(
            card.title, card.artist.ifEmpty { card.creator }, card.format.uppercase(),
            if (card.seconds > 0) duration(card.seconds) else "",
        ).filter(String::isNotBlank).joinToString(" · ")
    }
    AlertDialog(
        onDismissRequest = { opened = false },
        title = { Text("Différences d’ordre") },
        text = {
            LazyColumn(
                Modifier.heightIn(max = 420.dp).fillMaxWidth(),
                verticalArrangement = Arrangement.spacedBy(9.dp),
            ) {
                items(differences, key = { it }) { rank ->
                    Text("Position ${rank + 1}", style = type(14, 800), color = Green)
                    Text("PC · ${describe(pc.getOrNull(rank))}", style = type(14, 650))
                    Text("Téléphone · ${describe(phone.getOrNull(rank))}", style = type(14, 650))
                    HorizontalDivider(Modifier.padding(top = 9.dp), color = Rule)
                }
            }
        },
        confirmButton = { TextButton(onClick = { opened = false }) { Text("Fermer") } }
    )
}

@Composable
private fun NearbyConflict(nearby: Nearby, ui: NearbyUi, change: NearbyDifference) {
    val pc = remember(change, ui.catalog) { change.description(change.pc, ui.catalog) }
    val phone = remember(change, ui.catalog) { change.description(change.phone, ui.catalog) }
    NearbyCard {
        Text(change.label, style = type(12, 800), color = Green)
        Text(change.title, style = type(16, 800))
        if (change.conflict.isNotEmpty()) NearbyHint(change.conflict, true)
        if (change.field == "position") {
            NearbyHint("Une réécoute plus tôt dans le titre reste possible. Ferme le lecteur avant de choisir.")
            val previous = change.base?.toLongOrNull()
            val item = ui.catalog.items[change.id]
            if (item != null) NearbyHint(listOf(
                item.artist.ifEmpty { item.creator }, item.format.uppercase(),
                if (item.seconds > 0) duration(item.seconds) else "",
            ).filter(String::isNotBlank).joinToString(" · "))
            if (previous != null) NearbyHint("Dernière position commune · ${duration(previous / 1000L)}")
            if (ui.local.lastSync > 0) NearbyHint("Comparaison du ${nearbyDate(ui.local.lastSync)}")
        }
        if (change.field == "order") NearbyHint("L’autre ordre sera conservé dans une playlist séparée.")
        Text("PC · $pc", style = type(14, 750))
        if (change.pcTime > 0) NearbyHint(nearbyDate(change.pcTime))
        Text("Téléphone · $phone", style = type(14, 750))
        if (change.phoneTime > 0) NearbyHint(nearbyDate(change.phoneTime))
        if (change.field == "order") NearbyOrderComparison(change, ui.catalog)
        if (!change.writable) NearbyHint("Le PC est en lecture seule. Tu peux laisser la version locale en attente.")
        val enabled = !ui.working && ui.connected
        Button(
            onClick = { nearby.resolve(change, true) },
            enabled = enabled, modifier = Modifier.fillMaxWidth()
        ) { Text("Utiliser la version du PC") }
        if (change.writable && change.canSend(change.phone)) OutlinedButton(
            onClick = { nearby.resolve(change, false) },
            enabled = enabled, modifier = Modifier.fillMaxWidth()
        ) { Text("Utiliser celle du téléphone") }
    }
}

@Composable
private fun NearbyPermissions(nearby: Nearby, ui: NearbyUi) {
    val policy = ui.catalog.policy
    val prefs = ui.local.prefs
    val enabled = !ui.working
    var writes by remember { mutableStateOf(false) }
    val locked = "À autoriser d’abord sur le PC."
    NearbyCard {
        Text("Données à synchroniser", style = type(17, 800))
        NearbyHint("Seulement pour les titres partagés par ce PC et identifiés sur ce téléphone.")
        NearbyToggle(
            "Favoris", prefs.favorites && policy.favorites, enabled && policy.favorites,
            if (policy.favorites) "" else locked
        ) { nearby.preferences(prefs.copy(favorites = it)) }
        NearbyToggle(
            "Reprise de lecture", prefs.positions && policy.positions, enabled && policy.positions,
            if (policy.positions) "Vidéos et pistes audio d’au moins dix minutes." else locked
        ) { nearby.preferences(prefs.copy(positions = it)) }
        NearbyToggle(
            "Corrections de titre et d’artiste, étiquettes",
            prefs.metadata && policy.metadata, enabled && policy.metadata,
            if (policy.metadata) "Les albums, notes et pochettes personnelles restent sur chaque appareil." else locked
        ) { nearby.preferences(prefs.copy(metadata = it)) }
        NearbyToggle(
            "Liens des playlists suivies", prefs.links && policy.links, enabled && policy.links,
            if (policy.links) "Enregistrer automatiquement les nouvelles pages publiques." else locked
        ) { nearby.preferences(prefs.copy(links = it)) }
        HorizontalDivider(color = Rule)
        NearbyToggle(
            "Modifier dans les deux sens", prefs.writable && policy.writable, enabled && policy.writable,
            if (!policy.writable) locked else "Les modifications locales pourront aussi changer la bibliothèque du PC."
        ) { if (it) writes = true else nearby.preferences(prefs.copy(writable = false)) }
        NearbyHint("Aucun fichier local ne sera supprimé par le suivi. Les désaccords restent à trancher.")
    }
    if (writes) NearbyConfirm(
        "Modifier aussi le PC ?",
        "Les changements indépendants seront fusionnés. Choisis toi-même entre deux versions en conflit.",
        "Autoriser", { writes = false }
    ) { nearby.preferences(prefs.copy(writable = true)) }
}

@Composable
private fun NearbyAllowance(nearby: Nearby, ui: NearbyUi) {
    val prefs = ui.local.prefs
    var limit by remember(prefs.limitMiB) { mutableStateOf(prefs.limitMiB.toString()) }
    val value = limit.toIntOrNull()
    val selected = ui.catalog.lists.filter { it.id in prefs.offline }
    val total = selected.flatMap { it.ids }.distinct().sumOf { ui.catalog.items[it]?.size ?: 0L }
    NearbyCard {
        Text("Copies automatiques", style = type(16, 800))
        NearbyHint("Volume des listes hors connexion · ${fileSize(total)} avant comparaison.")
        OutlinedTextField(
            value = limit, onValueChange = { limit = it.filter(Char::isDigit).take(7) },
            singleLine = true, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
            modifier = Modifier.fillMaxWidth(), label = { Text("Limite pour les copies · Mo") }
        )
        if (value != prefs.limitMiB) OutlinedButton(
            enabled = !ui.working && value != null && value in 1..1_048_576,
            onClick = { if (value != null) nearby.preferences(prefs.copy(limitMiB = value)) }
        ) { Text("Enregistrer la limite") }
        NearbyHint("Au-delà de cette limite, les nouvelles copies attendent. Les fichiers déjà présents restent disponibles.")
    }
}

@Composable
internal fun NearbyFollow(nearby: Nearby, ui: NearbyUi) {
    val prefs = ui.local.prefs
    val lists = ui.catalog.lists
    val enabled = !ui.working
    var query by remember { mutableStateOf("") }
    val visible = remember(lists, query) {
        val normalized = query.trim().searchKey()
        lists.filter { normalized in it.name.searchKey() }
    }
    var offline by remember { mutableStateOf<NearbyList?>(null) }
    Column(Modifier.fillMaxSize()) {
        LazyColumn(
            Modifier.weight(1f).fillMaxWidth(), contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            item {
                SectionTitle("Suivi et reprise")
                NearbyHint("Dernier échange · ${nearbyDate(ui.local.lastSync)}")
                if (!ui.connected) NearbyHint("Le suivi reprendra quand le PC sera disponible.")
                if (ui.copiesDeferred)
                    NearbyHint("Mise hors connexion en attente. Vérifie la limite et l’espace libre. Les liens autorisés restent disponibles.", true)
                if (ui.ambiguousIds.isNotEmpty()) {
                    val names = ui.ambiguousIds.mapNotNull { ui.catalog.items[it]?.title }
                    if (names.isNotEmpty()) NearbyHint(
                        "Suivi suspendu pour ${nearbyCount(names.size, "fiche")} du PC · " +
                            names.joinToString(" · ", limit = 3) + ". " +
                            "Plusieurs fiches partagent la même copie sur ce téléphone. " +
                            "Dans Mes appareils sur le PC, partage une seule fiche par copie, puis relance la comparaison.",
                        true
                    )
                }
                if (ui.unresolved > 0) NearbyHint(
                    "${nearbyCount(ui.unresolved, "playlist")} en attente. Vérifie les titres sans équivalent sur l’autre appareil.",
                    true
                )
            }
            if (ui.issues.isNotEmpty()) {
                item { SectionTitle("À choisir · ${ui.issues.size}") }
                items(ui.issues, key = { it.key }) { NearbyConflict(nearby, ui, it) }
            }
            item { NearbyPermissions(nearby, ui) }
            item {
                SectionTitle("Playlists à suivre")
                if (lists.isEmpty()) NearbyHint("Partage une playlist depuis le PC pour la suivre ici.")
                else NearbyHint("Les listes du PC sont en lecture seule par défaut. Reçois les titres manquants ou active leurs liens ou leurs copies automatiques.")
                if (lists.size > 5) OutlinedTextField(
                    value = query, onValueChange = { query = it }, label = { Text("Chercher une playlist") },
                    singleLine = true, modifier = Modifier.fillMaxWidth(),
                )
            }
            if (lists.isNotEmpty()) item { NearbyAllowance(nearby, ui) }
            items(visible, key = { it.id }) { group ->
                val followed = group.id in prefs.following
                val copies = group.ids.count { ui.matches[it]?.availableLocally == true }
                NearbyCard {
                    NearbyToggle(
                        group.name, followed, enabled, "$copies / ${group.ids.size} sur ce téléphone"
                    ) { yes ->
                        nearby.preferences(
                            if (yes) prefs.copy(following = prefs.following + group.id)
                            else prefs.copy(following = prefs.following - group.id, offline = prefs.offline - group.id)
                        )
                    }
                    if (followed) {
                        NearbyToggle("Maintenir hors connexion", group.id in prefs.offline, enabled) { yes ->
                            if (yes) offline = group else nearby.preferences(prefs.copy(offline = prefs.offline - group.id))
                        }
                        if (group.ids.isNotEmpty()) OutlinedButton(
                            enabled = enabled && ui.local.receiving.isEmpty() && ui.local.sending.isEmpty(),
                            onClick = {
                                val selection = NearbySelection(
                                    group.ids, if (prefs.links) NearbyMode.BOTH else NearbyMode.COPY, listOf(group.id)
                                )
                                nearby.review(selection)
                            }
                        ) { Text("Vérifier les copies") }
                    }
                }
            }
        }
        NearbyBar(
            if (prefs.writable && ui.catalog.policy.writable) "Dans les deux sens" else "PC en lecture seule",
            nearbyCount(prefs.following.size, "playlist suivie", "playlists suivies")
        ) {
            Button(onClick = { nearby.sync() }, enabled = enabled) { Text("Synchroniser") }
        }
    }
    offline?.let { list ->
        NearbyConfirm(
            "Garder ${list.name} hors connexion ?",
            "Les nouveaux fichiers partagés de cette playlist seront copiés sur le réseau local lors du suivi, dans la limite de ${prefs.limitMiB} Mo. Les fichiers retirés resteront sur le téléphone.",
            "Activer", { offline = null }
        ) { nearby.preferences(prefs.copy(offline = prefs.offline + list.id)) }
    }
}

@Composable
internal fun NearbyJournal(nearby: Nearby, ui: NearbyUi) {
    var clear by remember { mutableStateOf(false) }
    val local = ui.local
    LazyColumn(
        Modifier.fillMaxSize(), contentPadding = PaddingValues(16.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp)
    ) {
        item {
            SectionTitle("Journal de la liaison") {
                if (local.journal.isNotEmpty()) ActionIcon(
                    Icons.Outlined.DeleteOutline, "Effacer le journal", enabled = !ui.working
                ) { clear = true }
            }
            NearbyHint("Sur ce téléphone · 60 événements récents au maximum.")
        }
        if (local.receipts.isNotEmpty()) item {
            NearbyHint("${nearbyCount(local.receipts.size, "accusé")} de réception en attente de connexion.")
        }
        if (local.journal.isEmpty()) item {
            Hint("Aucun échange", "Les copies et les synchronisations apparaîtront ici.", Icons.Outlined.History)
        }
        items(local.journal) { entry ->
            NearbyCard {
                NearbyHint(nearbyDate(entry.time))
                Text(entry.text, style = type(14, 750))
            }
        }
    }
    if (clear) NearbyConfirm(
        "Effacer le journal ?", "Seuls les événements affichés sur ce téléphone seront effacés.",
        "Effacer", { clear = false }
    ) { nearby.clearLog() }
}
