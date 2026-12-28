@file:androidx.annotation.OptIn(androidx.media3.common.util.UnstableApi::class)

package com.kava.mobile

import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.Notes
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.core.net.toUri
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.media3.common.C
import androidx.media3.common.Player
import androidx.media3.common.TrackSelectionOverride
import androidx.media3.common.Tracks
import java.util.Locale
import kotlin.math.roundToInt
import kotlinx.coroutines.*

internal class ExternalSubtitles(val config: PersonalCaptions, val entries: List<Caption>)

@Composable
internal fun externalText(model: KavaModel, id: String): ExternalSubtitles? {
    val config by
        remember(model, id) { model.app.database.playback().captions(id) }
            .collectAsStateWithLifecycle(initialValue = null)
    val selected = config?.takeIf { it.mediaId == id && it.active } ?: return null
    val data by
        produceState<List<Caption>?>(null, selected.uri) {
            value = null
            try {
                val content = readLocalText(model.app, selected.uri.toUri(), MAX_ARCHIVE_BYTES)
                value = withContext(Dispatchers.Default) { parseCaptions(content) }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                model.message(
                    "Sous-titres externes inaccessibles. Les pistes intégrées restent disponibles."
                )
            }
        }
    return data?.let { ExternalSubtitles(selected, it) }
}

@Composable
internal fun BoxScope.CaptionLayer(
    subtitles: ExternalSubtitles?,
    elapsed: Long,
    controlsVisible: Boolean = false,
) {
    val current = subtitles ?: return
    val setting = current.config
    val text = current.entries.textAt(elapsed, setting.offset)
    if (text.isBlank()) return
    Text(
        text,
        Modifier.align(Alignment.BottomCenter)
            .padding(start = 12.dp, end = 12.dp, bottom = if (controlsVisible) 82.dp else 12.dp)
            .background(Color.Black.copy(alpha = if (setting.contrast) .89f else .44f), Round)
            .padding(horizontal = 10.dp, vertical = 5.dp),
        color = Color.White,
        textAlign = TextAlign.Center,
        style = type(setting.size.coerceIn(12, 34), 700),
        maxLines = 5,
    )
}

private class TrackOption(
    val group: Tracks.Group,
    val index: Int,
    val type: Int,
    val language: String?,
    val name: String,
) {
    val selected
        get() = group.isTrackSelected(index)

    val supported
        get() = group.isTrackSupported(index)
}

private fun options(tracks: Tracks, type: Int): List<TrackOption> = buildList {
    for (group in tracks.groups.filter { it.type == type }) for (i in 0 until group.length) {
        val format = group.getTrackFormat(i)
        val lang = format.language?.takeUnless { it.isBlank() || it == "und" }
        val description = lang?.let { Locale.forLanguageTag(it).getDisplayName(Locale.FRENCH) }
        val name =
            listOfNotNull(description, format.label, format.sampleMimeType?.substringAfter('/'))
                .filter { it.isNotBlank() }
                .distinct()
                .joinToString(" · ")
        add(TrackOption(group, i, type, lang, name.ifBlank { "Piste " + (size + 1) }))
    }
}

private fun select(player: Player, type: Int, option: TrackOption?, off: Boolean = false) {
    val next =
        player.trackSelectionParameters
            .buildUpon()
            .clearOverridesOfType(type)
            .setTrackTypeDisabled(type, off)
    if (type == C.TRACK_TYPE_AUDIO) next.setPreferredAudioLanguage(option?.language)
    else next.setPreferredTextLanguage(option?.language)
    if (option != null)
        next.setOverrideForType(TrackSelectionOverride(option.group.mediaTrackGroup, option.index))
    player.trackSelectionParameters = next.build()
}

