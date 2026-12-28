package com.kava.mobile

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import java.text.DateFormat
import java.util.Date

internal fun nearbyDate(millis: Long): String =
    if (millis > 0) DateFormat.getDateTimeInstance(DateFormat.SHORT, DateFormat.SHORT, java.util.Locale.FRENCH).format(Date(millis))
    else "Jamais"

internal fun nearbyCount(total: Int, one: String, many: String = "${one}s") =
    "$total " + if (total == 1) one else many

@Composable
internal fun NearbyCard(content: @Composable ColumnScope.() -> Unit) {
    Column(
        Modifier.fillMaxWidth().clip(Round).background(Sheet).border(1.dp, Rule, Round).padding(14.dp),
        verticalArrangement = Arrangement.spacedBy(7.dp),
        content = content
    )
}

@Composable
internal fun NearbyHint(text: String, warning: Boolean = false) {
    Text(text, color = if (warning) Danger else Muted, style = type(13, 600))
}

@Composable
internal fun NearbyToggle(
    title: String, checked: Boolean, enabled: Boolean = true, detail: String = "",
    changed: (Boolean) -> Unit,
) {
    Row(
        Modifier.fillMaxWidth().heightIn(min = 50.dp).clip(Round)
            .optionToggle(checked, enabled, changed).padding(vertical = 5.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Column(Modifier.weight(1f).padding(end = 10.dp)) {
            Text(title, style = type(14, 750), color = if (enabled) Ink else Muted)
            if (detail.isNotEmpty()) NearbyHint(detail)
        }
        Switch(checked = checked, onCheckedChange = null, enabled = enabled)
    }
}

@Composable
internal fun NearbyChoice(
    label: String, chosen: Boolean, enabled: Boolean = true, click: () -> Unit
) {
    FilterChip(
        selected = chosen, onClick = click, enabled = enabled,
        label = { Text(label, style = type(13, 750), maxLines = 1, overflow = TextOverflow.Ellipsis) },
        shape = Pill,
        colors = FilterChipDefaults.filterChipColors(
            selectedContainerColor = Green, selectedLabelColor = Cream,
            containerColor = Sheet, labelColor = Ink,
        ),
    )
}

@Composable
internal fun NearbyConfirm(
    title: String, description: String, label: String, dismiss: () -> Unit, action: () -> Unit
) {
    AlertDialog(
        onDismissRequest = dismiss, title = { Text(title) }, text = { Text(description) },
        confirmButton = { Button(onClick = { dismiss(); action() }) { Text(label) } },
        dismissButton = { TextButton(onClick = dismiss) { Text("Annuler") } }
    )
}

@Composable
internal fun NearbyNotice(text: String, warning: Boolean, close: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().background(if (warning) Color(0xffffeade) else Soft)
            .padding(start = 16.dp, end = 4.dp), verticalAlignment = Alignment.CenterVertically
    ) {
        key(text) {
            Text(
                text,
                Modifier.weight(1f).heightIn(max = 184.dp).verticalScroll(rememberScrollState())
                    .padding(vertical = 8.dp).semantics { liveRegion = LiveRegionMode.Polite },
                style = type(13, 650), color = if (warning) Danger else Ink,
            )
        }
        ActionIcon(Icons.Outlined.Close, "Masquer le message", onClick = close)
    }
}

@Composable
internal fun NearbyBar(
    title: String, detail: String = "", selectionCount: Int? = null, actions: @Composable RowScope.() -> Unit
) {
    Row(
        Modifier.fillMaxWidth().background(Sheet).padding(horizontal = 16.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f).padding(end = 8.dp)) {
            Text(
                title, style = type(14, 800), maxLines = 2, overflow = TextOverflow.Ellipsis,
                modifier = if (selectionCount == null) Modifier else Modifier.semantics {
                    liveRegion = LiveRegionMode.Polite
                    stateDescription = nearbyCount(selectionCount, "titre sélectionné", "titres sélectionnés")
                }
            )
            if (detail.isNotEmpty()) Text(
                detail, color = Muted, style = type(12, 600), maxLines = 2, overflow = TextOverflow.Ellipsis
            )
        }
        actions()
    }
}

