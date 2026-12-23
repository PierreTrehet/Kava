package com.kava.mobile

import android.content.Context
import android.content.Intent
import android.widget.Toast
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.OpenInNew
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.core.net.toUri
import androidx.lifecycle.compose.collectAsStateWithLifecycle

internal fun openYouTube(context: Context, id: String) {
    runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, youTubeWatch(id).toUri())) }
        .onFailure {
            Toast.makeText(
                    context,
                    "Aucune application ne peut ouvrir ce lien.",
                    Toast.LENGTH_SHORT,
                )
                .show()
        }
}

/** A verification request is not evidence the video is private. No retry loop or cookie access. */
@Composable
internal fun YouTubeVerificationCard(model: KavaModel, id: String) {
    val context = LocalContext.current
    val media by model.media.collectAsStateWithLifecycle()
    val local =
        remember(media, id) {
            media
                .filter { it.ready && !it.imported && Links.youTubeId(it.url) == id }
                .distinctBy { it.kind }
        }
    val info by
        produceState<YouTubeInfo?>(null, id) {
            value = publicYouTubeInfo(id, model.app.streams.cache.client)
        }
    Column(
        Modifier.padding(horizontal = 18.dp, vertical = 12.dp)
            .fillMaxWidth()
            .background(Soft, Round)
            .padding(start = 14.dp, end = 14.dp, top = 12.dp, bottom = 6.dp)
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Art(null, Modifier.size(60.dp), source = youTubeCoverUrl(id))
            Spacer(Modifier.width(12.dp))
            ItemText(
                info?.title ?: local.firstOrNull()?.title ?: "Vidéo YouTube",
                info?.author ?: local.firstOrNull()?.creator.orEmpty(),
                Modifier.weight(1f),
            )
            ActionIcon(Icons.Outlined.Close, "Fermer", onClick = model::dismissPreview)
        }
        Text(
            "YouTube demande une vérification pour la lecture directe dans Kava.",
            Modifier.padding(top = 12.dp),
            style = type(14, 750),
        )
        for (item in local) {
            TextAction(
                if (item.kind == Kind.AUDIO) "Écouter le fichier enregistré"
                else "Lire la vidéo enregistrée",
                Icons.Outlined.OfflinePin,
            ) {
                model.playFromLibrary(item)
            }
        }
        Text(
            "Tu peux regarder la vidéo ici avec le lecteur YouTube, écran allumé. Ce lecteur ne propose ni audio seul ni téléchargement.",
            Modifier.padding(top = 6.dp, bottom = 14.dp),
            style = type(13, 550),
            color = Muted,
        )
        MainButton(
            "Lire avec YouTube",
            Icons.Outlined.PlayCircle,
            modifier = Modifier.fillMaxWidth(),
        ) {
            model.player?.pause()
            context.startActivity(
                Intent(context, YouTubeActivity::class.java)
                    .putExtra(YouTubeActivity.VIDEO_ID, id)
                    .putExtra(Intent.EXTRA_TITLE, info?.title)
                    .putExtra(Intent.EXTRA_TEXT, info?.author)
            )
        }
        Row(
            Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            TextAction("Réessayer", Icons.Outlined.Refresh) { model.analyze() }
            if (labelWidth() >= 360.dp)
                TextAction("Ouvrir dans YouTube", Icons.AutoMirrored.Outlined.OpenInNew) {
                    openYouTube(context, id)
                }
            else
                ActionIcon(Icons.AutoMirrored.Outlined.OpenInNew, "Ouvrir dans YouTube") {
                    openYouTube(context, id)
                }
        }
    }
}
