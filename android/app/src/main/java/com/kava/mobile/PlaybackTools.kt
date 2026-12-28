package com.kava.mobile

import android.os.SystemClock
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.media3.common.Player
import java.text.DateFormat
import java.util.Date
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

internal enum class PlayerTool {
    MENU,
    TIMER,
    PROFILE,
    SOUND,
    BOOKMARKS,
    TRACKS,
    CLIP,
}

@Composable
internal fun rememberRecording(model: KavaModel, row: Media): RecordingMetadata? {
    val details by
        remember(model, row.id) { model.app.database.playback().observeMetadata(row.id) }
            .collectAsStateWithLifecycle(initialValue = null)
    return details?.takeIf { it.bytes == row.size && row.availableLocally }
}

@Composable
internal fun PlayerTools(
    model: KavaModel,
    player: Player,
    media: Media,
    elapsed: Long,
    start: PlayerTool,
    close: () -> Unit,
) {
    var tool by rememberSaveable(media.id, start) { mutableStateOf(start) }
    val back = { if (start == tool) close() else tool = PlayerTool.MENU }
    val controls = model.app.listening
    val loop by controls.loop.collectAsStateWithLifecycle()
    val timer by controls.timer.collectAsStateWithLifecycle()
    val gestures by controls.gestures.collectAsStateWithLifecycle()
    val stored = media.inLibrary && media.uri?.startsWith("$NEARBY_SCHEME:") != true
    val stats = rememberRecording(model, media)
    val sections = remember(stats) { stats?.sections().orEmpty() }
    val chapter = sections.chapterAt(elapsed)
    when (tool) {
        PlayerTool.MENU ->
            KavaSheet(close) {
                SectionTitle("Outils de lecture") {
                    ActionIcon(Icons.Outlined.Close, "Fermer", onClick = close)
                }
                Column(Modifier.weight(1f, false).verticalScroll(rememberScrollState())) {
                    if (stored)
                        SheetAction(
                            Icons.Outlined.Bookmarks,
                            "Repères et chapitres",
                            chapter?.title
                                ?: "Nommer un instant ou un passage et exporter des notes",
                        ) {
                            tool = PlayerTool.BOOKMARKS
                        }
                    if (player.isCurrentMediaItemSeekable) {
                        if (loop != null)
                            SheetAction(Icons.Outlined.RepeatOn, "Quitter la boucle A–B") {
                                controls.loop.value = null
                                close()
                            }
                        SheetAction(
                            Icons.Outlined.Repeat,
                            "Marquer le début A",
                            "Choisis ensuite la fin B sur la barre de lecture.",
                        ) {
                            controls.loop.value = null
                            controls.startPoint.value =
                                media.id to player.currentPosition.coerceAtLeast(0)
                            close()
                        }
                    }
                    SheetAction(
                        Icons.Outlined.Bedtime,
                        "Arrêt programmé",
                        if (timer == null) "Désactivé" else "Minuteur en cours",
                    ) {
                        tool = PlayerTool.TIMER
                    }
                    SheetAction(
                        Icons.Outlined.Speed,
                        "Vitesse et sauts",
                        media.playbackCategory.label,
                    ) {
                        tool = PlayerTool.PROFILE
                    }
                    SheetAction(Icons.Outlined.GraphicEq, "Volume et enchaînement") {
                        tool = PlayerTool.SOUND
                    }
                    if (stored || media.kind == Kind.VIDEO || player.currentTracks.groups.size > 1)
                        SheetAction(
                            Icons.Outlined.Subtitles,
                            "Pistes et sous-titres",
                            "Pistes de lecture, langues et fichiers externes",
                        ) {
                            tool = PlayerTool.TRACKS
                        }
                    if (media.availableLocally)
                        SheetAction(
                            Icons.Outlined.ContentCut,
                            "Partager un extrait",
                            "Préparer une copie courte ou allégée",
                        ) {
                            tool = PlayerTool.CLIP
                        }
                    if (media.kind == Kind.VIDEO)
                        OptionSwitch(
                            "Gestes vidéo",
                            gestures,
                            "Double toucher sur les côtés et pincement. Les boutons restent disponibles.",
                            controls::setGestures,
                        )
                    SheetAction(Icons.Outlined.Devices, "Transmettre la file au PC") {
                        close()
                        model.app.nearby.openQueue()
                    }
                }
            }
        PlayerTool.PROFILE -> ProfileSheet(model, media, back)
        PlayerTool.TIMER -> TimerSheet(controls, player, media, elapsed, chapter, back, close)
        PlayerTool.SOUND -> VolumeSheet(model, media, stats, back)
        PlayerTool.BOOKMARKS -> BookmarkSheet(model, media, player, sections, back, close)
        PlayerTool.TRACKS -> TrackSheet(model, player, media, back, close)
        PlayerTool.CLIP -> ClipSheet(model, media, loop, back)
    }
}

