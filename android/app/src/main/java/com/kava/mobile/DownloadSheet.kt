package com.kava.mobile

import android.Manifest
import android.content.pm.PackageManager
import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.PlaylistAdd
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.core.content.edit

@Composable
fun BatchDialog(model: KavaModel, initial: String) {
    var input by rememberSaveable(initial) { mutableStateOf(initial) }
    val rows =
        remember(input) {
            input.lineSequence().map(String::trim).filter(String::isNotBlank).toList()
        }
    val links = remember(rows) { rows.mapNotNull(Links::normalize).distinctBy(Links::key) }
    val skipped = rows.size - links.size
    val tooMany = links.size > Links.MAX_BATCH
    KavaSheet({ model.batch = null }) {
        Column(Modifier.verticalScroll(rememberScrollState())) {
            SectionTitle("Plusieurs liens") {
                ActionIcon(Icons.Outlined.Close, "Fermer") { model.batch = null }
            }
            Text(
                "Un lien par ligne, jusqu’à ${Links.MAX_BATCH} titres. Pour sélectionner une playlist, ouvre son lien seul.",
                style = type(14),
                color = Muted,
            )
            Spacer(Modifier.height(14.dp))
            OutlinedTextField(
                input,
                { input = it.take(512 * 1024) },
                modifier = Modifier.fillMaxWidth(),
                minLines = 4,
                maxLines = 8,
                placeholder = { Text("https://…") },
                shape = Round,
                textStyle = type(14),
            )
            Text(
                "${links.size} sur ${Links.MAX_BATCH}" +
                    if (skipped > 0) " · $skipped doublon(s) ou lien(s) invalide(s)" else "",
                style = type(13, 650),
                color = if (tooMany || skipped > 0) Danger else Muted,
                modifier = Modifier.padding(vertical = 10.dp),
            )
            MainButton(
                "Choisir le format",
                enabled = links.isNotEmpty() && !tooMany,
                modifier = Modifier.fillMaxWidth(),
            ) {
                model.confirmBatch(input)
            }
        }
    }
}

@Composable
fun KindSelector(
    kind: Kind,
    video: Boolean = true,
    audio: Boolean = true,
    videoLabel: String = Kind.VIDEO.label,
    onSelect: (Kind) -> Unit,
) {
    Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        for (candidate in Kind.entries) {
            if ((candidate == Kind.VIDEO && !video) || (candidate == Kind.AUDIO && !audio)) continue
            val active = candidate == kind
            val icon =
                if (candidate == Kind.VIDEO) Icons.Outlined.Movie else Icons.Outlined.Headphones
            val c = if (active) Sheet else Green
            Row(
                Modifier.weight(1f)
                    .clip(Round)
                    .background(if (active) Green else Soft)
                    .clickable { onSelect(candidate) }
                    .heightIn(min = 52.dp)
                    .padding(8.dp),
                horizontalArrangement = Arrangement.Center,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Icon(icon, null, Modifier.size(22.dp), if (active) Gold else Green)
                Spacer(Modifier.width(8.dp))
                Text(
                    if (candidate == Kind.VIDEO) videoLabel else candidate.label,
                    style = type(15, 800),
                    color = c,
                    textAlign = TextAlign.Center,
                )
            }
        }
    }
}

@Composable
fun QualitySelector(kind: Kind, quality: Quality, onSelect: (Quality) -> Unit) {
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Quality.entries.forEach { value ->
            val active = quality == value
            val detail =
                if (kind == Kind.AUDIO) "${value.bitrate} kb/s"
                else if (value.height > 0) "${value.height}p" else "Max."
            Column(
                Modifier.weight(1f)
                    .clip(Round)
                    .background(if (active) Green else Soft)
                    .clickable { onSelect(value) }
                    .padding(vertical = 10.dp, horizontal = 4.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Text(value.label, style = type(13, 800), color = if (active) Cream else Ink)
                Text(detail, style = type(12, 650), color = if (active) Cream else Muted)
            }
        }
    }
}

