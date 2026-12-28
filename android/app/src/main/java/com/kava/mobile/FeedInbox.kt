package com.kava.mobile

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.Undo
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import java.text.DateFormat
import java.util.Date

@Composable
internal fun FeedInbox(model: KavaModel, close: () -> Unit) {
    val app = model.app
    val db = app.database.feeds()
    val subscriptions = app.subscriptions
    val feeds by remember { db.observe() }.collectAsStateWithLifecycle(emptyList())
    val episodes by remember { db.inbox() }.collectAsStateWithLifecycle(emptyList())
    val busy by subscriptions.busy.collectAsStateWithLifecycle()
    var source by remember { mutableStateOf("") }
    var add by remember { mutableStateOf(false) }
    var channel by remember { mutableStateOf(false) }
    var selected by remember { mutableStateOf<String?>(null) }
    var remove by remember { mutableStateOf<Feed?>(null) }
    var unseen by remember { mutableStateOf(true) }
    var info by remember { mutableStateOf("") }
    val visible =
        episodes.filter { (!unseen || !it.read) && (selected == null || selected == it.feed) }

    fun refresh(feed: Feed, create: Boolean = false) {
        if (busy) return
        model.action {
            info = ""
            try {
                val count = subscriptions.refresh(feed, create)
                info = countLabel(count, "nouveauté")
                selected = feed.url
                source = ""
                add = false
            } catch (error: KavaError) {
                info = error.userMessage()
            }
        }
    }

    KavaSheet(close) {
        SectionTitle("Podcasts et chaînes") {
            ActionIcon(Icons.Outlined.Add, "Suivre une source") { add = !add }
            ActionIcon(Icons.Outlined.Close, "Fermer", onClick = close)
        }
        if (busy) LinearProgressIndicator(Modifier.fillMaxWidth())
        if (info.isNotBlank()) Text(info, color = Green, style = type(14, 650))
        LazyColumn(
            Modifier.weight(1f, fill = false),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            if (add || feeds.isEmpty())
                item {
                    Chips {
                        PillChoice("Podcast RSS", !channel) { channel = false }
                        PillChoice("Chaîne", channel) { channel = true }
                    }
                    OutlinedTextField(
                        source,
                        { source = it.trim().take(8192) },
                        modifier = Modifier.fillMaxWidth(),
                        enabled = !busy,
                        shape = Round,
                        maxLines = 3,
                        label = {
                            Text(if (channel) "Page de la chaîne" else "Adresse HTTPS du flux RSS")
                        },
                    )
                    Text(
                        "Les titres restent dans cette boîte. Aucun téléchargement automatique par défaut.",
                        Modifier.padding(vertical = 8.dp),
                        style = type(13),
                        color = Muted,
                    )
                    MainButton(
                        "Suivre cette source",
                        Icons.Outlined.RssFeed,
                        enabled = !busy && source.isNotEmpty(),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        val url = Links.stable(source)
                        if (url == null) info = TEMPORARY_LINK
                        else refresh(Feed(url, Links.source(url), channel), create = true)
                    }
                }
            if (feeds.isNotEmpty())
                item {
                    Chips {
                        PillChoice("Toutes les sources", selected == null) { selected = null }
                        feeds.forEach { feed ->
                            PillChoice(feed.title, selected == feed.url) { selected = feed.url }
                        }
                    }
                }
            items(feeds.filter { it.url == selected }, key = { "feed:" + it.url }) { feed ->
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    ItemText(
                        feed.title,
                        if (feed.checked > 0)
                            DateFormat.getDateTimeInstance(DateFormat.SHORT, DateFormat.SHORT)
                                .format(Date(feed.checked))
                        else "À actualiser",
                        Modifier.weight(1f),
                    )
                    ActionIcon(Icons.Outlined.Refresh, "Actualiser", enabled = !busy) {
                        refresh(feed)
                    }
                    ActionIcon(Icons.Outlined.DeleteOutline, "Ne plus suivre", enabled = !busy) {
                        remove = feed
                    }
                }
                if (feed.error.isNotBlank()) Text(feed.error, style = type(13), color = Danger)
                OptionSwitch(
                    "Actualiser chaque jour",
                    feed.automatic,
                    "Android peut différer le contrôle.",
                ) { enabled ->
                    model.action {
                        db.put(
                            feed.copy(automatic = enabled, limit = if (enabled) feed.limit else 0)
                        )
                        subscriptions.schedule()
                    }
                }
                if (feed.automatic) {
                    Text("Télécharger les nouveautés à chaque actualisation", style = type(13, 700))
                    Chips {
                        listOf(0, 1, 3, 5, 10).forEach { limit ->
                            PillChoice(
                                if (limit == 0) "Jamais" else "Max. $limit",
                                feed.limit == limit,
                            ) {
                                model.action { db.put(feed.copy(limit = limit)) }
                            }
                        }
                    }
                }
            }
            if (feeds.isNotEmpty())
                item {
                    SectionTitle(countLabel(visible.size, "titre")) {
                        TextAction(if (unseen) "Tout afficher" else "Nouveautés") {
                            unseen = !unseen
                        }
                    }
                }
            items(visible, key = { it.id }) { entry ->
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text(
                            entry.title,
                            style = type(15, 750),
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis,
                        )
                        Text(
                            listOfNotNull(
                                    entry.creator,
                                    entry.seconds.takeIf { it > 0 }?.let(::duration),
                                )
                                .joinToString(" · "),
                            color = Muted,
                            style = type(13),
                        )
                    }
                    ActionIcon(Icons.Outlined.PlayCircle, "Analyser pour lire ou télécharger") {
                        close()
                        model.shared(entry.url)
                    }
                    ActionIcon(Icons.Outlined.BookmarkAdd, "Ajouter le lien à la bibliothèque") {
                        model.action {
                            app.database.saveOnline(
                                listOf(entry.candidate()),
                                app.options.value.choice().copy(kind = entry.kind),
                                app.options.value.folder,
                            )
                            db.seen(entry.id, true)
                            info = "Lien ajouté à la bibliothèque."
                        }
                    }
                    ActionIcon(
                        if (entry.read) Icons.AutoMirrored.Outlined.Undo else Icons.Outlined.Check,
                        if (entry.read) "Marquer comme nouveau" else "Marquer comme vu",
                    ) {
                        model.action { db.seen(entry.id, !entry.read) }
                    }
                }
            }
        }
    }
    remove?.let { feed ->
        Confirm(
            "Ne plus suivre cette source ?",
            "Les nouveautés de « " +
                feed.title +
                " » quitteront la boîte. Les fichiers et les fiches de la bibliothèque resteront disponibles.",
            "Ne plus suivre",
            { remove = null },
        ) {
            model.action {
                db.remove(feed.url)
                subscriptions.schedule()
            }
            remove = null
            selected = null
        }
    }
}
