package com.kava.mobile

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.DocumentsContract
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.DriveFileMove
import androidx.compose.material.icons.automirrored.outlined.OpenInNew
import androidx.compose.material.icons.automirrored.outlined.PlaylistAdd
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.core.net.toUri
import androidx.lifecycle.compose.collectAsStateWithLifecycle

fun openMedia(context: Context, media: Media, share: Boolean, model: KavaModel) {
    val uri = media.uri?.toUri() ?: return
    runCatching {
            val mime =
                context.contentResolver.getType(uri)
                    ?: if (media.kind == Kind.VIDEO) "video/*" else "audio/*"
            val intent =
                if (share)
                    Intent(Intent.ACTION_SEND).apply {
                        type = mime
                        putExtra(Intent.EXTRA_STREAM, uri)
                        clipData = ClipData.newUri(context.contentResolver, media.title, uri)
                    }
                else Intent(Intent.ACTION_VIEW).setDataAndType(uri, mime)
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            context.startActivity(
                Intent.createChooser(intent, if (share) "Partager le fichier" else "Ouvrir avec")
            )
        }
        .onFailure { model.message("Impossible d’ouvrir ce fichier avec une autre application.") }
}

private enum class Action {
    MENU,
    LISTS,
    NEW_LIST,
    MOVE,
    CANCEL,
    ERASE,
    CARD,
    REMOVE_COPY,
    FORGET,
    SOURCE,
    REPAIR,
    EDIT,
    RELINK,
    CLIP,
}

@Composable
private fun PlayActions(model: KavaModel, media: Media, close: () -> Unit) {
    if (!media.playable) return
    SheetAction(Icons.Outlined.PlayCircle, "Lire maintenant") {
        close()
        model.playFromLibrary(media)
    }
    if (model.player?.currentMediaItem?.mediaId != media.id) {
        SheetAction(Icons.Outlined.QueuePlayNext, "Lire ensuite") {
            close()
            model.enqueuePlayback(media, next = true)
        }
        SheetAction(Icons.Outlined.AddToQueue, "Ajouter à la file de lecture") {
            close()
            model.enqueuePlayback(media, next = false)
        }
    }
}

