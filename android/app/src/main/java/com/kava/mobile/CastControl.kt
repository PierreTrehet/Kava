package com.kava.mobile

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.VolumeOff
import androidx.compose.material.icons.automirrored.outlined.VolumeUp
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.media3.session.MediaController
import kotlin.math.roundToInt
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

@Composable
internal fun CastControl(status: CastStatus, open: () -> Unit) {
    val active = status.phase != null
    ActionIcon(
        if (active) Icons.Outlined.CastConnected else Icons.Outlined.Cast,
        if (active) "Diffusion sur " + status.name else "Diffuser avec Google Cast",
        if (active || status.connecting) Gold else Cream,
    ) {
        open()
    }
}

/** Keep the decision sheet mounted when the video controls fade or the TV takes over. */
@Composable
internal fun CastPanel(
    model: KavaModel,
    player: MediaController,
    media: Media,
    status: CastStatus,
    open: Boolean,
    dismiss: () -> Unit,
) {
    val cast = model.app.cast
    val active = status.phase != null
    LaunchedEffect(status.problem, status.offerRelay) {
        if (!open && status.offerRelay)
            model.message("Direct indisponible. Ouvre Google Cast pour choisir le relais.")
        else if (!open && status.problem.isNotBlank()) model.message(status.problem)
    }
    if (!open) return
    val unavailable =
        if (active || status.connecting) null
        else castProblem(media, model.app.streams.sessions[media.id]?.plan)
    LifecycleResumeEffect(cast, unavailable) {
        if (unavailable == null) cast.show()
        onPauseOrDispose { cast.hide() }
    }
    val close = {
        if (status.connecting) cast.cancel() else if (status.offerRelay) cast.stop()
        dismiss()
    }
    StudioSheet(if (active) "Sur " + status.name else "Google Cast", close) {
        if (unavailable == null && status.problem.isNotBlank())
            StudioHelp(status.problem, warning = true)
        when {
            status.connecting -> {
                LinearProgressIndicator(Modifier.fillMaxWidth())
                StudioHelp("Connexion à " + status.name + "…")
                SheetAction(Icons.Outlined.Close, "Annuler", onClick = close)
            }
            status.offerRelay -> RelayChoice(cast, close)
            active -> ReceiverControls(cast, status, player, close)
            unavailable != null -> StudioHelp(unavailable, warning = true)
            else -> CastPicker(model, media, player, status)
        }
    }
}

