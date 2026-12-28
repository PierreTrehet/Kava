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
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import androidx.core.content.edit
import androidx.lifecycle.compose.collectAsStateWithLifecycle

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
    val retry = model.retryItem
    var kind by rememberSaveable(model.link) { mutableStateOf(retry?.kind ?: preview.defaultKind(model.link, options.kind)) }
    var quality by rememberSaveable { mutableStateOf(retry?.quality ?: options.quality) }
    var ext by rememberSaveable { mutableStateOf(retry?.audioExt ?: options.audioExt) }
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
    var folder by rememberSaveable { mutableStateOf(retry?.folder ?: options.folder) }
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
    val members by model.members.collectAsStateWithLifecycle()
    val collection = remember(preview, suggested, automatic, kind, all, members, lists) {
        if (automatic && suggested != null && lists.any { it.id == suggested.id })
            preview.collectionReview(suggested, kind, all, members) else null
    }
    var compare by rememberSaveable { mutableStateOf(false) }
    val existing = remember(all, kind, preview.items) {
        reusableCopies(all.filter { it.kind == kind }).apply { matchReorderedParts(preview.items, kind) }
    }
    val duplicates = remember(preview.items, existing, kind) {
        preview.items.mapNotNull { item ->
            item.identity(kind)?.let(existing::get)?.let { item.index to it }
        }.toMap()
    }
    val duplicate = if (retry == null) duplicates.selectedCopy(picked) else null
    var newEdition by rememberSaveable(model.link, kind, duplicate?.id) { mutableStateOf(false) }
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
    val downloadPlan = remember(preview, choice) { preview.downloadPlan(choice) }
    val chosen = remember(picked, preview, choice, downloadPlan) {
        preview.items.filter { it.index in picked }.map { it.withPlan(downloadPlan, choice) }
    }
    val canLink = remember(chosen, kind) { chosen.all { it.identity(kind) != null } }
    val estimate = remember(chosen, duplicates, newEdition, plan, choice) {
        val pending = chosen.filter { newEdition || duplicates[it.index]?.availableLocally != true }
        estimateTransfer(if (plan == null) pending else pending.map { item ->
            val streamed = item.withPlan(plan, choice)
            streamed.copy(estimatedBytes = maxOf(streamed.estimatedBytes, item.estimatedBytes))
        })
    }
    val free by produceState(-1L) {
        value = withContext(Dispatchers.IO) { model.app.filesDir.freeForWork.takeIf { it > 0 } ?: -1L }
    }
    val fits = !estimate.insufficient(free)
    val confirmed = count > 0 && !model.saving && (!newList || name.isNotBlank())
    val durablePlayers = remember(chosen) { chosen.none { it.sourcePart.isHtml5Key && Links.stable(it.url) == null } }
    val canSave = confirmed && fits && durablePlayers && (duplicate == null || newEdition)
    val watch = if (kind == Kind.VIDEO) "Regarder" else "Écouter"
    val storyVideo = story && kind == Kind.VIDEO
    fun start(play: Boolean, keep: Boolean, linkOnly: Boolean = false) {
        if (keep && !linkOnly) notify()
        val list =
            if (automatic) suggested
            else if (newList && name.isNotBlank()) Playlist(name = name.playlistName())
            else lists.find { it.id == selectedList }
        if (linkOnly) {
            model.saveOnline(chosen, choice, folder, list, newList, automatic)
            return
        }
        model.enqueue(
            if (play && plan != null) chosen.map { it.withPlan(plan, choice) } else chosen,
            choice,
            folder,
            list,
            newList,
            if (play) plan else null,
            keep,
            automatic = automatic,
            newEdition = newEdition,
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
                Modifier.weight(1f).semantics { liveRegion = LiveRegionMode.Polite },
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
                if (retry == null && !story)
                    ProfileChoices(model, preview, lists,
                        TransferProfile("", kind, quality, ext, folder, selectedList.orEmpty(), true)) { profile ->
                        kind = profile.kind
                        quality = profile.quality
                        ext = profile.ext
                        folder = profile.folder
                        automatic = false
                        newList = false
                        selectedList = profile.playlistId.takeIf { it.isNotBlank() }
                        val pinned = profile.pinned(preview)
                        expert = pinned != null
                        if (pinned != null) {
                            if (pinned.videoTrack.isNotBlank()) videoId = pinned.videoTrack
                            if (pinned.audioTrack.isNotBlank()) audioId = pinned.audioTrack
                        }
                    }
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
                    preview.allowsVideo && retry?.kind != Kind.AUDIO,
                    preview.allowsAudio && available.isNotEmpty() && retry?.kind != Kind.VIDEO,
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
                if (single && first != null) {
                    val protocol = plan?.primary?.stream?.type?.label
                    val transferable = first.withPlan(downloadPlan, choice)
                    val playback = first.withPlan(plan, choice)
                    val different = plan != null && plan.tracks.map { it.id } != downloadPlan?.tracks?.map { it.id }
                    val qualityText = qualityDescription(choice, transferable)
                    Text(if (different) "Téléchargement · $qualityText" else listOfNotNull(protocol, qualityText).joinToString(" · "),
                        Modifier.padding(top = 10.dp), style = type(13, 650), color = Green)
                    if (different) Text("Lecture · " + qualityDescription(choice, playback),
                        style = type(13), color = Muted)
                    if (!expert && kind == Kind.VIDEO && quality.height > 0 && transferable.sourceHeight > quality.height)
                        Text("La plus petite vidéo disponible dépasse ta cible.", style = type(13, 650), color = Danger)
                    if (plan?.adaptive == true)
                        Text("La conservation hors ligne utilise un transfert distinct.", style = type(13), color = Muted)
                }
                if (duplicate != null) {
                    SectionTitle("Déjà sur ce téléphone")
                    SheetAction(Icons.Outlined.PlayCircle, "Lire ma copie", duplicate.detail) {
                        model.dismissPreview()
                        model.playFromLibrary(duplicate)
                    }
                    SheetAction(Icons.AutoMirrored.Outlined.PlaylistAdd, "Classer la copie", duplicate.title) {
                        model.dismissPreview()
                        model.showPlaylistChoices = true
                        model.menu = duplicate
                    }
                    Row(Modifier.fillMaxWidth().clickable { newEdition = !newEdition },
                        verticalAlignment = Alignment.CenterVertically) {
                        Checkbox(newEdition, { newEdition = it })
                        Text("Autre version · créer un nouveau fichier", style = type(14, 700))
                    }
                } else if (picked.singleOrNull()?.let(duplicates::containsKey) == true && retry == null) {
                    Text("Le téléchargement complétera la fiche en ligne.", style = type(13, 650), color = Green)
                }
                if (retry != null)
                    Text("Seul ce titre sera relancé. Les playlists actuelles restent associées.", style = type(13), color = Green)
                Text(estimate.summary(free), Modifier.padding(top = 8.dp), style = type(13), color = if (fits) Muted else Danger)
                if (!fits) Text("Espace insuffisant. Réduis la qualité ou la sélection.", style = type(13, 650), color = Danger)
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
                        lists.filter { it.rule.isBlank() }.forEach { list ->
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
                if (retry == null && duplicate == null && confirmed) {
                    if (canLink) SheetAction(Icons.Outlined.BookmarkAdd, "Ajouter à la bibliothèque",
                        "Conserver le lien et le classement, sans télécharger") {
                        start(play = false, keep = false, linkOnly = true)
                    } else Text(TEMPORARY_LINK, style = type(13), color = Muted)
                }
                if (preview.skipped > 0)
                    Text(
                        "Éléments ignorés ou indisponibles · ${preview.skipped}",
                        style = type(13),
                        color = Muted,
                    )
                if (!single) {
                    HorizontalDivider(color = Rule)
                    if (collection != null) {
                        Text("Dans la playlist · " + collection.present.size +
                            "    Nouveautés · " + collection.additions.size, style = type(14, 700), color = Green)
                        if (!collection.complete)
                            Text("Charge la suite pour comparer toute la collection.", style = type(13), color = Muted)
                        if (collection.absent.isNotEmpty()) {
                            TextAction((if (compare) "Masquer" else "Voir") + " les anciens titres · " +
                                collection.absent.size) { compare = !compare }
                            if (compare) Text(
                                "Ces titres restent dans Kava. La source ne les propose plus dans les résultats accessibles.\n" +
                                    collection.absent.take(20).joinToString("\n") { "• " + it.title } +
                                    if (collection.absent.size > 20) "\n… et " + (collection.absent.size - 20) + " autres" else "",
                                style = type(13), color = Muted)
                        }
                        if (collection.additions.isNotEmpty())
                            TextAction("Sélectionner les nouveautés") {
                                selected = collection.additions.toIntArray()
                            }
                    } else if (duplicates.isNotEmpty()) {
                        Text(countLabel(duplicates.size, "titre déjà connu", "titres déjà connus") +
                            " · les copies existantes seront réutilisées.", style = type(13), color = Green)
                        TextAction("Sélectionner les nouveautés") {
                            selected = (available - duplicates.keys).toIntArray()
                        }
                    }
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
                            candidate.audioIssue?.label ?: when {
                                collection?.present?.contains(candidate.index) == true -> "Déjà dans la playlist"
                                duplicates[candidate.index]?.availableLocally == true -> "Sur ce téléphone"
                                duplicates[candidate.index] != null -> "Déjà en ligne"
                                else -> candidate.creator.ifBlank { Links.source(candidate.url) }
                            },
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
        } else if (duplicate != null && !newEdition) {
            MainButton("Lire ma copie", Icons.Outlined.PlayCircle, modifier = Modifier.fillMaxWidth()) {
                model.dismissPreview()
                model.playFromLibrary(duplicate)
            }
        } else if (retry != null) {
            MainButton("Réessayer avec ces réglages", Icons.Outlined.Refresh, enabled = canSave,
                modifier = Modifier.fillMaxWidth()) { start(false, true) }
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