@Composable
internal fun TrackSheet(
    model: KavaModel,
    player: Player,
    media: Media,
    back: () -> Unit,
    close: () -> Unit,
) {
    val app = model.app
    val controls = app.listening
    val dao = app.database.playback()
    val config by
        remember(media.id) { dao.captions(media.id) }
            .collectAsStateWithLifecycle(initialValue = null)
    val count by
        remember(media.id) { dao.lineCount(media.id) }.collectAsStateWithLifecycle(initialValue = 0)
    val enabled by controls.searchText.collectAsStateWithLifecycle()
    var transcript by remember(media.id) { mutableStateOf<PersonalCaptions?>(null) }
    transcript?.let { selected ->
        TranscriptSheet(model, player, selected, { transcript = null }, close)
        return
    }
    val tracks = remember(model.playerVersion) { player.currentTracks }
    val audio = remember(tracks) { options(tracks, C.TRACK_TYPE_AUDIO) }
    val texts = remember(tracks) { options(tracks, C.TRACK_TYPE_TEXT) }
    val adjacent by
        produceState<List<AdjacentText>>(emptyList(), media.uri) {
            try {
                value = app.sidecars(media)
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                value = emptyList()
            }
        }
    val series = media.series
    var preference by remember(series) { mutableStateOf(controls.languages(series)) }
    var rememberLanguage by remember { mutableStateOf(true) }
    var status by remember { mutableStateOf("") }
    var running by remember { mutableStateOf<Job?>(null) }
    val scope = rememberCoroutineScope()
    fun task(action: suspend () -> String) {
        if (running != null) return
        status = ""
        running =
            scope.launch {
                try {
                    status = action()
                } catch (e: CancellationException) {
                    throw e
                } catch (e: KavaError) {
                    status = e.message.orEmpty()
                } catch (_: Exception) {
                    status = "Piste illisible. Essaie un autre fichier texte SRT ou VTT en UTF-8."
                } finally {
                    running = null
                }
            }
    }
    fun use(uri: Uri, manual: Boolean) = task {
        val (_, captions) = app.loadCaptions(media, uri, manual)
        countLabel(captions.size, "sous-titre chargé", "sous-titres chargés")
    }
    val open =
        rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
            if (uri != null) use(uri, true)
        }
    fun choose(type: Int, option: TrackOption?, off: Boolean = false) {
        if (option != null && !option.supported) {
            status = "Cette piste n’est pas décodable sur ce téléphone."
            return
        }
        select(player, type, option, off)
        val sound = type == C.TRACK_TYPE_AUDIO
        if (!sound)
            config?.takeIf { it.active }?.let { model.action { dao.bind(it.copy(active = false)) } }
        if (rememberLanguage && (option == null || option.language != null)) {
            controls.saveLanguage(series, sound, option?.language, off)
            preference = controls.languages(series)
        }
        status =
            if (option != null && option.language == null)
                "Langue inconnue. Ce choix ne s’applique qu’à ce titre."
            else ""
    }
    StudioSheet("Pistes et sous-titres", back) {
        LazyColumn(Modifier.weight(1f, false)) {
            item {
                StudioHelp(
                    "Ces réglages modifient la lecture. Le fichier et les pistes téléchargées restent intacts."
                )
                OptionSwitch(
                    "Retenir la langue",
                    rememberLanguage,
                    "Pour les titres du même album, dossier ou créateur.",
                ) {
                    rememberLanguage = it
                }
                if (status.isNotEmpty()) StudioHelp(status)
                if (running != null) {
                    LinearProgressIndicator(Modifier.fillMaxWidth())
                    TextAction("Arrêter", Icons.Outlined.Stop) { running?.cancel() }
                }
            }
            fun choices(type: Int, options: List<TrackOption>, title: String, preferred: String?) {
                item {
                    SectionTitle(title)
                    if (
                        preferred != null &&
                            options.none { languageMatches(preferred, it.language) && it.supported }
                    ) {
                        StudioHelp(
                            "La langue mémorisée ($preferred) est absente. Choisis une autre piste ou laisse Kava s’adapter."
                        )
                    }
                    val active = player.trackSelectionParameters
                    val external = type == C.TRACK_TYPE_TEXT && config?.active == true
                    val disabled = type in active.disabledTrackTypes
                    val automatic =
                        !external && !disabled && active.overrides.keys.none { it.type == type }
                    Chips {
                        PillChoice("Automatique", automatic) { choose(type, null) }
                        if (type == C.TRACK_TYPE_TEXT)
                            PillChoice("Masquer", disabled && !external) {
                                choose(type, null, true)
                            }
                    }
                }
                items(options) { option ->
                    val selected =
                        option.selected && (type == C.TRACK_TYPE_AUDIO || config?.active != true)
                    SheetAction(
                        if (selected) Icons.Outlined.CheckCircle
                        else Icons.Outlined.RadioButtonUnchecked,
                        option.name,
                        when {
                            !option.supported -> "Format indisponible"
                            selected -> "Piste active"
                            else -> ""
                        },
                    ) {
                        choose(type, option)
                    }
                }
            }
            if (audio.isNotEmpty()) choices(C.TRACK_TYPE_AUDIO, audio, "Audio", preference.audio)
            if (media.kind == Kind.VIDEO || texts.isNotEmpty())
                choices(C.TRACK_TYPE_TEXT, texts, "Sous-titres intégrés", preference.text)
            if (media.inLibrary && media.uri?.startsWith("$NEARBY_SCHEME:") != true) {
                item {
                    SectionTitle("Fichier externe")
                    SheetAction(
                        Icons.Outlined.FileOpen,
                        "Choisir un SRT ou VTT",
                        "Le texte est lu sur cet appareil.",
                    ) {
                        open.launch(arrayOf("*/*"))
                    }
                }
                items(adjacent, key = { it.uri.toString() }) { sidecar ->
                    SheetAction(Icons.Outlined.Subtitles, sidecar.name, "Dans le même dossier") {
                        use(sidecar.uri, false)
                    }
                }
                config?.let { settings ->
                    item {
                        OptionSwitch("Afficher le fichier", settings.active, settings.name) {
                            model.action { dao.bind(settings.copy(active = it)) }
                        }
                        SheetAction(
                            Icons.AutoMirrored.Outlined.Notes,
                            "Lire et parcourir le texte",
                            "Retrouver un instant sans créer d’index",
                        ) {
                            transcript = settings
                        }
                        SubtitleAppearance(settings) { changed ->
                            model.action { dao.bind(changed) }
                        }
                        TextAction("Dissocier ce fichier", Icons.Outlined.LinkOff) {
                            model.action { dao.unbind(media.id) }
                        }
                    }
                }
                item {
                    SectionTitle("Recherche dans le texte")
                    OptionSwitch(
                        "Activer la recherche",
                        enabled,
                        "Seule la piste choisie ci-dessous est indexée. Les données restent sur ce téléphone.",
                        controls::setSearch,
                    )
                    if (count > 0) {
                        TextAction(
                            "Effacer l’index de ce titre · $count",
                            Icons.Outlined.DeleteOutline,
                            Danger,
                        ) {
                            model.action { dao.clearLines(media.id) }
                        }
                    }
                    if (enabled && running == null) {
                        config?.let { settings ->
                            SheetAction(
                                Icons.Outlined.Search,
                                "Indexer " + settings.name,
                                "Remplace l’index de ce titre",
                            ) {
                                task {
                                    val text =
                                        readLocalText(app, settings.uri.toUri(), MAX_ARCHIVE_BYTES)
                                    val rows =
                                        withContext(Dispatchers.Default) {
                                            parseCaptions(text)
                                                .indexed(media.id, settings.name, settings.language)
                                        }
                                    dao.replaceLines(media.id, rows)
                                    countLabel(rows.size, "ligne indexée", "lignes indexées")
                                }
                            }
                        }
                        if (media.availableLocally)
                            texts.forEachIndexed { number, option ->
                                SheetAction(
                                    Icons.Outlined.Search,
                                    "Indexer la piste " + (number + 1),
                                    option.name,
                                ) {
                                    task {
                                        val size =
                                            app.indexEmbeddedText(
                                                media,
                                                number,
                                                option.language.orEmpty(),
                                            )
                                        countLabel(size, "ligne indexée", "lignes indexées")
                                    }
                                }
                            }
                    }
                }
            }
        }
    }
}