@Composable
fun MediaMenu(model: KavaModel, media: Media, lists: List<Playlist>, members: List<Member>) {
    val context = LocalContext.current
    val close = { model.menu = null }
    if (media.fromPc) {
        val ui by model.app.nearby.ui.collectAsStateWithLifecycle()
        if (!ui.canPlayPc(media.id)) {
            LaunchedEffect(media.id) { close() }
            return
        }
    }
    var action by rememberSaveable(media.id) {
        mutableStateOf(if (!media.fromPc && model.showPlaylistChoices) Action.LISTS else Action.MENU)
    }
    LaunchedEffect(media.id) { model.showPlaylistChoices = false }
    when (action) {
        Action.MENU ->
            KavaSheet(close) {
                Column(Modifier.verticalScroll(rememberScrollState())) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        modifier = Modifier.padding(bottom = 12.dp),
                    ) {
                        Art(media, Modifier.size(64.dp))
                        Spacer(Modifier.width(12.dp))
                        ItemText(media.title, media.detail, Modifier.weight(1f))
                    }
                    if (media.availableLocally) {
                        val location =
                            if (media.imported) media.folder
                            else mediaPath(media.kind, media.folder)
                        Text(
                            listOf(location, media.fileName)
                                .filter { it.isNotBlank() }
                                .joinToString(" "),
                            style = type(12, 650),
                            color = Muted,
                        )
                        if (media.size > 0)
                            Text(fileSize(media.size), style = type(12), color = Muted)
                    } else if (media.error.isNotEmpty()) {
                        Text(media.error, style = type(13), color = Danger)
                        if (media.phase == Phase.ERROR) ErrorActions(model, "Transfert", media.error)
                    }
                    HorizontalDivider(Modifier.padding(top = 12.dp, bottom = 4.dp), color = Rule)
                    if (media.fromPc) {
                        Text(if (media.onlineOnly) "Lien du PC · Lecture en ligne" else "Lecture depuis le PC · Sans copie", color = Green, style = type(14, 700))
                        PlayActions(model, media, close)
                        if (media.position > 0) SheetAction(Icons.Outlined.Replay, "Repartir du début") {
                            close()
                            model.playAt(media, 0L)
                        }
                        return@Column
                    }
                    if (media.inLibrary) {
                        if (media.uri != null && media.ready && media.missing)
                            SheetAction(Icons.Outlined.Link, "Relier le fichier", "Comparer la copie retrouvée") {
                                action = Action.RELINK
                            }
                        SheetAction(Icons.Outlined.EditNote, "Modifier la fiche", "Titre, artiste, couverture et étiquettes") {
                            action = Action.EDIT
                        }
                        SheetAction(Icons.Outlined.Info, "Origine et détails", if (media.onlineOnly) "En ligne" else media.source) {
                            action = Action.SOURCE
                        }
                        if (media.onlineOnly && media.ready) {
                            val notify = rememberNotificationRequest()
                            SheetAction(Icons.Outlined.DownloadForOffline, "Conserver hors connexion", mediaPath(media.kind, media.folder)) {
                                notify()
                                close()
                                model.keepOffline(media.id)
                            }
                        }
                        PlayActions(model, media, close)
                        SheetAction(
                            if (media.favorite) Icons.Outlined.Favorite
                            else Icons.Outlined.FavoriteBorder,
                            if (media.favorite) "Retirer des favoris" else "Ajouter aux favoris",
                        ) {
                            model.favorite(media)
                            close()
                        }
                        SheetAction(Icons.Outlined.CheckCircleOutline,
                            if (media.finished) "Marqué comme terminé" else "Marquer terminé") {
                            close()
                            model.finish(media, true)
                        }
                        SheetAction(Icons.Outlined.Replay, "Repartir du début") {
                            close()
                            model.finish(media, false)
                        }
                        if (media.position > 0 || media.resumeHidden) SheetAction(Icons.Outlined.VisibilityOff,
                            if (media.resumeHidden) "Afficher dans Reprendre" else "Masquer de Reprendre", "Conserver la position") {
                            close()
                            model.hideResume(media)
                        }
                        SheetAction(
                            Icons.AutoMirrored.Outlined.PlaylistAdd,
                            "Gérer les playlists",
                        ) {
                            action = Action.LISTS
                        }
                        if (!media.imported && media.availableLocally)
                            SheetAction(
                                Icons.AutoMirrored.Outlined.DriveFileMove,
                                "Déplacer le fichier",
                            ) {
                                action = Action.MOVE
                            }
                        if (media.availableLocally || media.onlineOnly)
                            SheetAction(Icons.Outlined.Devices, "Envoyer au PC") {
                                close()
                                model.app.nearby.open(listOf(media))
                            }
                        if (media.availableLocally) SheetAction(Icons.Outlined.ContentCut, "Partager une copie", "Choisir un extrait court ou allégé") {
                            action = Action.CLIP
                        }
                        if (media.availableLocally) SheetAction(Icons.Outlined.Share, "Partager le fichier") {
                            close()
                            openMedia(context, media, true, model)
                        }
                        if (media.availableLocally) SheetAction(Icons.AutoMirrored.Outlined.OpenInNew, "Ouvrir avec…") {
                            close()
                            openMedia(context, media, false, model)
                        }
                    }
                    if (!media.ready && media.phase != Phase.SAVING) {
                        if (
                            !media.savedLink && media.progressive && model.player?.currentMediaItem?.mediaId != media.id
                        ) {
                            SheetAction(Icons.Outlined.PlayCircle, "Lire maintenant") {
                                close()
                                model.watchTransfer(media)
                            }
                        }
                        if (media.phase == Phase.QUEUED || media.phase == Phase.PAUSED && media.scheduled) {
                            SheetAction(Icons.Outlined.VerticalAlignTop, "En priorité", "Au prochain transfert disponible") {
                                close()
                                model.action { model.transfers.move(media.id) }
                            }
                            Row {
                                TextAction("Monter", Icons.Outlined.ArrowUpward) {
                                    model.action { model.transfers.move(media.id, -1) }
                                }
                                TextAction("Descendre", Icons.Outlined.ArrowDownward) {
                                    model.action { model.transfers.move(media.id, 1) }
                                }
                            }
                            if (media.phase == Phase.PAUSED) SheetAction(Icons.Outlined.EventBusy, "Ne plus reprendre automatiquement") {
                                close()
                                model.action { model.app.catalog.unschedule(media.id) }
                            }
                        }
                        if (media.active)
                            SheetAction(Icons.Outlined.Pause, "Mettre en pause") {
                                close()
                                model.action { model.transfers.pause(media.id) }
                            }
                        else
                            SheetAction(
                                Icons.Outlined.Refresh,
                                if (media.phase == Phase.ERROR) "Réessayer" else "Reprendre",
                            ) {
                                close()
                                model.action { model.transfers.resume(listOf(media.id)) }
                            }
                        if (media.phase in setOf(Phase.ERROR, Phase.PAUSED))
                            SheetAction(Icons.Outlined.Tune, "Réessayer avec une autre qualité",
                                "Conserver le dossier et les playlists") {
                                close()
                                model.retryWithQuality(media)
                            }
                        SheetAction(Icons.Outlined.Link, "Analyser à nouveau") {
                            close()
                            model.shared(media.url, refresh = true)
                        }
                    }
                    val stable = remember(media.url) { Links.stable(media.url) }
                    if (stable != null)
                        SheetAction(Icons.Outlined.ContentCopy, "Copier le lien source") {
                            context
                                .getSystemService(ClipboardManager::class.java)
                                ?.setPrimaryClip(ClipData.newPlainText("Kava", stable))
                            close()
                        }
                    if (!media.imported && (media.ready || media.savedLink && media.phase == Phase.ERROR)) {
                        SheetAction(Icons.Outlined.Edit, if (stable != null) "Réparer le lien" else "Associer un lien") {
                            action = Action.REPAIR
                        }
                    }
                    if (media.ready) {
                        if (media.availableLocally && stable != null) {
                            SheetAction(Icons.Outlined.LinkOff, "Oublier le lien", "Conserver la copie locale") {
                                action = Action.FORGET
                            }
                            if (!media.imported && media.savedLink)
                                SheetAction(Icons.Outlined.CloudQueue, "Retirer la copie locale",
                                    "Garder la fiche en ligne", Danger) { action = Action.REMOVE_COPY }
                        }
                        SheetAction(Icons.Outlined.RemoveCircleOutline, "Retirer la fiche",
                            if (media.uri != null) "Garder le fichier et retirer le classement" else "Retirer le lien et son classement",
                            Danger) { action = Action.CARD }
                        if (media.availableLocally)
                            SheetAction(
                                Icons.Outlined.DeleteOutline,
                                "Supprimer le fichier",
                                color = Danger,
                            ) { action = Action.ERASE }
                    } else if (media.phase != Phase.SAVING) {
                        SheetAction(Icons.Outlined.Cancel, "Annuler le transfert", color = Danger) {
                            action = Action.CANCEL
                        }
                    }
                }
            }
        Action.CLIP -> ClipSheet(model, media, null, close)
        Action.LISTS ->
            KavaSheet(close) {
                Column(Modifier.verticalScroll(rememberScrollState())) {
                    SectionTitle("Playlists") { TextAction("Terminé", onClick = close) }
                    SheetAction(Icons.Outlined.Add, "Nouvelle playlist") {
                        action = Action.NEW_LIST
                    }
                    lists.filter { it.rule.isBlank() }.forEach { list ->
                        val present =
                            members.any { it.playlistId == list.id && it.mediaId == media.id }
                        SheetAction(
                            if (present) Icons.Outlined.CheckBox
                            else Icons.Outlined.CheckBoxOutlineBlank,
                            list.name,
                        ) {
                            model.toggleMember(list, media, present)
                        }
                    }
                }
            }
        Action.NEW_LIST ->
            NameDialog("Nouvelle playlist", "", "Nom de la playlist", { action = Action.LISTS }) {
                model.playlist(it, items = listOf(media))
                close()
            }
        Action.MOVE ->
            NameDialog(
                "Sous-dossier de Kava",
                media.folder,
                "Vide pour le dossier principal",
                close,
                true,
            ) {
                close()
                model.action {
                    model.app.files.move(media, it)
                    model.message("Déplacé dans ${mediaPath(media.kind, it)}")
                }
            }
        Action.CANCEL ->
            Confirm(
                "Annuler le transfert ?",
                "La partie déjà reçue de « ${media.title} » sera effacée.",
                "Arrêter et effacer",
                close,
            ) {
                close()
                model.cancelTransfer(media)
            }
        Action.EDIT -> MetadataEditor(model, listOf(media), close)
        Action.RELINK -> RelinkDocument(model, media, close)
        Action.SOURCE -> SourceDetails(model, media, lists, members) { action = Action.MENU }
        Action.REPAIR -> RepairLink(model, media, close)
        Action.FORGET -> Confirm("Oublier le lien ?", "La copie, les favoris et les playlists seront conservés. Le lien ne pourra plus être réutilisé.",
            "Oublier", close) { model.replaceLink(media, null); close() }
        Action.REMOVE_COPY -> Confirm("Retirer la copie locale ?",
            "Le fichier sera supprimé du téléphone. Si le lien expire, ce titre deviendra inaccessible. Les playlists et la reprise seront conservées.",
            "Retirer la copie", close) { model.removeOfflineCopy(media); close() }
        Action.CARD -> Confirm("Retirer la fiche ?",
            "Le titre quittera ta bibliothèque et toutes ses playlists. Ses repères et sa reprise seront perdus. Les fichiers locaux restent en place.",
            "Retirer", close) { model.forgetCard(media); close() }
        Action.ERASE -> DeleteMedia(model, remember(media.id) { media }, close)
    }
}

