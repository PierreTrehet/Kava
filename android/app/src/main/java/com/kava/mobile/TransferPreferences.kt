package com.kava.mobile

import android.app.TimePickerDialog
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Intent
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import androidx.core.net.toUri
import androidx.lifecycle.compose.collectAsStateWithLifecycle

// Let accessibility services announce the row's name, hint and switch state
// together. The visual Switch itself has no second click action.
internal fun Modifier.optionToggle(
    checked: Boolean,
    enabled: Boolean = true,
    onChange: (Boolean) -> Unit,
): Modifier = toggleable(
    value = checked,
    enabled = enabled,
    role = Role.Switch,
    onValueChange = onChange,
)

@Composable
internal fun OptionSwitch(
    label: String,
    checked: Boolean,
    detail: String = "",
    onChange: (Boolean) -> Unit,
) {
    Row(
        Modifier.fillMaxWidth().heightIn(min = 56.dp).optionToggle(checked, onChange = onChange),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f).padding(end = 12.dp, top = 8.dp, bottom = 8.dp)) {
            Text(label, style = type(15, 700), color = Ink)
            if (detail.isNotBlank()) Text(detail, style = type(13), color = Muted)
        }
        Switch(checked, onCheckedChange = null)
    }
}

@Composable
internal fun TransferWindowSettings(model: KavaModel, options: Options) {
    val context = LocalContext.current
    val rule = options.window
    var show by remember { mutableStateOf(false) }
    val parts =
        listOfNotNull(
            if (rule.limited) clockLabel(rule.start) + " – " + clockLabel(rule.end)
            else "Toute la journée",
            if (rule.charging) "En charge" else null,
        )
    SheetAction(Icons.Outlined.Schedule, "Horaires et charge", parts.joinToString(" · ")) {
        show = true
    }
    if (!show) return
    var window by remember { mutableStateOf(rule) }
    var limited by remember { mutableStateOf(rule.limited) }
    fun pick(start: Boolean) {
        val minutes = if (start) window.start else window.end
        TimePickerDialog(
                context,
                { _, hour, minute ->
                    window =
                        if (start) window.copy(start = hour * 60 + minute)
                        else window.copy(end = hour * 60 + minute)
                },
                minutes / 60,
                minutes % 60,
                true,
            )
            .show()
    }
    KavaSheet({ show = false }) {
        SectionTitle("Conditions de transfert") {
            ActionIcon(Icons.Outlined.Close, "Fermer") { show = false }
        }
        Column(Modifier.verticalScroll(rememberScrollState())) {
            OptionSwitch("Pendant la charge uniquement", window.charging) {
                window = window.copy(charging = it)
            }
            OptionSwitch("Limiter les horaires", limited, "La plage peut passer minuit.") {
                limited = it
                if (limited && !window.limited) window = window.copy(start = 22 * 60, end = 6 * 60)
            }
            if (limited) {
                SheetAction(Icons.Outlined.AccessTime, "Début", clockLabel(window.start)) {
                    pick(true)
                }
                SheetAction(Icons.Outlined.AccessTime, "Fin", clockLabel(window.end)) {
                    pick(false)
                }
            }
            Text(
                "Ces règles s’appliquent aux transferts, y compris ceux en cours. Android peut différer la reprise. La lecture reste disponible selon le réseau choisi.",
                style = type(14),
                color = Muted,
            )
            MainButton(
                "Appliquer",
                Icons.Outlined.Check,
                enabled = !limited || window.limited,
                modifier = Modifier.fillMaxWidth().padding(top = 12.dp),
            ) {
                model.app.configure(
                    options.copy(window = if (limited) window else window.copy(start = 0, end = 0))
                )
                show = false
            }
        }
    }
}

