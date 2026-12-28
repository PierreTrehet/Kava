package com.kava.mobile

import android.content.ClipboardManager
import android.content.Intent
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowForward
import androidx.compose.material.icons.automirrored.outlined.PlaylistAdd
import androidx.compose.material.icons.automirrored.outlined.PlaylistPlay
import androidx.compose.material.icons.outlined.*
import androidx.compose.material.icons.automirrored.outlined.ManageSearch
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.core.net.toUri
import androidx.lifecycle.compose.collectAsStateWithLifecycle

private enum class QueueFilter(val label: String, val accepts: (Media) -> Boolean) {
    ALL("Tous", { true }),
    ACTIVE("En cours", { it.active || it.phase == Phase.SAVING }),
    PAUSED("En pause", { it.phase == Phase.PAUSED }),
    ERROR("Échecs", { it.phase == Phase.ERROR }),
    DONE("Terminés", { it.ready }),
}

@Composable
fun Downloads(model: KavaModel, all: List<Media>) {
    var filter by rememberSaveable { mutableStateOf(QueueFilter.ALL) }
    var query by rememberSaveable { mutableStateOf("") }
    var searching by rememberSaveable { mutableStateOf(false) }
    var inbox by rememberSaveable { mutableStateOf(false) }
    var controls by remember { mutableStateOf(false) }
    val listState = rememberLazyListState()
    val running by model.transfers.progress.collectAsStateWithLifecycle()
    val focus = LocalFocusManager.current
    val sorted =
        remember(all, query, filter) {
            val words = query.searchKey().trim().split(Regex("\\s+")).filter { it.isNotEmpty() }
            all.filter { media ->
                    filter.accepts(media) &&
                        (words.isEmpty() ||
                            run {
                                val key =
                                    "${media.title} ${media.creator} ${media.source}".searchKey()
                                words.all(key::contains)
                            })
                }
                .sortedWith(
                    compareBy<Media> {
                            when (it.phase) {
                                Phase.RUNNING,
                                Phase.SAVING -> 0
                                Phase.QUEUED -> 1
                                else -> 2
                            }
                        }
                        .thenBy { if (it.active || it.scheduled) it.queueRank.takeIf { rank -> rank != 0L } ?: it.created else -it.created }
                )
        }
    val latestBatch = remember(sorted) {
        sorted.groupBy(Media::created).filterValues { it.size > 1 }.maxByOrNull { it.key }
            ?.value?.let(::qualityExceptions)?.takeIf { it.files > 0 && it.summary.isNotEmpty() }
    }
    BackHandler(searching || model.analyzing || model.link.isNotBlank()) {
        if (searching) {
            searching = false
            query = ""
        } else model.updateLink("")
        focus.clearFocus()
    }
    LaunchedEffect(model.preview, model.analyzing) {
        if (model.preview != null || model.analyzing) focus.clearFocus()
        if (model.preview != null) {
            query = ""
            filter = QueueFilter.ALL
            listState.scrollToItem(0)
        }
    }
    LazyColumn(
        Modifier.fillMaxSize(),
        state = listState,
        contentPadding = PaddingValues(bottom = 24.dp),
    ) {
        item(key = "header") {
            Header(
                "Transferts",
                actions = {
                    TextButton(
                        onClick = {
                            focus.clearFocus()
                            model.dismissPreview()
                            model.batch = ""
                        },
                        colors =
                            ButtonDefaults.textButtonColors(
                                contentColor = Cream,
                                containerColor = Forest.copy(.88f),
                            ),
                        border = androidx.compose.foundation.BorderStroke(1.dp, Cream.copy(.45f)),
                        shape = Pill,
                    ) {
                        Icon(Icons.AutoMirrored.Outlined.PlaylistAdd, null, Modifier.size(20.dp))
                        Spacer(Modifier.width(6.dp))
                        Text(
                            if (labelWidth() < 270.dp) "Liens" else "Plusieurs liens",
                            style = type(13, 750),
                        )
                    }
                },
            ) {
                Spacer(Modifier.height(14.dp))
                LinkField(model)
            }
        }
        if (model.batchRemainder != null && model.preview == null)
            item {
                Box(Modifier.padding(horizontal = 18.dp)) {
                    TextAction("Vérifier le groupe suivant", Icons.AutoMirrored.Outlined.PlaylistPlay, onClick = model::showFollowingBatch)
                }
            }
        if (Links.instagramStory(model.link) && model.preview == null)
            item {
                Box(Modifier.padding(horizontal = 12.dp)) { StoryScope(model) }
            }
        if (model.analyzing && model.preview == null)
            item {
                Row(
                    Modifier.fillMaxWidth().background(Soft).padding(horizontal = 20.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp)
                    Text(
                        "Analyse du lien…",
                        Modifier.padding(start = 10.dp).weight(1f),
                        style = type(14, 700),
                    )
                    TextAction("Annuler", onClick = model::dismissPreview)
                }
            }
        val videoId = model.youTubeVerification
        if (videoId != null && model.preview == null) {
            item(key = "youtube-$videoId") { YouTubeVerificationCard(model, videoId) }
        } else if (model.analysisError.isNotEmpty() && model.preview == null)
            item {
                Column(
                    Modifier.padding(horizontal = 18.dp, vertical = 10.dp)
                        .fillMaxWidth()
                        .background(Danger.copy(alpha = .07f), Round)
                        .padding(start = 14.dp, end = 12.dp, top = 12.dp)
                ) {
                    Text(model.analysisError, color = Danger, style = type(14, 650))
                    ErrorActions(model, "Analyse", model.analysisError)
                    val link = Links.normalize(model.link)
                    if (link != null && Links.instagramMedia(link) &&
                        model.analysisError !in listOf(STORY_NO_SOUND, STORY_MUSIC))
                        InstagramAccount(model, retry = true)
                    if (link != null && Links.source(link) == "YouTube") {
                        val context = LocalContext.current
                        TextAction("Ouvrir dans YouTube", Icons.Outlined.PlayCircle) {
                            runCatching {
                                    context.startActivity(Intent(Intent.ACTION_VIEW, link.toUri()))
                                }
                                .onFailure {
                                    model.message("Aucune application ne peut ouvrir ce lien.")
                                }
                        }
                    }
                    Row {
                        TextAction("Réessayer", Icons.Outlined.Refresh) { model.analyze() }
                        TextAction("Fermer", onClick = model::dismissPreview)
                    }
                }
            }
        item(key = "filters") {
            Column(
                Modifier.windowInsetsPadding(
                        WindowInsets.safeDrawing.only(WindowInsetsSides.Horizontal)
                    )
                    .padding(start = 18.dp, end = 14.dp, top = 12.dp)
            ) {
                SectionTitle("Transferts") {
                    ActionIcon(Icons.Outlined.RssFeed, "Podcasts et chaînes") { inbox = true }
                    if (all.isNotEmpty()) {
                        ActionIcon(Icons.Outlined.Search, "Rechercher dans les transferts") {
                            searching = !searching
                            query = ""
                        }
                        ActionIcon(Icons.Outlined.MoreHoriz, "Gérer les transferts") { controls = true }
                    }
                }
                if (searching) TextAction("Chercher partout", Icons.AutoMirrored.Outlined.ManageSearch) {
                    model.searchEverywhere = query
                    model.globalSearch = true
                }
                if (searching)
                    SearchField(query, "Rechercher dans les transferts", { query = it }) {
                        query = ""
                        searching = false
                    }
                if (all.isNotEmpty())
                    Chips {
                        for (f in QueueFilter.entries) {
                            val count = all.count { f.accepts(it) }
                            if (count > 0 || f == filter)
                                PillChoice("${f.label}  $count", f == filter) { filter = f }
                        }
                    }
                else HorizontalDivider(color = Rule)
                if (latestBatch != null) Text(
                    "Dernier lot · " + countLabel(latestBatch.files, "fichier vérifié", "fichiers vérifiés") +
                        "\n" + latestBatch.summary, style = type(13, 650), color = Muted,
                    modifier = Modifier.padding(vertical = 8.dp))
            }
        }
        if (all.isEmpty() && !model.analyzing && model.analysisError.isBlank())
            item {
                Hint(
                    "Aucun transfert",
                    "Colle un lien ci-dessus ou utilise « Partager » depuis une autre application et choisis Kava.",
                    Icons.Outlined.FileDownload,
                )
            }
        if (sorted.isEmpty() && all.isNotEmpty())
            item {
                Hint(
                    "Aucun transfert",
                    "Essaie une autre recherche ou affiche tous les transferts.",
                    Icons.Outlined.SearchOff,
                ) {
                    TextAction("Afficher tout") {
                        filter = QueueFilter.ALL
                        query = ""
                    }
                }
            }
        items(sorted, key = { it.id }) { media ->
            TransferRow(media, running?.takeIf { it.id == media.id }?.progress, model)
        }
    }
    if (inbox) FeedInbox(model) { inbox = false }
    if (controls) {
        KavaSheet({ controls = false }) {
            SectionTitle("Gérer les transferts")
            val paused = all.filter { it.phase == Phase.PAUSED }.map { it.id }
            val failed = all.filter { it.phase == Phase.ERROR }.map { it.id }
            if (all.any { it.active || it.scheduled })
                SheetAction(Icons.Outlined.Pause, "Tout mettre en pause") {
                    controls = false
                    model.action { model.transfers.pauseAll() }
                }
            if (paused.isNotEmpty())
                SheetAction(Icons.Outlined.PlayArrow, "Tout reprendre") {
                    controls = false
                    model.action { model.transfers.resume(paused) }
                }
            if (failed.isNotEmpty())
                SheetAction(Icons.Outlined.Refresh, "Réessayer les échecs") {
                    controls = false
                    model.action { model.transfers.resume(failed) }
                }
            if (all.any { it.ready })
                SheetAction(
                    Icons.Outlined.CleaningServices,
                    "Masquer les transferts terminés",
                    "Les fichiers restent dans ta bibliothèque.",
                ) {
                    controls = false
                    filter = QueueFilter.ALL
                    model.action { model.app.catalog.clearHistory() }
                }
        }
    }
}