@Composable
internal fun NearbyProgress(nearby: Nearby, ui: NearbyUi) {
    val active = ui.transfer
    when {
        active != null -> {
            NearbyBar(active.title, active.detail) {
                if (active.total > 0) Text(
                    "${(100.0 * active.done / active.total).toInt().coerceIn(0,100)} %",
                    style = type(13, 800), color = Green,
                )
                ActionIcon(Icons.Outlined.Pause, "Suspendre l’échange") { nearby.pause() }
            }
            if (active.total > 0) LinearProgressIndicator(
                progress = { (active.done.toFloat() / active.total).coerceIn(0f,1f) },
                modifier = Modifier.fillMaxWidth(),
            ) else LinearProgressIndicator(Modifier.fillMaxWidth())
        }
        ui.busy.isNotEmpty() -> {
            Text(ui.busy, Modifier.padding(horizontal = 16.dp, vertical = 6.dp), style = type(13, 700))
            LinearProgressIndicator(Modifier.fillMaxWidth())
        }
        ui.local.receiving.isNotEmpty() || ui.local.sending.isNotEmpty() -> {
            val inbound = ui.local.receiving.isNotEmpty()
            var cancel by remember { mutableStateOf(false) }
            NearbyBar(if (inbound) "Réception suspendue" else "Envoi suspendu") {
                TextButton(onClick = {
                    if (inbound) nearby.resumeReceive() else nearby.resumeSend()
                }) { Text("Reprendre") }
                ActionIcon(Icons.Outlined.Close, "Annuler cet échange") { cancel = true }
            }
            if (cancel) NearbyConfirm(
                "Annuler cet échange ?",
                "Les fichiers terminés restent disponibles. Les morceaux incomplets seront retirés.",
                "Annuler l’échange", { cancel = false }
            ) { if (inbound) nearby.cancelReceive() else nearby.cancelSend() }
        }
    }
}

internal fun NearbyBatch?.confirmReceipt(count: Int) =
    if (this != null && count in 1 until ids.size) "Recevoir $count sur ${ids.size}"
    else "Recevoir"

@Composable
internal fun NearbySummary(nearby: Nearby, plan: NearbyReview) {
    val budget = plan.budget
    AlertDialog(
        onDismissRequest = nearby::dismissReview,
        title = { Text("Recevoir sur ce téléphone") },
        text = {
            Column(
                modifier = Modifier.verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(7.dp)
            ) {
                Text(when (plan.selection.mode) {
                    NearbyMode.COPY -> "Fichiers uniquement"
                    NearbyMode.LINKS -> "Liens publics uniquement"
                    NearbyMode.BOTH -> "Fichiers et liens publics disponibles"
                }, style = type(16, 750))
                plan.singleTitle?.let { Text(it, style = type(14, 700)) }
                if (plan.selected.size in 1 until (plan.batch?.ids?.size ?: 0)) {
                    NearbyHint(
                        "Tu vas terminer cette réception. Pour les autres titres, il faudra un nouvel envoi depuis le PC.",
                        true,
                    )
                }
                Text(fileSize(budget.remaining), style = type(27, 850), color = Green)
                NearbyHint("À transférer · " + nearbyCount(budget.copies, "nouvelle copie", "nouvelles copies"))
                if (plan.duplicates > 0) Text("Déjà présents ou répétés · ${plan.duplicates}")
                if (plan.links > 0) Text("Pages publiques · ${plan.links}")
                if (plan.missing > 0) NearbyHint("Indisponibles · ${plan.missing}", true)
                if (plan.unsupported > 0) NearbyHint("Sans ce format · ${plan.unsupported}", true)
                if (plan.lists.isNotEmpty()) Text("Playlists · ${plan.lists.size}")
                HorizontalDivider(color = Rule)
                NearbyHint("Espace libre · ${fileSize(plan.available)}")
                if (budget.copies > 0)
                    NearbyHint("Pic avec fichier temporaire · ${fileSize(budget.peak)} + 32 Mo de marge")
                if (!budget.fits(plan.available))
                    NearbyHint("Espace insuffisant. Réduis la sélection ou choisis les liens seuls.", true)
                else if (plan.selected.isEmpty()) NearbyHint("Aucun titre disponible pour ce choix.", true)
            }
        },
        confirmButton = {
            Button(enabled = plan.possible, onClick = { nearby.accept() }) {
                Text(plan.batch.confirmReceipt(plan.selected.size))
            }
        },
        dismissButton = { TextButton(onClick = nearby::dismissReview) { Text("Revoir") } }
    )
}