@Composable
private fun ColumnScope.CastPicker(
    model: KavaModel,
    media: Media,
    player: MediaController,
    status: CastStatus,
) {
    val cast = model.app.cast
    val discreet by model.app.discreet.collectAsStateWithLifecycle()
    val pcVideo = CastDirectSelection.supports(media)
    val external =
        if (pcVideo) null
        else {
            val saved by
                remember(media.id) { model.app.database.playback().captions(media.id) }
                    .collectAsStateWithLifecycle(initialValue = null)
            saved?.takeIf { it.mediaId == media.id && it.active }
        }
    var captions by remember(external) { mutableStateOf(false) }
    var temporary by remember(media.id, media.uri) { mutableStateOf<CastCaptions.Session?>(null) }
    var choosingFor by remember { mutableStateOf<String?>(null) }
    var reading by remember(media.id) { mutableStateOf(false) }
    var problem by remember(media.id) { mutableStateOf("") }
    val scope = rememberCoroutineScope()
    val document =
        rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
            val target = choosingFor
            choosingFor = null
            if (uri != null && target == media.id && pcVideo) {
                reading = true
                scope.launch {
                    try {
                        temporary = model.app.readCastCaptions(media, uri)
                    } catch (error: CancellationException) {
                        throw error
                    } catch (_: Exception) {
                        problem = "Fichier illisible. Choisis un SRT ou VTT en UTF-8."
                    } finally {
                        reading = false
                    }
                }
            } else if (uri != null)
                problem = "La vidéo a changé. Choisis à nouveau les sous-titres."
        }
    var follow by remember(media.id) { mutableStateOf(true) }
    var direct by remember(media.id, media.uri) { mutableStateOf(false) }
    val available =
        if (pcVideo) {
            val ui by model.app.nearby.ui.collectAsStateWithLifecycle()
            val item = ui.catalog.items[media.id.substringAfter("pc-").substringBefore('-')]
            ui.connected &&
                ui.catalog.policy.stream &&
                item?.playbackId == media.id &&
                item.castableFromPc
        } else false
    val multiple = player.mediaItemCount > 1
    LazyColumn(Modifier.weight(1f, false)) {
        item {
            StudioHelp("Choisis ta TV sur le même Wi-Fi privé de confiance.")
            if (available || direct)
                OptionSwitch(
                    "Du PC directement à la TV",
                    direct,
                    "Sur le PC, active « Autoriser la TV » pour ce téléphone dans Mes appareils.",
                ) {
                    direct = it
                }
            when {
                direct ->
                    StudioHelp(
                        "Le PC enverra uniquement cette vidéo en HTTP local, sans chiffrement. " +
                            "Le téléphone reste la télécommande. Fin de diffusion au changement de titre ou à la fin de la vidéo."
                    )
                media.uri?.startsWith("$NEARBY_SCHEME:") == true ->
                    StudioHelp(
                        "Ce téléphone relaiera le titre du PC vers la TV en HTTP local, sans chiffrement."
                    )
                media.onlineOnly || media.progressive ->
                    StudioHelp("La TV ouvrira directement le lien public du média.")
                else ->
                    StudioHelp(
                        "Le téléphone partage le titre en cours avec cette TV en HTTP local, sans chiffrement. " +
                            "Le partage s’arrête avec la diffusion."
                    )
            }
            if (discreet)
                StudioHelp(
                    "Mode discret actif. Kava masque le titre, mais le contenu reste visible sur la TV."
                )
            if (multiple && !direct)
                OptionSwitch(
                    "Continuer avec la file",
                    follow,
                    "Les titres seront transmis un par un.",
                ) {
                    follow = it
                }
            if (external != null)
                OptionSwitch(
                    "Inclure les sous-titres actifs",
                    captions,
                    "Le téléphone partagera le texte de ce titre en HTTP local, sans chiffrement.",
                ) {
                    captions = it
                }
            if (pcVideo) {
                when {
                    reading -> LinearProgressIndicator(Modifier.fillMaxWidth())
                    temporary != null ->
                        SheetAction(
                            Icons.Outlined.SubtitlesOff,
                            "Retirer les sous-titres",
                            countLabel(
                                requireNotNull(temporary).count,
                                "sous-titre prêt",
                                "sous-titres prêts",
                            ),
                        ) {
                            temporary = null
                        }
                    else ->
                        SheetAction(
                            Icons.Outlined.Subtitles,
                            "Choisir un SRT ou VTT pour la TV",
                            "Le téléphone partagera le texte de cette vidéo pour cette séance en HTTP non chiffré.",
                        ) {
                            problem = ""
                            choosingFor = media.id
                            runCatching { document.launch(arrayOf("*/*")) }
                                .onFailure {
                                    choosingFor = null
                                    problem = "Impossible d’ouvrir le sélecteur de fichiers."
                                }
                        }
                }
                if (problem.isNotEmpty()) StudioHelp(problem, warning = true)
            }
        }
        items(
            if (reading || choosingFor != null) emptyList() else status.devices,
            key = { it.route },
        ) { device ->
            SheetAction(Icons.Outlined.Tv, device.name, device.model) {
                cast.select(
                    device,
                    media,
                    multiple && follow && !direct,
                    temporary ?: external?.takeIf { captions }?.let { CastCaptions.Library(it) },
                    direct,
                )
            }
        }
        item {
            if (status.scanning && status.devices.isEmpty()) {
                LinearProgressIndicator(Modifier.fillMaxWidth().padding(vertical = 8.dp))
                StudioHelp("Recherche en cours… Vérifie que Google Cast est activé sur la TV.")
            }
            if (!status.scanning)
                SheetAction(Icons.Outlined.Refresh, "Rechercher à nouveau") { cast.show() }
        }
    }
}