@Composable
fun AudioSelector(ext: String, onSelect: (String) -> Unit) {
    Chips {
        for (format in listOf("mp3", "m4a")) PillChoice(format.uppercase(), ext == format) {
            onSelect(format)
        }
    }
}

@Composable
private fun TrackPicker(
    title: String,
    tracks: List<Track>,
    value: String,
    onValue: (Track) -> Unit,
) {
    var opened by remember { mutableStateOf(false) }
    Box {
        SheetAction(
            Icons.Outlined.Tune,
            title,
            tracks.firstOrNull { it.id == value }?.label.orEmpty(),
        ) {
            opened = true
        }
        DropdownMenu(
            expanded = opened,
            onDismissRequest = { opened = false },
            modifier = Modifier.heightIn(max = 330.dp),
        ) {
            tracks.forEach { track ->
                DropdownMenuItem(
                    text = {
                        Text(track.label, style = type(13, if (track.id == value) 800 else 550))
                    },
                    onClick = {
                        onValue(track)
                        opened = false
                    },
                )
            }
        }
    }
}

@Composable
fun rememberNotificationRequest(): () -> Unit {
    val app = LocalContext.current
    val launcher = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) {}
    return {
        val settings = app.getSharedPreferences("notifications", 0)
        if (
            Build.VERSION.SDK_INT >= 33 &&
                !settings.getBoolean("asked", false) &&
                app.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) !=
                    PackageManager.PERMISSION_GRANTED
        ) {
            settings.edit { putBoolean("asked", true) }
            launcher.launch(Manifest.permission.POST_NOTIFICATIONS)
        }
    }
}

