package com.kava.mobile

import android.content.Intent
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.MenuBook
import androidx.compose.material.icons.automirrored.outlined.OpenInNew
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.media3.common.Player
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

internal fun ListeningControls.startLoop(player: Player, range: Segment) {
    if (timer.value?.media != null) timer.value = null
    startPoint.value = null
    loop.value = range
    player.seekTo(range.start)
}

@Composable
internal fun PassageControls(model: KavaModel, media: Media, player: Player) {
    val controls = model.app.listening
    val marker by controls.startPoint.collectAsStateWithLifecycle()
    val active by controls.loop.collectAsStateWithLifecycle()
    val loop = active?.takeIf { it.media == media.id }
    val start = marker?.takeIf { it.first == media.id }?.second
    var save by remember { mutableStateOf<Bookmark?>(null) }
    if (start == null && loop == null) return
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        val title =
            if (loop == null) "A · " + formatPosition(requireNotNull(start))
            else "A–B · " + formatPosition(loop.start) + " – " + formatPosition(loop.end)
        Text(title, Modifier.weight(1f), color = Gold, style = type(13, 800))
        if (loop == null && start != null)
            TextAction("Poser B", color = Cream) {
                val stop = player.currentPosition
                if (stop < start + 250)
                    model.message(
                        "Choisis un instant après A, au moins un quart de seconde plus loin."
                    )
                else controls.startLoop(player, Segment(media.id, start, stop))
            }
        if (loop != null && media.inLibrary && media.uri?.startsWith("$NEARBY_SCHEME:") != true)
            ActionIcon(Icons.Outlined.BookmarkAdd, "Enregistrer le passage", Cream) {
                save = Bookmark(mediaId = media.id, start = loop.start, end = loop.end, name = "")
            }
        ActionIcon(Icons.Outlined.Close, "Quitter la boucle A–B", Cream) {
            controls.startPoint.value = null
            controls.loop.value = null
        }
    }
    save?.let { item -> BookmarkEditor(model, media, item, false) { save = null } }
}

