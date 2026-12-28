package com.kava.mobile

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import java.text.DateFormat
import java.util.Date
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

@Composable
internal fun SourceDetails(
    model: KavaModel,
    media: Media,
    lists: List<Playlist>,
    members: List<Member>,
    close: () -> Unit,
) {
    val library by model.media.collectAsStateWithLifecycle()
    val related by
        produceState(emptyList(), media.id, media.url, media.sourcePart, library) {
            val origin = media.origin ?: return@produceState
            value =
                withContext(Dispatchers.Default) {
                    library.filter { it.inLibrary && it.id != media.id && it.origin == origin }
                }
        }
    val names =
        remember(media.id, lists, members) {
            val ids = members.filter { it.mediaId == media.id }.map { it.playlistId }.toSet()
            lists.filter { it.id in ids }.joinToString(", ") { it.name }
        }
    KavaSheet(close) {
        SectionTitle("Origine et détails") { TextAction("Retour", onClick = close) }
        Column(
            Modifier.verticalScroll(rememberScrollState()),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            ItemText(media.title, media.detail)
            if (media.artist.isNotBlank()) ItemText("Artiste", media.artist)
            if (media.creator.isNotBlank() && (!media.imported || media.artist != media.creator))
                ItemText("Créateur ou compte", media.creator)
            val stable = Links.stable(media.url)
            ItemText(if (stable == null) "Local" else media.source, stable.orEmpty())
            if (media.sourcePart.isHtml5Key)
                ItemText("Lecteur de la page", "Dernière position connue · " + media.playlistIndex)
            else if (media.sourcePart.isNotEmpty())
                ItemText("Élément de la collection", media.sourcePart)
            ItemText(
                "Ajouté le",
                DateFormat.getDateTimeInstance(DateFormat.MEDIUM, DateFormat.SHORT)
                    .format(Date(media.created)),
            )
            ItemText(
                "Fichier",
                when {
                    media.missing -> "Fichier à relier"
                    media.availableLocally -> media.fileName + " · " + fileSize(media.size)
                    media.onlineOnly -> "En ligne · aucune copie locale"
                    else -> media.phase.label
                },
            )
            if (media.availableLocally)
                ItemText(
                    "Dossier",
                    if (media.imported) media.folder else mediaPath(media.kind, media.folder),
                )
            if (!media.imported || stable != null)
                ItemText("Qualité", qualityDescription(media.choice(), media.candidate(), media))
            ItemText("Playlists", names.ifEmpty { "Aucune playlist" })
            if (related.isNotEmpty()) {
                SectionTitle("Autres versions de cette source")
                related.forEach { row ->
                    ExploreRow(
                        row,
                        row.kind.label + " · " + row.format + " · " + duration(row.seconds),
                    ) {
                        model.menu = row
                    }
                }
            }
        }
    }
}

