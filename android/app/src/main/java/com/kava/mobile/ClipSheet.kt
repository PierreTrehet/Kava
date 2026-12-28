package com.kava.mobile

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.LastPage
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.*

@Composable
internal fun ClipSheet(model: KavaModel, media: Media, initial: Segment?, back: () -> Unit) {
    val context = LocalContext.current
    val app = model.app
    val scope = rememberCoroutineScope()
    val player = model.player?.takeIf { it.currentMediaItem?.mediaId == media.id }
    val total = player?.duration?.takeIf { it > 0 } ?: media.seconds * 1000
    val first = initial?.start ?: player?.currentPosition?.coerceAtLeast(0) ?: media.position
    val last = initial?.end ?: minOf(first + 30_000, total.takeIf { it > 0 } ?: Long.MAX_VALUE)
    var start by rememberSaveable { mutableStateOf(formatPosition(first)) }
    var end by rememberSaveable { mutableStateOf(formatPosition(last)) }
    var small by rememberSaveable { mutableStateOf(true) }
    var charged by remember { mutableStateOf(app.charging()) }
    var prepared by remember { mutableStateOf<SharedClip?>(null) }
    var running by remember { mutableStateOf<Job?>(null) }
    var error by remember { mutableStateOf("") }
    val video = media.kind == Kind.VIDEO
    val limit = clipLimit(charged, video)
    val a = parsePosition(start)
    val b = parsePosition(end)
    val range = if (a != null && b != null && b > a) Segment(media.id, a, b) else null
    val valid =
        range != null && range.end - range.start in 500..limit && (total <= 0 || range.end <= total)
    LaunchedEffect(app) {
        while (true) {
            charged = app.charging()
            delay(5000)
        }
    }
    StudioSheet("Partager une copie", back) {
        Column(
            Modifier.weight(1f, false).verticalScroll(rememberScrollState()),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            ItemText(
                media.title,
                fileSize(media.size) + if (total > 0) " · " + formatPosition(total) else "",
            )
            val file = prepared
            if (file != null) {
                SectionTitle("Copie prête")
                ItemText(
                    formatPosition(file.millis) + " · " + fileSize(file.file.length()),
                    file.mime + " · Copie temporaire",
                )
                StudioHelp(
                    "Nettoyage après 24 h ou au prochain démarrage de Kava. Tu peux la supprimer ici ou depuis Stockage."
                )
                MainButton(
                    "Partager la copie",
                    Icons.Outlined.Share,
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    runCatching { context.offerClip(file) }
                        .onFailure { error = "Copie indisponible. Prépare-la de nouveau." }
                }
                TextAction("Supprimer la copie", Icons.Outlined.DeleteOutline, Danger) {
                    if (!file.file.exists() || file.file.delete()) {
                        prepared = null
                        error = ""
                    } else error = "Impossible de supprimer la copie pour le moment."
                }
            } else if (running != null) {
                StudioHelp("Création de la copie sur ce téléphone. Garde cette fenêtre ouverte.")
                LinearProgressIndicator(Modifier.fillMaxWidth())
                TextAction("Annuler la copie", Icons.Outlined.Stop) { running?.cancel() }
            } else {
                BoundsFields(start, end, { start = it }, { end = it })
                if (player != null && range != null)
                    Chips {
                        TextAction("Voir le début", Icons.Outlined.FirstPage) {
                            player.seekTo(range.start)
                        }
                        TextAction("Voir la fin", Icons.AutoMirrored.Outlined.LastPage) {
                            player.seekTo((range.end - 2000).coerceAtLeast(range.start))
                        }
                    }
                Chips {
                    PillChoice("Allégée", small) { small = true }
                    PillChoice("Plus détaillée", !small) { small = false }
                }
                val format =
                    if (video) {
                        if (small) "MP4 · 640 px au maximum" else "MP4 · 1 080 px au maximum"
                    } else if (small) "M4A · 80 kb/s" else "M4A · 128 kb/s"
                StudioHelp(
                    format +
                        ". Durée autorisée de 0,5 s à " +
                        duration(limit / 1000) +
                        if (charged) "."
                        else " sur batterie. Branche le téléphone pour aller jusqu’à 5 minutes."
                )
                if (!valid) StudioHelp("Vérifie les bornes et la durée.", true)
                StudioHelp(
                    "Choisis un extrait que tu peux partager. L’original reste intact. Kava retire les métadonnées du fichier et ne transmet aucune adresse source."
                )
                MainButton(
                    "Préparer la copie",
                    Icons.Outlined.ContentCut,
                    valid,
                    Modifier.fillMaxWidth(),
                ) {
                    val selected = range ?: return@MainButton
                    error = ""
                    running =
                        scope.launch {
                            try {
                                prepared = app.makeClip(media, selected, small)
                            } catch (e: CancellationException) {
                                throw e
                            } catch (e: KavaError) {
                                error = e.message.orEmpty()
                            } catch (_: Exception) {
                                error =
                                    "Copie impossible. Vérifie l’espace et la compatibilité du fichier."
                            } finally {
                                running = null
                            }
                        }
                }
            }
            if (error.isNotEmpty()) StudioHelp(error, true)
        }
    }
}