@Composable
private fun TranscriptSheet(
    model: KavaModel,
    player: Player,
    config: PersonalCaptions,
    back: () -> Unit,
    close: () -> Unit,
) {
    val data by
        produceState<List<Caption>?>(null, config.uri) {
            value =
                try {
                    val text = readLocalText(model.app, config.uri.toUri(), MAX_ARCHIVE_BYTES)
                    withContext(Dispatchers.Default) { parseCaptions(text) }
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Exception) {
                    emptyList()
                }
        }
    var query by remember { mutableStateOf("") }
    val matches by
        produceState<List<Caption>?>(null, data, query) {
            val all = data ?: return@produceState
            value =
                if (query.isBlank()) all
                else
                    withContext(Dispatchers.Default) {
                        val words = query.searchKey().split(' ').filter { it.isNotBlank() }
                        all.filter { row -> words.all(row.text.searchKey()::contains) }
                    }
        }
    StudioSheet("Texte de la piste", back) {
        SearchField(
            query,
            "Chercher dans ce texte",
            { query = it.take(200) },
            focusOnOpen = false,
        ) {
            query = ""
        }
        val rows = matches
        when {
            data?.isEmpty() == true ->
                StudioHelp(
                    "Fichier inaccessible ou illisible. Choisis à nouveau les sous-titres.",
                    true,
                )
            rows == null -> LinearProgressIndicator(Modifier.fillMaxWidth())
            rows.isEmpty() -> StudioHelp("Aucune ligne correspondante.")
            else -> {
                val list = rememberLazyListState()
                LaunchedEffect(query, rows) {
                    list.scrollToItem(
                        if (query.isBlank())
                            rows.nearestCaption(player.currentPosition, config.offset)
                        else 0
                    )
                }
                LazyColumn(Modifier.weight(1f, false), state = list) {
                    items(rows) { line ->
                        val time = (line.start + config.offset).coerceAtLeast(0)
                        Column(
                            Modifier.fillMaxWidth()
                                .clickable(
                                    enabled = player.isCurrentMediaItemSeekable,
                                    onClickLabel = "Rejoindre cet instant",
                                ) {
                                    model.app.listening.loop.value = null
                                    model.app.listening.startPoint.value = null
                                    player.seekTo(time)
                                    close()
                                }
                                .padding(vertical = 10.dp)
                        ) {
                            Text(formatPosition(time), style = type(13, 750), color = Green)
                            Text(line.text, style = type(16), color = Ink)
                        }
                        HorizontalDivider(color = Rule)
                    }
                }
            }
        }
    }
}

@Composable
private fun SubtitleAppearance(settings: PersonalCaptions, changed: (PersonalCaptions) -> Unit) {
    var delay by remember(settings.offset) { mutableFloatStateOf(settings.offset.toFloat()) }
    var size by remember(settings.size) { mutableFloatStateOf(settings.size.toFloat()) }
    Text(
        "Décalage · " + String.format(Locale.FRENCH, "%+.1f s", delay / 1000),
        style = type(14, 700),
    )
    Slider(
        delay,
        { delay = it },
        valueRange = -10_000f..10_000f,
        steps = 199,
        onValueChangeFinished = { changed(settings.copy(offset = delay.roundToInt().toLong())) },
    )
    Text("Taille · " + size.roundToInt(), style = type(14, 700))
    Slider(
        size,
        { size = it },
        valueRange = 12f..34f,
        steps = 21,
        onValueChangeFinished = { changed(settings.copy(size = size.roundToInt())) },
    )
    OptionSwitch("Contraste renforcé", settings.contrast) { changed(settings.copy(contrast = it)) }
    TextAction("Rétablir l’affichage") {
        changed(settings.copy(offset = 0, size = 18, contrast = true))
    }
}
