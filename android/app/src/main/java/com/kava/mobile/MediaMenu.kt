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
}

@Composable
fun MediaMenu(model: KavaModel, media: Media, lists: List<Playlist>, members: List<Member>) {
    val context = LocalContext.current
    val close = { model.menu = null }
    var action by rememberSaveable(media.id) { mutableStateOf(Action.MENU) }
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
                    if (media.ready) {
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
                    }
                    HorizontalDivider(Modifier.padding(top = 12.dp, bottom = 4.dp), color = Rule)
                    if (media.ready) {
                        SheetAction(Icons.Outlined.PlayCircle, "Lire maintenant") {
                            close()
                            model.playFromLibrary(media)
                        }
                        if (model.player?.currentMediaItem?.mediaId != media.id) {
                            SheetAction(Icons.Outlined.QueuePlayNext, "Lire ensuite") {
                                close()
                                model.enqueuePlayback(media, next = true)
                            }
                            SheetAction(Icons.Outlined.AddToQueue, "Ajouter à la file") {
                                close()
                                model.enqueuePlayback(media, next = false)
                            }
                        }
                        SheetAction(
                            if (media.favorite) Icons.Outlined.Favorite
                            else Icons.Outlined.FavoriteBorder,
                            if (media.favorite) "Retirer des favoris" else "Ajouter aux favoris",
                        ) {
                            model.favorite(media)
                            close()
                        }
                        SheetAction(
                            Icons.AutoMirrored.Outlined.PlaylistAdd,
                            "Gérer les playlists",
                        ) {
                            action = Action.LISTS
                        }
                        if (!media.imported)
                            SheetAction(
                                Icons.AutoMirrored.Outlined.DriveFileMove,
                                "Déplacer le fichier",
                            ) {
                                action = Action.MOVE
                            }
                        SheetAction(Icons.Outlined.Share, "Partager le fichier") {
                            close()
                            openMedia(context, media, true, model)
                        }
                        SheetAction(Icons.AutoMirrored.Outlined.OpenInNew, "Ouvrir avec…") {
                            close()
                            openMedia(context, media, false, model)
                        }
                    } else if (media.phase != Phase.SAVING) {
                        if (
                            media.progressive && model.player?.currentMediaItem?.mediaId != media.id
                        ) {
                            SheetAction(Icons.Outlined.PlayCircle, "Lire maintenant") {
                                close()
                                model.watchTransfer(media)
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
                        SheetAction(Icons.Outlined.Link, "Analyser à nouveau") {
                            close()
                            model.shared(media.url, refresh = true)
                        }
                    }
                    if (media.url.isNotEmpty())
                        SheetAction(Icons.Outlined.ContentCopy, "Copier le lien source") {
                            context
                                .getSystemService(ClipboardManager::class.java)
                                ?.setPrimaryClip(ClipData.newPlainText("Kava", media.url))
                            close()
                        }
                    if (media.ready) {
                        SheetAction(
                            Icons.Outlined.DeleteOutline,
                            "Supprimer le fichier",
                            color = Danger,
                        ) {
                            action = Action.ERASE
                        }
                    } else if (media.phase != Phase.SAVING) {
                        SheetAction(Icons.Outlined.Cancel, "Annuler le transfert", color = Danger) {
                            action = Action.CANCEL
                        }
                    }
                }
            }
        Action.LISTS ->
            KavaSheet(close) {
                Column(Modifier.verticalScroll(rememberScrollState())) {
                    SectionTitle("Playlists") { TextAction("Terminé", onClick = close) }
                    SheetAction(Icons.Outlined.Add, "Nouvelle playlist") {
                        action = Action.NEW_LIST
                    }
                    lists.forEach { list ->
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
