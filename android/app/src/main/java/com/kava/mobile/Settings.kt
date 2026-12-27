package com.kava.mobile

import android.content.Intent
import android.provider.Settings
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import java.text.DateFormat
import java.util.Date
import java.util.Locale

@Composable
fun Settings(model: KavaModel, options: Options, items: List<Media>) {
    val context = LocalContext.current
    val app = model.app
    val updates by app.updates.status.collectAsStateWithLifecycle()
    var folder by remember { mutableStateOf(false) }
    var checking by remember { mutableStateOf(false) }
    var version by remember { mutableStateOf("") }
    var restore by rememberSaveable { mutableStateOf(false) }
    var backup by rememberSaveable { mutableStateOf(false) }
    val archive by app.backups.status.collectAsStateWithLifecycle()
    val used = remember(items) { items.sumOf { it.size } }
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 18.dp)) {
        item { Header("Réglages") }
        item {
            Column(Modifier.padding(horizontal = 18.dp)) {
                SectionTitle("Format par défaut", Modifier.padding(top = 10.dp))
                KindSelector(options.kind) { app.configure(options.copy(kind = it)) }
                if (options.kind == Kind.AUDIO)
                    AudioSelector(options.audioExt) { app.configure(options.copy(audioExt = it)) }
                SectionTitle("Qualité par défaut")
                QualitySelector(options.kind, options.quality) {
                    app.configure(options.copy(quality = it))
                }
                Spacer(Modifier.height(10.dp))
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    modifier = Modifier.padding(vertical = 12.dp),
                ) {
                    Column(Modifier.weight(1f).padding(end = 10.dp)) {
                        Text("Réseaux non facturés uniquement", style = type(15, 750))
                        Text(
                            "Suspend les transferts et la lecture en ligne sur un réseau limité. L’analyse des liens reste disponible.",
                            style = type(13),
                            color = Muted,
                        )
                    }
                    Switch(
                        options.unmetered,
                        { enabled ->
                            app.configure(options.copy(unmetered = enabled))
                            app.updates.schedule()
                            app.streams.checkNetwork()
                            if (enabled && !app.transfers.permittedNetwork())
                                model.action { app.transfers.pauseAll(Transfers.NETWORK_PAUSE) }
                        },
                    )
                }
                SheetAction(
                    Icons.Outlined.NotificationsNone,
                    "Notifications",
                    "Progression et commandes du lecteur",
                ) {
                    context.startActivity(
                        Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                            .putExtra(Settings.EXTRA_APP_PACKAGE, app.packageName)
                    )
                }
                HorizontalDivider(Modifier.padding(vertical = 8.dp), color = Rule)
                InstagramAccount(model)
                HorizontalDivider(Modifier.padding(vertical = 8.dp), color = Rule)
                SectionTitle("Stockage")
                SheetAction(
                    Icons.Outlined.FolderOpen,
                    "Sous-dossier des prochains fichiers",
                    "${mediaPath(Kind.AUDIO, options.folder)}\n${mediaPath(Kind.VIDEO, options.folder)}",
                ) {
                    folder = true
                }
                SheetAction(
                    Icons.Outlined.Restore,
                    "Retrouver mes médias",
                    when (items.size) {
                        0 -> "Relier les dossiers Kava après une réinstallation"
                        1 -> "1 média dans la bibliothèque · ${fileSize(used)}"
                        else -> "${items.size} médias dans la bibliothèque · ${fileSize(used)}"
                    },
                ) {
                    restore = true
                }
                SheetAction(
                    Icons.Outlined.Save,
                    "Playlists et dossiers",
                    when {
                        archive.problem -> "Dernière sauvegarde impossible"
                        archive.enabled -> "Sauvegarde automatique · $backupPath"
                        else -> "Sauvegarder ou restaurer une copie locale"
                    },
                ) {
                    backup = true
                }
                HorizontalDivider(Modifier.padding(vertical = 8.dp), color = Rule)
                SectionTitle("Mises à jour de yt-dlp")
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f).padding(end = 10.dp)) {
                        Text("Mise à jour automatique", style = type(15, 750))
                        Text(
                            "Vérifie chaque jour la dernière version stable et installe les mises à jour signées sur les réseaux autorisés.",
                            style = type(13),
                            color = Muted,
                        )
                    }
                    Switch(updates.automatic, app.updates::automatic, enabled = !updates.checking)
                }
                SheetAction(
                    Icons.Outlined.SystemUpdateAlt,
                    if (updates.checking) "Recherche en cours…" else "Vérifier maintenant",
                    listOfNotNull(
                            "yt-dlp ${updates.version}",
                            updates.checked
                                .takeIf { it > 0 }
                                ?.let {
                                    "Vérifié le " +
                                        DateFormat.getDateTimeInstance(
                                                DateFormat.SHORT,
                                                DateFormat.SHORT,
                                                Locale.FRANCE,
                                            )
                                            .format(Date(it))
                                },
                            updates.message.takeIf { it.isNotBlank() },
                        )
                        .joinToString("\n"),
                ) {
                    if (!updates.checking) model.action { app.updates.check(manual = true) }
                }
                if (updates.version != BuildConfig.ENGINE_VERSION)
                    SheetAction(
                        Icons.Outlined.Restore,
                        "Rétablir la version intégrée",
                        "yt-dlp ${BuildConfig.ENGINE_VERSION} · Désactive les mises à jour automatiques.",
                    ) {
                        if (!updates.checking) app.updates.restore()
                    }
                HorizontalDivider(Modifier.padding(vertical = 8.dp), color = Rule)
                SectionTitle("À propos")
                Text("Kava ${BuildConfig.VERSION_NAME}  ·  Android", style = type(15, 750))
                Text(
                    "Le moteur intégré utilise yt-dlp et FFmpeg. Enregistre uniquement les médias que tu as le droit de télécharger.",
                    style = type(13),
                    color = Muted,
                    modifier = Modifier.padding(top = 6.dp),
                )
                SheetAction(
                    Icons.Outlined.BuildCircle,
                    if (checking) "Vérification…" else "Vérifier le moteur",
                    version.takeIf { it.startsWith("yt-dlp ${updates.version} ") }
                        ?: "yt-dlp ${updates.version}",
                ) {
                    if (!checking) {
                        checking = true
                        model.action {
                            try {
                                val result = app.engine.version()
                                version =
                                    if (result.isEmpty()) "Version inconnue"
                                    else "yt-dlp $result · Opérationnel"
                            } finally {
                                checking = false
                            }
                        }
                    }
                }
            }
        }
    }
    if (restore) RestoreFolders(model) { restore = false }
    if (backup)
        BackupSheet(
            model,
            {
                backup = false
                restore = true
            },
        ) {
            backup = false
        }
    if (folder)
        NameDialog(
            "Sous-dossier de Kava",
            options.folder,
            "Vide pour le dossier principal",
            { folder = false },
            true,
        ) {
            app.configure(options.copy(folder = safeName(it, 80)))
            folder = false
        }
}