@Composable
internal fun BookmarkSheet(
    model: KavaModel,
    media: Media,
    player: Player,
    chapters: List<Chapter>,
    back: () -> Unit,
    close: () -> Unit,
) {
    val app = model.app
    val controls = app.listening
    val marks by
        remember(media.id) { app.database.extras().marks(media.id) }
            .collectAsStateWithLifecycle(initialValue = emptyList())
    val scope = rememberCoroutineScope()
    var editing by remember { mutableStateOf<Bookmark?>(null) }
    var export by remember { mutableStateOf(false) }
    var share by remember { mutableStateOf<Segment?>(null) }
    var status by remember { mutableStateOf("") }
    var job by remember { mutableStateOf<Job?>(null) }
    val loop by controls.loop.collectAsStateWithLifecycle()
    editing?.let { mark ->
        BookmarkEditor(model, media, mark, marks.any { it.id == mark.id }) { editing = null }
        return
    }
    if (export) {
        NotesExport(model, media, marks) { export = false }
        return
    }
    share?.let { clip ->
        ClipSheet(model, media, clip) { share = null }
        return
    }
    fun visit(time: Long) {
        controls.loop.value = null
        controls.startPoint.value = null
        player.seekTo(time)
        close()
    }
    StudioSheet("Repères et chapitres", back) {
        LazyColumn(Modifier.weight(1f, false)) {
            item {
                SheetAction(
                    Icons.Outlined.BookmarkAdd,
                    "Marquer cet instant",
                    "Garder sa position et ajouter une note",
                ) {
                    editing =
                        Bookmark(
                            mediaId = media.id,
                            start = player.currentPosition.coerceAtLeast(0),
                            name = "",
                        )
                }
                loop
                    ?.takeIf { it.media == media.id }
                    ?.let { range ->
                        SheetAction(
                            Icons.Outlined.Repeat,
                            "Enregistrer le passage A–B",
                            formatPosition(range.start) + " – " + formatPosition(range.end),
                        ) {
                            editing =
                                Bookmark(
                                    mediaId = media.id,
                                    start = range.start,
                                    end = range.end,
                                    name = "",
                                )
                        }
                    }
                if (marks.isNotEmpty())
                    SheetAction(
                        Icons.Outlined.Description,
                        "Exporter mes notes",
                        "Markdown ou texte",
                    ) {
                        export = true
                    }
                SectionTitle("Mes repères · " + marks.size)
                if (marks.isEmpty())
                    StudioHelp(
                        "Les repères gardent leur emplacement, même après une nouvelle lecture."
                    )
            }
            items(marks, key = { it.id }) { mark ->
                val range =
                    if (mark.end > mark.start) Segment(media.id, mark.start, mark.end) else null
                Row(
                    Modifier.fillMaxWidth().heightIn(min = 58.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    val time =
                        formatPosition(mark.start) +
                            if (range != null) " – " + formatPosition(mark.end) else ""
                    ItemText(
                        mark.name,
                        time,
                        Modifier.weight(1f)
                            .clickable { visit(mark.start) }
                            .padding(vertical = 10.dp),
                    )
                    if (range != null) {
                        ActionIcon(Icons.Outlined.Repeat, "Répéter " + mark.name) {
                            controls.startLoop(player, range)
                            player.play()
                            close()
                        }
                        if (media.availableLocally)
                            ActionIcon(Icons.Outlined.ContentCut, "Copier " + mark.name) {
                                share = range
                            }
                    }
                    ActionIcon(Icons.Outlined.Edit, "Modifier " + mark.name) { editing = mark }
                }
                if (mark.note.isNotEmpty()) StudioHelp(mark.note)
                HorizontalDivider(color = Rule)
            }
            item {
                SectionTitle("Chapitres · " + chapters.size)
                if (media.availableLocally && job == null)
                    SheetAction(
                        Icons.Outlined.FindInPage,
                        "Lire les chapitres du fichier",
                        "Kava examine une copie temporaire locale de " + fileSize(media.size) + ".",
                    ) {
                        job =
                            scope.launch {
                                try {
                                    val data = app.inspectRecording(media)
                                    status =
                                        if (data.sections().isEmpty())
                                            "Aucun chapitre intégré trouvé."
                                        else ""
                                } catch (e: CancellationException) {
                                    throw e
                                } catch (_: Exception) {
                                    status =
                                        "Chapitres inaccessibles. Vérifie l’espace et les droits de lecture."
                                } finally {
                                    job = null
                                }
                            }
                    }
                if (job != null) {
                    LinearProgressIndicator(Modifier.fillMaxWidth())
                    TextAction("Arrêter la lecture des chapitres", Icons.Outlined.Stop) {
                        job?.cancel()
                    }
                }
                if (status.isNotBlank()) StudioHelp(status)
            }
            items(chapters) { row ->
                SheetAction(
                    Icons.AutoMirrored.Outlined.MenuBook,
                    row.title,
                    formatPosition(row.start) + " – " + formatPosition(row.end),
                ) {
                    visit(row.start)
                }
            }
        }
    }
}

@Composable
private fun BookmarkEditor(
    model: KavaModel,
    media: Media,
    mark: Bookmark,
    exists: Boolean,
    close: () -> Unit,
) {
    var name by rememberSaveable { mutableStateOf(mark.name) }
    var note by rememberSaveable { mutableStateOf(mark.note) }
    var start by rememberSaveable { mutableStateOf(formatPosition(mark.start)) }
    var end by rememberSaveable {
        mutableStateOf(if (mark.end > 0) formatPosition(mark.end) else "")
    }
    var confirm by remember { mutableStateOf(false) }
    val a = parsePosition(start)
    val b = if (end.isBlank()) 0L else parsePosition(end)
    val total = model.player?.duration?.takeIf { it > 0 } ?: media.seconds * 1000
    val timeValid =
        a != null &&
            b != null &&
            (end.isBlank() || b >= a + 250) &&
            (total <= 0 || a <= total && b <= total)
    StudioSheet(if (exists) "Modifier le repère" else "Nouveau repère", close) {
        Column(
            Modifier.weight(1f, false).verticalScroll(rememberScrollState()),
            verticalArrangement = Arrangement.spacedBy(9.dp),
        ) {
            OutlinedTextField(
                name,
                { name = it.take(160) },
                label = { Text("Nom du repère") },
                modifier = Modifier.fillMaxWidth(),
                shape = Round,
                singleLine = true,
            )
            BoundsFields(start, end, { start = it }, { end = it }, optional = true)
            if (!timeValid)
                StudioHelp(
                    "Vérifie les instants. La fin doit suivre le début d’au moins 0,25 s.",
                    true,
                )
            OutlinedTextField(
                note,
                { note = it.take(4000) },
                label = { Text("Note personnelle") },
                modifier = Modifier.fillMaxWidth(),
                shape = Round,
                minLines = 3,
                maxLines = 7,
            )
            MainButton(
                "Enregistrer",
                Icons.Outlined.Save,
                timeValid && name.isNotBlank(),
                Modifier.fillMaxWidth(),
            ) {
                model.action {
                    val saved =
                        mark.copy(
                            start = requireNotNull(a),
                            end = requireNotNull(b),
                            name = name.playlistName(160),
                            note = note.trim(),
                        )
                    val dao = model.app.database.extras()
                    if (exists) dao.editMark(saved) else dao.addMark(saved)
                    close()
                }
            }
            if (exists)
                TextAction("Supprimer le repère", Icons.Outlined.DeleteOutline, Danger) {
                    confirm = true
                }
        }
    }
    if (confirm)
        Confirm(
            "Supprimer le repère ?",
            "La note associée sera aussi retirée. Le média reste intact.",
            "Supprimer",
            { confirm = false },
        ) {
            model.action {
                model.app.database.extras().forgetMark(mark.id)
                confirm = false
                close()
            }
        }
}

@Composable
internal fun BoundsFields(
    start: String,
    end: String,
    onStart: (String) -> Unit,
    onEnd: (String) -> Unit,
    optional: Boolean = false,
) {
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(9.dp)) {
        OutlinedTextField(
            start,
            { onStart(it.take(16)) },
            label = { Text("Début") },
            modifier = Modifier.weight(1f),
            shape = Round,
            singleLine = true,
        )
        OutlinedTextField(
            end,
            { onEnd(it.take(16)) },
            label = { Text("Fin") },
            modifier = Modifier.weight(1f),
            shape = Round,
            singleLine = true,
        )
    }
    StudioHelp(
        "Minutes et secondes, par exemple 2:15." +
            if (optional) " Laisse la fin vide pour marquer un instant." else ""
    )
}