@Composable
internal fun RepairLink(model: KavaModel, media: Media, close: () -> Unit) {
    var input by remember(media.id) { mutableStateOf(Links.stable(media.url).orEmpty()) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf("") }
    var candidate by remember { mutableStateOf<Candidate?>(null) }
    var players by remember(media.id) { mutableStateOf(emptyList<Candidate>()) }
    val scope = rememberCoroutineScope()

    fun analyze(selected: Candidate? = null) {
        if (busy) return
        busy = true
        error = ""
        if (selected == null) players = emptyList()
        scope.launch {
            try {
                val stable = Links.stable(input) ?: throw KavaError(TEMPORARY_LINK)
                val same = stable == Links.stable(media.url)
                val engine = model.app.engine
                val result =
                    when {
                        selected != null -> engine.analyzeItem(selected)
                        same && Links.highlightItem(stable) != null ->
                            engine.analyzeItem(media.candidate())
                        else -> {
                            val part =
                                same && media.playlistIndex > 0 && media.sourcePart.isNotEmpty()
                            val start =
                                if (part && !media.sourcePart.isHtml5Key)
                                    (media.playlistIndex - 1) / PAGE * PAGE + 1
                                else 1
                            val page = engine.analyze(stable, start)
                            val options = page.repairPlayers(media)
                            val namedPart =
                                part &&
                                    !media.sourcePart.isHtml5Key &&
                                    page.items.any { it.sourcePart == media.sourcePart }
                            when {
                                namedPart -> engine.analyzeItem(media.confirmedPart(page.items))
                                part && page.hasMore && media.sourcePart.isHtml5Key -> {
                                    players = options.options
                                    engine.analyzeItem(media.candidate())
                                }
                                options.options.isNotEmpty() -> {
                                    players = options.options
                                    val confirmed = options.suggested ?: return@launch
                                    engine.analyzeItem(confirmed)
                                }
                                part -> engine.analyzeItem(media.confirmedPart(page.items))
                                else -> page
                            }
                        }
                    }
                if (result.playlist || result.items.size != 1)
                    throw KavaError("Choisis le lien d’un seul titre.")
                if (
                    media.kind == Kind.AUDIO && !result.allowsAudio ||
                        media.kind == Kind.VIDEO && !result.allowsVideo
                )
                    throw KavaError("Cette page ne propose pas le même type de média.")
                candidate = result.items.single()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                error = e.userMessage()
            } finally {
                busy = false
            }
        }
    }
    KavaSheet(close) {
        SectionTitle("Vérifier la source") {
            ActionIcon(Icons.Outlined.Close, "Fermer", onClick = close)
        }
        Column(
            Modifier.verticalScroll(rememberScrollState()),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            ItemText(media.title, media.detail)
            OutlinedTextField(
                input,
                {
                    input = it.trim().take(8192)
                    players = emptyList()
                    candidate = null
                    error = ""
                },
                enabled = !busy,
                shape = Round,
                label = { Text("Page du média") },
                modifier = Modifier.fillMaxWidth(),
                maxLines = 3,
            )
            if (error.isNotBlank()) Text(error, style = type(14), color = Danger)
            val replacement = candidate
            if (replacement == null) {
                if (players.isNotEmpty() && !busy) {
                    SectionTitle("Quel lecteur conserver ?")
                    Text(
                        "Les lecteurs d’une page peuvent changer d’ordre. Choisis le titre à comparer avant de confirmer.",
                        style = type(14),
                        color = Muted,
                    )
                    players.forEach { option ->
                        SheetAction(
                            Icons.Outlined.ChevronRight,
                            "Lecteur " + option.playlistIndex + " · " + option.title,
                            listOfNotNull(
                                    option.creator.takeIf { it.isNotBlank() },
                                    option.seconds.takeIf { it > 0 }?.let(::duration),
                                )
                                .joinToString(" · "),
                        ) {
                            analyze(option)
                        }
                    }
                }
                MainButton(
                    when {
                        busy -> "Vérification…"
                        players.isNotEmpty() -> "Analyser à nouveau"
                        else -> "Analyser le lien"
                    },
                    Icons.Outlined.Search,
                    enabled = !busy && input.isNotBlank(),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    analyze()
                }
            } else {
                HorizontalDivider(color = Rule)
                ItemText(
                    if (replacement.sourcePart.isHtml5Key)
                        "Lecteur " + replacement.playlistIndex + " · " + replacement.title
                    else replacement.title,
                    listOf(
                            replacement.creator,
                            Links.source(replacement.url),
                            if (replacement.seconds > 0) duration(replacement.seconds)
                            else "Durée inconnue",
                        )
                        .filter(String::isNotEmpty)
                        .joinToString(" · "),
                )
                Text(
                    "Compare les deux titres avant de confirmer. La fiche garde son nom, sa couverture, ses playlists, son favori et sa position.",
                    style = type(14),
                    color = Muted,
                )
                if (players.size > 1) TextAction("Choisir un autre lecteur") { candidate = null }
                if (media.phase == Phase.ERROR) {
                    Text(
                        "En confirmant, tu effaces le téléchargement incomplet. Tu pourras ensuite relancer la copie.",
                        style = type(14, 650),
                        color = Danger,
                    )
                }
                MainButton(
                    "Utiliser cette source",
                    Icons.Outlined.Check,
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    model.replaceLink(media, replacement)
                    close()
                }
            }
        }
    }
}