@Composable
private fun DeleteMedia(model: KavaModel, media: Media, close: () -> Unit) {
    var selected by rememberSaveable(media.id) { mutableStateOf<Uri?>(null) }
    val picker =
        rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) { result
            ->
            val uri = result.data?.data
            if (result.resultCode == android.app.Activity.RESULT_OK && uri != null) selected = uri
            else close()
        }
    if (selected == null && model.app.files.needsWriteAccess(media)) {
        AlertDialog(
            onDismissRequest = close,
            title = { Text("Autoriser la suppression") },
            text = {
                Text(
                    "Sélectionne « ${media.fileName} » dans son dossier d’origine pour donner accès à ce fichier. Tu pourras ensuite confirmer sa suppression."
                )
            },
            confirmButton = {
                MainButton("Choisir le fichier") {
                    picker.launch(
                        Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                            addCategory(Intent.CATEGORY_OPENABLE)
                            type = if (media.kind == Kind.AUDIO) "audio/*" else "video/*"
                            addFlags(
                                Intent.FLAG_GRANT_READ_URI_PERMISSION or
                                    Intent.FLAG_GRANT_WRITE_URI_PERMISSION
                            )
                            putExtra(DocumentsContract.EXTRA_INITIAL_URI, media.uri?.toUri())
                        }
                    )
                }
            },
            dismissButton = { TextAction("Annuler", onClick = close) },
        )
        return
    }
    val folder = if (media.imported) media.folder else mediaPath(media.kind, media.folder)
    val location = if (folder.isBlank()) "son dossier d’origine" else "« ${folder.trimEnd('/')} »"
    Confirm(
        "Supprimer le fichier ?",
        "« ${media.fileName} » sera supprimé de $location, de ta bibliothèque et de tes playlists. Cette action peut être définitive.",
        "Supprimer",
        close,
    ) {
        close()
        model.remove(media, selected)
    }
}