@Composable
private fun LinkField(model: KavaModel) {
    val context = LocalContext.current
    val focus = LocalFocusManager.current
    val blank = model.link.isBlank()
    val placeholder =
        when {
            labelWidth() < 265.dp -> "Lien"
            labelWidth() < 375.dp -> "Lien du média"
            else -> "Lien vidéo, audio ou playlist"
        }
    Row(
        Modifier.fillMaxWidth()
            .background(Sheet, Round)
            .padding(start = 13.dp, end = 5.dp, top = 5.dp, bottom = 5.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(Icons.Outlined.Link, null, Modifier.size(21.dp), tint = Green)
        Spacer(Modifier.width(9.dp))
        BasicTextField(
            value = model.link,
            onValueChange = model::updateLink,
            singleLine = true,
            textStyle = type(14, 600).copy(color = Ink),
            cursorBrush = SolidColor(Green),
            keyboardOptions =
                KeyboardOptions(keyboardType = KeyboardType.Uri, imeAction = ImeAction.Go),
            keyboardActions =
                KeyboardActions(
                    onGo = {
                        focus.clearFocus()
                        model.analyze()
                    }
                ),
            modifier = Modifier.weight(1f).padding(vertical = 13.dp),
            decorationBox = { inner ->
                Box {
                    if (blank)
                        Text(
                            placeholder,
                            style = type(14, 500),
                            color = Muted,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    inner()
                }
            },
        )
        if (blank) {
            Button(
                onClick = {
                    val clip = context.getSystemService(ClipboardManager::class.java)?.primaryClip
                    val value = clip?.takeIf { it.itemCount > 0 }?.getItemAt(0)?.text?.toString()
                    if (value.isNullOrBlank()) model.message("Aucun lien dans le presse-papiers.")
                    else model.shared(value)
                },
                shape = Round,
                contentPadding = PaddingValues(horizontal = 14.dp),
                colors = ButtonDefaults.buttonColors(containerColor = Gold, contentColor = Ink),
                modifier = Modifier.heightIn(min = 46.dp),
            ) {
                Icon(Icons.Outlined.ContentPaste, null, Modifier.size(18.dp))
                Spacer(Modifier.width(6.dp))
                Text("Coller", style = type(14, 800))
            }
        } else {
            ActionIcon(Icons.Outlined.Close, "Effacer le lien") { model.updateLink("") }
            IconButton(
                onClick = {
                    focus.clearFocus()
                    model.analyze()
                },
                modifier = Modifier.background(Gold, Round),
                enabled = !model.analyzing,
            ) {
                Icon(Icons.AutoMirrored.Outlined.ArrowForward, "Analyser", tint = Ink)
            }
        }
    }
}

@Composable
fun SearchField(
    value: String,
    label: String,
    onValueChange: (String) -> Unit,
    focusOnOpen: Boolean = true,
    onClose: () -> Unit,
) {
    val focus = LocalFocusManager.current
    val requester = remember { FocusRequester() }
    LaunchedEffect(Unit) { if (focusOnOpen && value.isEmpty()) requester.requestFocus() }
    OutlinedTextField(
        value,
        onValueChange,
        modifier = Modifier.focusRequester(requester).fillMaxWidth().padding(vertical = 6.dp),
        leadingIcon = { Icon(Icons.Outlined.Search, null) },
        trailingIcon = {
            ActionIcon(Icons.Outlined.Close, "Fermer la recherche", onClick = onClose)
        },
        placeholder = { Text(label, style = type(14)) },
        singleLine = true,
        shape = Round,
        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
        keyboardActions = KeyboardActions(onSearch = { focus.clearFocus() }),
    )
}

@Composable
private fun TransferRow(media: Media, progress: Progress?, model: KavaModel) {
    val phase = media.phase
    val percent = progress?.percent ?: media.progress
    Column(
        Modifier.fillMaxWidth()
            .clickable {
                when {
                    media.ready -> model.playFromLibrary(media)
                    media.progressive -> model.watchTransfer(media)
                    else -> model.menu = media
                }
            }
            .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Horizontal))
            .padding(start = 18.dp, end = 6.dp)
    ) {
        Row(
            Modifier.fillMaxWidth().padding(vertical = 14.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Box {
                Art(media, Modifier.size(66.dp))
                if (media.ready || media.progressive)
                    Box(
                        Modifier.align(Alignment.BottomEnd)
                            .padding(3.dp)
                            .background(Forest.copy(.83f), CircleShape)
                            .padding(3.dp)
                    ) {
                        Icon(Icons.Outlined.PlayArrow, "Lire", Modifier.size(16.dp), Cream)
                    }
            }
            Spacer(Modifier.width(12.dp))
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(
                    media.title,
                    style = type(15, 800),
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    listOfNotNull(
                            media.source,
                            media.format,
                            media.seconds.takeIf { it > 0 }?.let(::duration),
                        )
                        .joinToString(" · "),
                    style = type(12, 600),
                    color = Muted,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                if (media.ready || media.sourceHeight > 0 || media.sourceBitrate > 0)
                    Text(qualityDescription(media.choice(), media.candidate(), media), style = type(12), color = Muted)
                val detail =
                    when {
                        media.ready -> "Terminé  ·  ${fileSize(media.size)}"
                        (phase == Phase.RUNNING || phase == Phase.PAUSED) && percent >= 0 ->
                            if (phase == Phase.RUNNING && percent == 100) "Finalisation…"
                            else "${phase.label}  $percent %"
                        else -> phase.label
                    }
                Row(verticalAlignment = Alignment.CenterVertically) {
                    if (media.ready) {
                        Icon(Icons.Outlined.CheckCircle, null, Modifier.size(15.dp), Green)
                        Spacer(Modifier.width(5.dp))
                    }
                    Text(
                        detail,
                        style = type(12, 750),
                        color = if (phase == Phase.ERROR) Danger else Green,
                    )
                }
                if (
                    phase == Phase.RUNNING ||
                        phase == Phase.SAVING ||
                        phase == Phase.PAUSED && percent > 0
                ) {
                    if (percent >= 0 && phase != Phase.SAVING)
                        LinearProgressIndicator(
                            progress = { percent / 100f },
                            modifier = Modifier.fillMaxWidth().height(5.dp).clip(Pill),
                            color = Green,
                            trackColor = Rule,
                            drawStopIndicator = {},
                        )
                    else
                        LinearProgressIndicator(
                            modifier = Modifier.fillMaxWidth().height(5.dp),
                            color = Green,
                            trackColor = Rule,
                        )
                    if (phase == Phase.RUNNING && progress != null && progress.speed > 0) {
                        Text(
                            "${fileSize(progress.speed)}/s" +
                                if (progress.eta > 0) " · ${duration(progress.eta)}" else "",
                            style = type(12),
                            color = Muted,
                        )
                    }
                }
            }
            when (phase) {
                Phase.RUNNING,
                Phase.QUEUED ->
                    ActionIcon(Icons.Outlined.PauseCircleOutline, "Mettre en pause") {
                        model.action { model.transfers.pause(media.id) }
                    }
                Phase.PAUSED,
                Phase.ERROR ->
                    ActionIcon(
                        if (phase == Phase.ERROR) Icons.Outlined.Refresh
                        else Icons.Outlined.PlayCircle,
                        if (phase == Phase.ERROR) "Réessayer" else "Reprendre",
                    ) {
                        model.action { model.transfers.resume(listOf(media.id)) }
                    }
                else -> Unit
            }
            if (phase != Phase.SAVING)
                ActionIcon(Icons.Outlined.MoreVert, "Options de ${media.title}") {
                    model.menu = media
                }
        }
        if (media.error.isNotBlank())
            Text(
                media.error,
                Modifier.padding(end = 16.dp, bottom = 12.dp),
                color = if (phase == Phase.ERROR) Danger else Muted,
                style = type(13, 550),
                maxLines = 4,
                overflow = TextOverflow.Ellipsis,
            )
        HorizontalDivider(Modifier.padding(end = 12.dp), color = Rule)
    }
}