@Composable
private fun NotesExport(model: KavaModel, media: Media, rows: List<Bookmark>, back: () -> Unit) {
    val context = LocalContext.current
    var markdown by rememberSaveable { mutableStateOf(true) }
    var source by rememberSaveable { mutableStateOf(false) }
    var saved by remember { mutableStateOf<Uri?>(null) }
    val text =
        remember(media, rows, markdown, source) { viewingNotes(media, rows, markdown, source) }
    fun write(uri: Uri?) {
        if (uri != null)
            model.action {
                writeLocalText(model.app, uri, text)
                saved = uri
            }
    }
    val md =
        rememberLauncherForActivityResult(
            ActivityResultContracts.CreateDocument("text/markdown"),
            ::write,
        )
    val txt =
        rememberLauncherForActivityResult(
            ActivityResultContracts.CreateDocument("text/plain"),
            ::write,
        )
    StudioSheet("Mes notes de visionnage", back) {
        Column(Modifier.weight(1f, false).verticalScroll(rememberScrollState())) {
            Chips {
                PillChoice("Markdown", markdown) {
                    markdown = true
                    saved = null
                }
                PillChoice("Texte", !markdown) {
                    markdown = false
                    saved = null
                }
            }
            media.shareablePage?.let { url ->
                OptionSwitch("Ajouter le lien de la page", source, url) {
                    source = it
                    saved = null
                }
            }
            StudioHelp(
                "Les notes et repères sont enregistrés sans les médias. Relis le contenu avant d’ouvrir une autre application."
            )
            Text(text, Modifier.padding(vertical = 10.dp), style = type(14))
            MainButton(
                "Enregistrer le document",
                Icons.Outlined.Save,
                modifier = Modifier.fillMaxWidth(),
            ) {
                val name = safeName(media.title, 72).ifBlank { "Notes" }
                if (markdown) md.launch("$name.md") else txt.launch("$name.txt")
            }
            saved?.let { uri ->
                SheetAction(
                    Icons.AutoMirrored.Outlined.OpenInNew,
                    "Ouvrir dans une application",
                    "Le document choisi sera accessible en lecture.",
                ) {
                    model.action {
                        val view =
                            Intent(Intent.ACTION_VIEW)
                                .setDataAndType(
                                    uri,
                                    if (markdown) "text/markdown" else "text/plain",
                                )
                                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                        context.startActivity(Intent.createChooser(view, "Ouvrir mes notes"))
                    }
                }
            }
        }
    }
}