@Composable
internal fun ProfileChoices(
    model: KavaModel,
    preview: Preview,
    lists: List<Playlist>,
    current: TransferProfile,
    apply: (TransferProfile) -> Unit,
) {
    val profiles by model.app.profiles.collectAsStateWithLifecycle()
    var visible by remember { mutableStateOf(false) }
    var showSave by remember { mutableStateOf(false) }
    var fallback by remember { mutableStateOf(true) }
    var error by remember { mutableStateOf("") }
    SheetAction(
        Icons.Outlined.Bookmarks,
        "Profils de transfert",
        if (profiles.isEmpty()) "Mémoriser ces réglages" else countLabel(profiles.size, "profil"),
    ) {
        visible = !visible
    }
    if (visible) {
        for (profile in profiles) Row(verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.weight(1f)) {
                SheetAction(
                    Icons.Outlined.Tune,
                    profile.name,
                    profile.kind.label +
                        " · " +
                        profile.quality.label +
                        " · " +
                        (if (profile.fallback) "Repli autorisé" else "Qualité stricte"),
                ) {
                    error = profile.problem(preview, lists)
                    if (error.isEmpty()) {
                        apply(profile)
                        visible = false
                    }
                }
            }
            ActionIcon(Icons.Outlined.DeleteOutline, "Supprimer le profil " + profile.name) {
                model.app.setProfiles(profiles - profile)
            }
        }
        if (error.isNotEmpty()) Text(error, style = type(13, 650), color = Danger)
        OptionSwitch(
            "Autoriser une autre qualité",
            fallback,
            "Le profil reste modifiable avant de lancer un transfert.",
        ) {
            fallback = it
        }
        TextAction("Enregistrer ces réglages", Icons.Outlined.Add) { showSave = true }
    }
    if (showSave)
        NameDialog("Enregistrer le profil", "", "Ex. Voyage léger", { showSave = false }) { raw ->
            val name = raw.playlistName()
            if (name.isNotBlank()) {
                val value = current.copy(name = name, fallback = fallback)
                model.app.setProfiles(profiles.filterNot { it.name.equals(name, true) } + value)
            }
            showSave = false
        }
}

@Composable
internal fun ErrorActions(model: KavaModel, step: String, reason: String) {
    var show by remember { mutableStateOf(false) }
    val cause = blocker(reason)
    val engine by model.app.updates.status.collectAsStateWithLifecycle()
    val report = diagnostic(step, reason, engine.version)
    val context = LocalContext.current
    TextAction(cause.label + " · Diagnostic", Icons.Outlined.Info) { show = true }
    if (show)
        AlertDialog(
            onDismissRequest = { show = false },
            title = { Text("Diagnostic local") },
            text = { Text(report + "\n\nAucun lien, chemin ou identifiant ne sera copié.") },
            confirmButton = {
                TextAction("Copier", Icons.Outlined.ContentCopy) {
                    context
                        .getSystemService(ClipboardManager::class.java)
                        .setPrimaryClip(ClipData.newPlainText("Diagnostic Kava", report))
                    show = false
                }
            },
            dismissButton = { TextAction("Fermer") { show = false } },
        )
}

@Composable
internal fun VersionInfo(model: KavaModel, engine: String) {
    var opened by remember { mutableStateOf(false) }
    val context = LocalContext.current
    SheetAction(
        Icons.Outlined.Info,
        "Versions et compatibilité",
        "Kava " + BuildConfig.VERSION_NAME + " · yt-dlp $engine",
    ) {
        opened = true
    }
    if (!opened) return
    KavaSheet({ opened = false }) {
        SectionTitle("Versions installées") { TextAction("Fermer") { opened = false } }
        Column(
            Modifier.verticalScroll(rememberScrollState()),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            ItemText(
                "Kava Android",
                BuildConfig.VERSION_NAME + " · code " + BuildConfig.VERSION_CODE,
            )
            ItemText("yt-dlp $engine", "Mise à jour indépendante depuis Réglages.")
            ItemText(
                "Outils intégrés " + BuildConfig.NATIVE_VERSION,
                "Les changements de Python, FFmpeg, FFprobe, QuickJS ou de l’application nécessitent un nouvel APK signé.",
            )
            ItemText(
                "Extension Chrome",
                "Le panneau se connecte à Kava sur Windows. Il n’est pas installé sur ce téléphone.",
            )
            SheetAction(
                Icons.Outlined.SystemUpdate,
                "Rechercher un APK sur GitHub",
                apkAdvice(android.os.Build.SUPPORTED_ABIS.toList()),
            ) {
                runCatching {
                        context.startActivity(
                            Intent(
                                Intent.ACTION_VIEW,
                                "https://github.com/PierreTrehet/Kava/releases".toUri(),
                            )
                        )
                    }
                    .onFailure { model.message("Aucun navigateur disponible.") }
            }
        }
    }
}