private fun stopTime(plan: StopPlan, player: Player): String {
    val estimate =
        plan.remaining(
            SystemClock.elapsedRealtime(),
            player.currentPosition,
            player.playbackParameters.speed,
        )
    val clock =
        estimate?.let {
            DateFormat.getTimeInstance(DateFormat.SHORT)
                .format(Date(System.currentTimeMillis() + it))
        }
    return when {
        plan.deadline > 0 -> "Arrêt à $clock"
        plan.chapter ->
            "Fin du chapitre" + if (clock != null && player.isPlaying) " · $clock" else ""
        else -> "Fin du titre" + if (clock != null && player.isPlaying) " · $clock" else ""
    }
}

@Composable
internal fun TimerBanner(controls: ListeningControls, player: Player) {
    val timer by controls.timer.collectAsStateWithLifecycle()
    val current = timer ?: return
    val label by
        produceState(stopTime(current, player), current, player) {
            while (true) {
                value = stopTime(current, player)
                delay(1000)
            }
        }
    Row(
        Modifier.fillMaxWidth().padding(start = 12.dp, end = 3.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(Icons.Outlined.Bedtime, null, tint = Gold, modifier = Modifier.size(18.dp))
        Spacer(Modifier.width(8.dp))
        Text(label, color = Cream, style = type(13, 700), modifier = Modifier.weight(1f))
        TextAction("+15 min", color = Gold) {
            controls.timer.value =
                current.postpone(
                    SystemClock.elapsedRealtime(),
                    player.currentPosition,
                    player.playbackParameters.speed,
                )
        }
        ActionIcon(Icons.Outlined.TimerOff, "Annuler le minuteur", Cream) {
            controls.timer.value = null
        }
    }
}

@Composable
private fun TimerSheet(
    controls: ListeningControls,
    player: Player,
    media: Media,
    time: Long,
    chapter: Chapter?,
    back: () -> Unit,
    close: () -> Unit,
) {
    val timer by controls.timer.collectAsStateWithLifecycle()
    fun set(plan: StopPlan?) {
        if (plan?.media != null) controls.loop.value = null
        controls.timer.value = plan
        close()
    }
    StudioSheet("Arrêt programmé", back) {
        Column(Modifier.weight(1f, false).verticalScroll(rememberScrollState())) {
            timer?.let { active -> SectionTitle(stopTime(active, player)) }
            StudioHelp("Seule la lecture se mettra en pause. Les téléchargements continuent.")
            listOf(15, 30, 45).forEach { minutes ->
                SheetAction(Icons.Outlined.Timer, "$minutes minutes") {
                    set(StopPlan(deadline = SystemClock.elapsedRealtime() + minutes * 60_000L))
                }
            }
            val total = player.duration.takeIf { it > 0 } ?: media.seconds * 1000
            if (!player.isCurrentMediaItemLive)
                SheetAction(
                    Icons.Outlined.SkipNext,
                    "À la fin du titre",
                    if (total > 0) duration(total / 1000) else "",
                ) {
                    set(StopPlan(media = media.id, at = total.coerceAtLeast(0)))
                }
            if (chapter != null && chapter.end > time)
                SheetAction(
                    Icons.Outlined.Bookmark,
                    "À la fin du chapitre",
                    chapter.title + " · " + formatPosition(chapter.end),
                ) {
                    set(StopPlan(media = media.id, at = chapter.end, chapter = true))
                }
            if (timer != null)
                SheetAction(Icons.Outlined.TimerOff, "Annuler le minuteur") { set(null) }
        }
    }
}

@Composable
private fun ProfileSheet(model: KavaModel, media: Media, back: () -> Unit) {
    val controls = model.app.listening
    val settings by controls.profiles.collectAsStateWithLifecycle()
    var type by rememberSaveable { mutableStateOf(media.playbackCategory) }
    val current = settings.getValue(type)
    StudioSheet("Vitesse et sauts", back) {
        Column(Modifier.weight(1f, false).verticalScroll(rememberScrollState())) {
            StudioHelp(
                "Lecture actuelle · " +
                    media.playbackCategory.label +
                    ". Modifie la catégorie depuis la fiche du titre. Chaque catégorie a ses propres réglages."
            )
            Chips {
                PlaybackCategory.entries.forEach { key ->
                    PillChoice(key.label, type == key) { type = key }
                }
            }
            SectionTitle("Vitesse")
            Chips {
                listOf(.5f, .75f, 1f, 1.1f, 1.2f, 1.25f, 1.4f, 1.5f, 1.75f, 2f).forEach { rate ->
                    val name = rate.toString().removeSuffix(".0").replace('.', ',') + "×"
                    PillChoice(name, rate == current.speed) {
                        controls.configure(type, current.copy(speed = rate))
                    }
                }
            }
            SectionTitle("Reculer")
            Chips {
                listOf(5, 10, 15, 30, 60).forEach { seconds ->
                    PillChoice("$seconds s", seconds == current.back) {
                        controls.configure(type, current.copy(back = seconds))
                    }
                }
            }
            SectionTitle("Avancer")
            Chips {
                listOf(5, 10, 15, 30, 60).forEach { seconds ->
                    PillChoice("$seconds s", seconds == current.forward) {
                        controls.configure(type, current.copy(forward = seconds))
                    }
                }
            }
            OptionSwitch(
                "Reprendre un peu avant",
                current.rewind,
                "Revenir de cinq secondes après cinq minutes de pause.",
            ) {
                controls.configure(type, current.copy(rewind = it))
            }
            TextAction("Réinitialiser cette catégorie", Icons.Outlined.Restore) {
                controls.configure(type, PlaybackProfile())
            }
        }
    }
}

@Composable
private fun VolumeSheet(
    model: KavaModel,
    media: Media,
    latest: RecordingMetadata?,
    back: () -> Unit,
) {
    val controls = model.app.listening
    val mode by controls.balance.collectAsStateWithLifecycle()
    val fade by controls.fade.collectAsStateWithLifecycle()
    val status by controls.gainStatus.collectAsStateWithLifecycle()
    val scope = rememberCoroutineScope()
    var job by remember { mutableStateOf<Job?>(null) }
    var message by remember { mutableStateOf("") }
    fun read(measure: Boolean, album: Boolean) {
        val items =
            if (album)
                model.media.value.filter {
                    it.album == media.album && it.kind == Kind.AUDIO && it.availableLocally
                }
            else listOf(media)
        if (job != null) return
        job =
            scope.launch {
                try {
                    var failed = 0
                    for ((index, row) in items.withIndex()) {
                        message = "Analyse locale · " + (index + 1) + " sur " + items.size
                        try {
                            model.app.inspectRecording(row, measure)
                        } catch (e: CancellationException) {
                            throw e
                        } catch (_: Exception) {
                            failed++
                        }
                    }
                    message =
                        if (failed == 0) "Analyse terminée."
                        else
                            "$failed fichiers illisibles ou sans son. Vérifie l’espace et les accès."
                } finally {
                    job = null
                }
            }
    }
    StudioSheet("Volume et enchaînement", back) {
        Column(Modifier.weight(1f, false).verticalScroll(rememberScrollState())) {
            SectionTitle("Équilibrer le volume")
            Chips {
                Balance.entries.forEach { option ->
                    PillChoice(option.label, option == mode) { controls.setBalance(option) }
                }
            }
            StudioHelp(
                "Les niveaux ReplayGain disponibles sont prioritaires. Le limiteur garde une marge sous le maximum. Aucun fichier original n’est modifié."
            )
            if (mode != Balance.OFF && status.isNotBlank()) StudioHelp(status)
            latest?.level()?.let { recorded ->
                val fields =
                    listOfNotNull(
                        recorded.trackGain?.let { "Piste · $it dB" },
                        recorded.albumGain?.let { "Album · $it dB" },
                        recorded.mean?.let { "Moyenne · $it dB" },
                        recorded.peak?.let {
                            "Crête · " + String.format(java.util.Locale.FRENCH, "%.1f dB", it)
                        },
                    )
                if (fields.isNotEmpty()) Text(fields.joinToString("\n"), style = type(14, 700))
            }
            if (media.availableLocally) {
                if (job == null) {
                    SheetAction(
                        Icons.Outlined.FindInPage,
                        "Lire les informations audio",
                        "Examiner les données du fichier local",
                    ) {
                        read(false, false)
                    }
                    SheetAction(
                        Icons.Outlined.Equalizer,
                        "Mesurer cette piste",
                        "Décoder le son localement. Une copie de travail temporaire est nécessaire.",
                    ) {
                        read(true, false)
                    }
                    if (media.album.isNotBlank() && media.kind == Kind.AUDIO)
                        SheetAction(
                            Icons.Outlined.Album,
                            "Mesurer cet album",
                            media.album + " · Fichiers locaux",
                        ) {
                            read(true, true)
                        }
                } else {
                    LinearProgressIndicator(Modifier.fillMaxWidth())
                    TextAction("Arrêter", Icons.Outlined.Stop) {
                        job?.cancel()
                        message = "Analyse interrompue."
                    }
                }
                if (message.isNotBlank()) StudioHelp(message)
            }
            HorizontalDivider(Modifier.padding(vertical = 10.dp), color = Rule)
            SectionTitle("Fondu musical")
            Chips {
                listOf(0, 1, 2, 3, 5, 8).forEach { value ->
                    PillChoice(if (value == 0) "Sans fondu" else "$value s", value == fade) {
                        controls.setFade(value)
                    }
                }
            }
            StudioHelp(
                "Le son baisse à la fin d’une piste et remonte au début de la suivante. Les pistes d’un même album, les cours et les vidéos gardent leur enchaînement naturel."
            )
        }
    }
}