@Composable
fun PreviewSheet(
    model: KavaModel,
    preview: Preview,
    lists: List<Playlist>,
    options: Options,
    all: List<Media>,
) {
    val single = !preview.playlist && preview.items.size == 1
    val first = preview.items.firstOrNull()
    val story = Links.instagramStory(model.link) || Links.instagramCollection(model.link)
    var kind by rememberSaveable(model.link) { mutableStateOf(preview.defaultKind(model.link, options.kind)) }
    var quality by rememberSaveable { mutableStateOf(options.quality) }
    var ext by rememberSaveable { mutableStateOf(options.audioExt) }
    var expert by rememberSaveable { mutableStateOf(false) }
    val audio = remember(preview) { preview.tracks.filter { it.audio && !it.video } }
    val video = remember(preview, story) {
        preview.tracks.filter { it.video && (!story || it.audio || audio.isNotEmpty()) }
    }
    val audioChoices = audio.ifEmpty { preview.tracks.filter(Track::audio) }
    var videoId by rememberSaveable { mutableStateOf(video.firstOrNull()?.id.orEmpty()) }
    var audioId by rememberSaveable { mutableStateOf(audioChoices.firstOrNull()?.id.orEmpty()) }
    val selectedVideo = video.find { it.id == videoId }
    val pair = selectedVideo?.audio == false && audio.isNotEmpty()
    var folder by rememberSaveable { mutableStateOf(options.folder) }
    var classify by rememberSaveable { mutableStateOf(false) }
    val suggested = remember(preview.sourceKey, lists) { preview.defaultPlaylist(lists) }
    var automatic by rememberSaveable(preview.sourceKey) { mutableStateOf(suggested != null) }
    var selectedList by rememberSaveable { mutableStateOf<String?>(null) }
    var newList by rememberSaveable { mutableStateOf(false) }
    var name by rememberSaveable {
        mutableStateOf(if (preview.playlist) preview.title.playlistName() else "")
    }
    val available = remember(preview) { preview.selectable.map { it.index }.toSet() }
    val excluded = preview.items.size - available.size
    var selected by rememberSaveable {
        mutableStateOf(
            if (preview.playlist && !model.allStories && !Links.instagramCollection(model.link))
                intArrayOf()
            else available.toIntArray()
        )
    }
    val picked = remember(selected, available) { selected.toSet().intersect(available) }
    val count = picked.size
    val duplicate =
        single &&
            all.any { it.ready && it.kind == kind && Links.key(it.url) == Links.key(first!!.url) }
    val notify = rememberNotificationRequest()
    val choice =
        DownloadChoice(
            kind,
            quality,
            ext,
            if (expert && kind == Kind.VIDEO) videoId else "",
            if (expert && (kind == Kind.AUDIO || pair)) audioId else "",
        )
    val plan = remember(preview, choice) { preview.streamPlan(choice) }
    val canSave = count > 0 && !model.saving && (!newList || name.isNotBlank())
    val watch = if (kind == Kind.VIDEO) "Regarder" else "Écouter"
    val storyVideo = story && kind == Kind.VIDEO
    fun start(play: Boolean, keep: Boolean) {
        if (keep) notify()
        val list =
            if (automatic) suggested
            else if (newList && name.isNotBlank()) Playlist(name = name.playlistName())
            else lists.find { it.id == selectedList }
        model.enqueue(
            preview.items.filter { it.index in picked },
            choice,
            folder,
            list,
            newList,
            if (play) plan else null,
            keep,
            automatic = automatic,
        )
    }
    val focus = androidx.compose.ui.platform.LocalFocusManager.current
    KavaSheet({ if (!model.saving) model.dismissPreview() }) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier.fillMaxWidth().padding(bottom = 12.dp),
        ) {
            if (first != null && (single || first.thumbnail.isNotEmpty())) {
                Art(null, Modifier.size(62.dp), first.thumbnail, kind)
                Spacer(Modifier.width(12.dp))
            }
            ItemText(
                preview.title,
                if (single && first != null)
                    listOfNotNull(
                            first.creator.ifBlank { Links.source(first.url) },
                            first.seconds.takeIf { it > 0 }?.let(::duration),
                        )
                        .joinToString(" · ")
                else "$count sur ${preview.items.size} sélectionnés",
                Modifier.weight(1f),
            )
            ActionIcon(
                Icons.Outlined.Close,
                "Fermer",
                enabled = !model.saving,
                onClick = model::dismissPreview,
            )
        }
        HorizontalDivider(color = Rule)
        LazyColumn(
            Modifier.weight(1f, fill = false),
            contentPadding = PaddingValues(bottom = 10.dp),
        ) {
            item {
                if (Links.instagramStory(model.link) && !model.saving) StoryScope(model)
                SectionTitle("Format") {
                    if (single && preview.tracks.isNotEmpty())
                        TextAction(
                            if (expert) "Mode standard" else "Mode expert",
                            Icons.Outlined.Tune,
                        ) {
                            expert = !expert
                        }
                }
                KindSelector(
                    kind,
                    preview.allowsVideo,
                    preview.allowsAudio && available.isNotEmpty(),
                    if (story && available.isNotEmpty()) "MP4 avec son" else Kind.VIDEO.label,
                ) { kind = it }
                if (excluded > 0)
                    Text(
                        "Stories exclues faute de piste audio disponible · $excluded",
                        Modifier.padding(top = 10.dp),
                        style = type(13, 650),
                        color = Danger,
                    )
                if (kind == Kind.AUDIO) AudioSelector(ext) { ext = it }
                if (expert) {
                    if (kind == Kind.VIDEO) {
                        TrackPicker("Piste vidéo", video, videoId) { v ->
                            videoId = v.id
                            val preferred = if (v.ext == "mp4") "m4a" else v.ext
                            audioId =
                                (audio.find { it.ext == preferred } ?: audio.firstOrNull())
                                    ?.id
                                    .orEmpty()
                        }
                        if (pair) TrackPicker("Piste audio", audio, audioId) { audioId = it.id }
                        if (selectedVideo?.audio == false && !pair)
                            Text("Vidéo sans son", color = Danger)
                    } else TrackPicker("Source audio", audioChoices, audioId) { audioId = it.id }
                }
                if (!expert || kind == Kind.AUDIO) {
                    SectionTitle(if (kind == Kind.AUDIO) "Débit audio" else "Qualité")
                    QualitySelector(kind, quality) { quality = it }
                }
                if (duplicate)
                    Text(
                        "Ce titre est déjà dans ta bibliothèque. Un téléchargement créera une nouvelle copie.",
                        Modifier.padding(top = 10.dp),
                        style = type(13, 650),
                        color = Danger,
                    )
                if (!preview.allowsAudio && !expert)
                    Text(
                        "La source ne propose pas de piste audio.",
                        Modifier.padding(top = 10.dp),
                        style = type(13, 650),
                        color = Danger,
                    )
                if (single && (plan == null || kind == Kind.AUDIO && plan.primary.video))
                    Text(
                        if (plan == null) "Lecture après téléchargement pour ce format."
                        else
                            "Le son est intégré à la vidéo. La lecture utilisera aussi les données vidéo.",
                        Modifier.padding(top = 10.dp),
                        style = type(13, 600),
                        color = Muted,
                    )
                Spacer(Modifier.height(8.dp))
                SheetAction(
                    Icons.Outlined.FolderOpen,
                    "Dossier et playlist",
                    mediaPath(kind, folder) +
                        when {
                            automatic && suggested != null ->
                                "\n" +
                                    (if (lists.any { it.id == suggested.id })
                                        "Ajouter à « ${suggested.name} »"
                                    else "Créer « ${suggested.name} »")
                            newList -> " · " + name
                            else ->
                                lists
                                    .find { it.id == selectedList }
                                    ?.let { " · ${it.name}" }
                                    .orEmpty()
                        },
                ) {
                    classify = !classify
                    focus.clearFocus()
                }
                if (classify) {
                    OutlinedTextField(
                        folder,
                        { folder = it.take(80) },
                        Modifier.fillMaxWidth(),
                        label = { Text("Sous-dossier facultatif") },
                        shape = Round,
                        singleLine = true,
                    )
                    Chips {
                        if (suggested != null)
                            PillChoice(
                                "Automatique",
                                automatic,
                                Icons.AutoMirrored.Outlined.PlaylistAdd,
                            ) {
                                automatic = true
                                newList = false
                                selectedList = null
                            }
                        PillChoice(
                            "Aucune playlist",
                            !automatic && !newList && selectedList == null,
                        ) {
                            automatic = false
                            selectedList = null
                            newList = false
                        }
                        PillChoice("Créer", newList, Icons.AutoMirrored.Outlined.PlaylistAdd) {
                            automatic = false
                            newList = true
                            selectedList = null
                        }
                        lists.forEach { list ->
                            PillChoice(list.name, !newList && list.id == selectedList) {
                                automatic = false
                                newList = false
                                selectedList = list.id
                            }
                        }
                    }
                    if (newList)
                        OutlinedTextField(
                            name,
                            { name = it.take(80) },
                            Modifier.fillMaxWidth(),
                            label = { Text("Nom de la playlist") },
                            shape = Round,
                            singleLine = true,
                        )
                }
                if (preview.skipped > 0)
                    Text(
                        "Éléments ignorés ou indisponibles · ${preview.skipped}",
                        style = type(13),
                        color = Muted,
                    )
                if (!single) {
                    HorizontalDivider(color = Rule)
                    SectionTitle("Titres") {
                        val checked = picked.size == available.size
                        if (available.isNotEmpty()) {
                            TextAction(if (checked) "Tout décocher" else "Tout cocher") {
                                selected = if (checked) intArrayOf() else available.toIntArray()
                            }
                        }
                    }
                }
            }
            if (!single) {
                items(preview.items, key = { it.index }) { candidate ->
                    val checked = candidate.index in picked
                    val toggle = {
                        selected =
                            (if (checked) picked - candidate.index else picked + candidate.index)
                                .toIntArray()
                    }
                    Row(
                        Modifier.fillMaxWidth()
                            .clip(Round)
                            .clickable(enabled = candidate.audioIssue == null) { toggle() }
                            .padding(vertical = 6.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Checkbox(checked, { toggle() }, enabled = candidate.audioIssue == null)
                        if (candidate.thumbnail.isNotBlank()) {
                            Art(null, Modifier.size(48.dp), candidate.thumbnail, kind)
                            Spacer(Modifier.width(10.dp))
                        }
                        ItemText(
                            candidate.title,
                            candidate.audioIssue?.label ?: candidate.creator.ifBlank { Links.source(candidate.url) },
                            Modifier.weight(1f),
                        )
                    }
                }
                if (preview.hasMore)
                    item {
                        if (model.analyzing) LinearProgressIndicator(Modifier.fillMaxWidth())
                        else
                            TextAction("Charger la suite", Icons.Outlined.ExpandMore) {
                                model.analyze(more = true)
                            }
                    }
            }
        }
        if (model.analysisError.isNotBlank())
            Text(
                model.analysisError,
                style = type(13),
                color = Danger,
                modifier = Modifier.padding(vertical = 6.dp),
                maxLines = 3,
                overflow = TextOverflow.Ellipsis,
            )
        if (model.saving) {
            Row(Modifier.padding(12.dp), verticalAlignment = Alignment.CenterVertically) {
                CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp)
                Text("Préparation…", Modifier.padding(start = 12.dp), style = type(14, 700))
            }
        } else if (plan != null) {
            HorizontalDivider(color = Rule)
            Row(
                Modifier.fillMaxWidth().padding(top = 8.dp).height(IntrinsicSize.Min),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                listOf(true, false).forEach { playOnly ->
                    FilledTonalButton(
                        onClick = { start(playOnly || storyVideo, !playOnly) },
                        enabled = playOnly || canSave,
                        modifier = Modifier.weight(1f).heightIn(min = 48.dp).fillMaxHeight(),
                        colors =
                            ButtonDefaults.filledTonalButtonColors(
                                containerColor = Soft,
                                contentColor = Green,
                            ),
                        contentPadding = PaddingValues(horizontal = 4.dp, vertical = 8.dp),
                    ) {
                        if (labelWidth() >= 300.dp) {
                            Icon(
                                when {
                                    playOnly -> Icons.Outlined.PlayArrow
                                    storyVideo -> Icons.Outlined.PlayCircle
                                    else -> Icons.Outlined.FileDownload
                                },
                                null,
                                Modifier.size(20.dp),
                            )
                            Spacer(Modifier.width(5.dp))
                        }
                        Text(
                            when {
                                playOnly -> watch
                                storyVideo -> "$watch et télécharger"
                                else -> "Télécharger"
                            },
                            style = type(14, 800),
                            textAlign = TextAlign.Center,
                        )
                    }
                }
            }
            MainButton(
                if (storyVideo) "Télécharger en MP4" else "$watch et télécharger",
                if (storyVideo) Icons.Outlined.FileDownload else Icons.Outlined.PlayCircle,
                enabled = canSave,
                modifier = Modifier.fillMaxWidth().padding(top = 4.dp),
            ) {
                start(!storyVideo, true)
            }
        } else
            MainButton(
                when {
                    !single -> "Télécharger ($count)"
                    storyVideo -> "Télécharger en MP4"
                    else -> "Télécharger"
                },
                Icons.Outlined.FileDownload,
                enabled = canSave,
                modifier = Modifier.fillMaxWidth().padding(top = 10.dp),
            ) {
                start(false, true)
            }
    }
}