@Composable
private fun ColumnScope.RelayChoice(cast: CastOutput, close: () -> Unit) {
    LazyColumn(Modifier.weight(1f, false)) {
        item {
            StudioHelp("La TV n’a pas pu ouvrir la vidéo directement depuis le PC.", warning = true)
            StudioHelp(
                "Sur un Wi-Fi privé de confiance, le téléphone peut relayer cette vidéo en HTTP local " +
                    "sans chiffrement. Garde le PC et le téléphone connectés."
            )
            SheetAction(
                Icons.Outlined.PhoneAndroid,
                "Passer par ce téléphone",
                "Diffuser uniquement cette vidéo.",
            ) {
                cast.useRelay()
            }
            SheetAction(Icons.Outlined.Close, "Annuler", "Garder la vidéo en pause.", Danger, close)
        }
    }
}

@Composable
private fun ColumnScope.ReceiverControls(
    cast: CastOutput,
    status: CastStatus,
    player: MediaController,
    close: () -> Unit,
) {
    val text =
        when (status.phase) {
            CastPhase.LOADING ->
                if (status.direct) "Demande de diffusion directe au PC…"
                else "Préparation de la diffusion…"
            CastPhase.BUFFERING -> "Mise en mémoire tampon…"
            CastPhase.PAUSED -> "En pause · arrêt du partage après 15 min"
            CastPhase.ENDED -> "Lecture terminée"
            CastPhase.RETURNING -> "Arrêt de la TV avant le retour au téléphone…"
            else -> "Lecture en cours"
        }
    StudioHelp(text)
    if (status.phase == CastPhase.RETURNING) {
        LinearProgressIndicator(Modifier.fillMaxWidth())
        return
    }
    LazyColumn(Modifier.weight(1f, false)) {
        item {
            if (status.phase != CastPhase.ENDED && status.phase != CastPhase.LOADING)
                StudioHelp(
                    when {
                        status.direct -> "Du PC directement à la TV"
                        status.fromPc -> "Depuis le PC, via ce téléphone"
                        status.shared -> "Partage temporaire depuis ce téléphone"
                        else -> "Lecture du lien public sur la TV"
                    }
                )
            StudioHelp("Utilise les commandes et la file du lecteur Kava pour piloter la TV.")
            if (status.phase != CastPhase.ENDED && status.phase != CastPhase.LOADING)
                SheetAction(
                    Icons.Outlined.PhoneAndroid,
                    "Revenir au téléphone",
                    "Conserver la position et la file de lecture.",
                ) {
                    cast.returnToPhone()
                    close()
                }
            SheetAction(
                Icons.Outlined.CastConnected,
                "Arrêter la diffusion",
                "Garder la lecture en pause.",
                Danger,
            ) {
                cast.stop()
                close()
            }
            status.volume?.let { volume ->
                var dragging by remember { mutableStateOf<Float?>(null) }
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    ActionIcon(
                        if (status.muted) Icons.AutoMirrored.Outlined.VolumeOff
                        else Icons.AutoMirrored.Outlined.VolumeUp,
                        if (status.muted) "Activer le son de la TV" else "Couper le son de la TV",
                    ) {
                        player.setDeviceMuted(!status.muted, 0)
                    }
                    Slider(
                        dragging ?: volume.toFloat(),
                        { dragging = it },
                        modifier =
                            Modifier.weight(1f).semantics {
                                contentDescription = "Volume de la TV"
                            },
                        valueRange = 0f..100f,
                        onValueChangeFinished = {
                            dragging?.let { player.setDeviceVolume(it.roundToInt(), 0) }
                            dragging = null
                        },
                    )
                    Text(
                        (dragging?.roundToInt() ?: volume).toString() + " %",
                        style = type(13),
                        color = Ink,
                    )
                }
            }
            if (status.subtitles.isNotEmpty()) {
                StudioHelp("Sous-titres sur la TV")
                SheetAction(
                    if (status.subtitles.none { it.enabled }) Icons.Outlined.Check
                    else Icons.Outlined.SubtitlesOff,
                    "Désactivés",
                ) {
                    cast.text(null)
                }
            }
        }
        items(status.subtitles, key = { it.id }) { track ->
            SheetAction(
                if (track.enabled) Icons.Outlined.Check else Icons.Outlined.Subtitles,
                track.name,
            ) {
                cast.text(track.id)
            }
        }
    }
}
