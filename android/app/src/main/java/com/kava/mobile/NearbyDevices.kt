package com.kava.mobile

import android.Manifest
import android.content.pm.PackageManager
import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import com.google.zxing.DecodeHintType
import com.journeyapps.barcodescanner.ScanContract
import com.journeyapps.barcodescanner.ScanOptions
import kotlinx.coroutines.delay

@Composable
internal fun NearbyCompareCode(nearby: Nearby, pending: NearbyPending, busy: Boolean) {
    var left by remember(pending) { mutableLongStateOf(0L) }
    LaunchedEffect(pending) {
        do {
            left = ((pending.expires - System.currentTimeMillis()) / 1000L).coerceAtLeast(0)
            if (left > 0) delay(1_000L)
        } while (left > 0)
    }
    AlertDialog(
        onDismissRequest = nearby::cancelPair,
        title = { Text("Vérifier le PC") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Text(pending.phone.name, style = type(16, 750))
                Text(
                    pending.comparison.chunked(4).joinToString(" "),
                    style = type(30, 850), color = Green
                )
                when {
                    left == 0L -> NearbyHint("Invitation expirée. Renouvelle le QR sur le PC.", true)
                    busy -> {
                        LinearProgressIndicator(Modifier.fillMaxWidth())
                        NearbyHint("Accepte la demande sur le PC. Il reste $left s.")
                    }
                    else -> NearbyHint(
                        "Les deux appareils doivent afficher ce code. Vérifie-le avant d’accepter ici et sur Windows."
                    )
                }
            }
        },
        confirmButton = {
            Button(onClick = nearby::confirm, enabled = !busy && left > 0) { Text("Même code") }
        },
        dismissButton = { TextButton(onClick = nearby::cancelPair) { Text("Annuler") } }
    )
}

@Composable
private fun NearbyPair(nearby: Nearby, ui: NearbyUi) {
    val context = LocalContext.current
    val focus = LocalFocusManager.current
    var manual by remember { mutableStateOf(false) }
    var denied by remember { mutableStateOf(false) }
    var name by remember { mutableStateOf(Build.MODEL.take(48)) }
    var save by remember { mutableStateOf(true) }
    // Deliberately not saveable. One-time credentials do not belong in saved state.
    var address by remember { mutableStateOf("") }
    var pin by remember { mutableStateOf("") }
    var code by remember { mutableStateOf("") }
    val scanner = rememberLauncherForActivityResult(ScanContract()) { result ->
        result.contents?.let { nearby.request(it, name, save) }
    }
    fun scan() {
        focus.clearFocus()
        denied = false
        scanner.launch(
            ScanOptions().setDesiredBarcodeFormats(ScanOptions.QR_CODE)
                .addExtra(DecodeHintType.TRY_HARDER.name, true)
                .setOrientationLocked(false)
                .setPrompt("Cadre le QR affiché par Kava sur le PC")
                .setBeepEnabled(false).setBarcodeImageEnabled(false)
        )
    }
    val camera = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { ok ->
        if (ok) scan() else { denied = true; manual = true }
    }
    NearbyCard {
        SectionTitle(if (ui.device == null) "Associer mon PC" else "Ajouter un PC")
        NearbyHint(
            "Sur le PC, ouvre Kava → Mes appareils et affiche un QR. Relie les deux appareils au même réseau privé."
        )
        OutlinedTextField(
            value = name, onValueChange = { name = it.take(48) }, singleLine = true,
            label = { Text("Nom du téléphone affiché sur le PC") }, modifier = Modifier.fillMaxWidth(),
        )
        NearbyToggle(
            "Mémoriser cette liaison", save,
            detail = if (save) "Retrouver le PC sur le Wi-Fi et garder le dernier catalogue."
                else "Autoriser seulement cette session."
        ) { save = it }
        MainButton(
            "Scanner le QR du PC", Icons.Outlined.QrCodeScanner,
            enabled = !ui.working, modifier = Modifier.fillMaxWidth(),
        ) {
            val permission = Manifest.permission.CAMERA
            if (ContextCompat.checkSelfPermission(context, permission) == PackageManager.PERMISSION_GRANTED)
                scan()
            else camera.launch(permission)
        }
        TextButton(onClick = { manual = !manual }) {
            Text(if (manual) "Masquer la saisie" else "Saisir les codes sans caméra")
        }
        if (manual) {
            if (denied) NearbyHint("Caméra non autorisée. La saisie fonctionne sans caméra.")
            NearbyHint("Sur le PC, choisis la saisie manuelle sous le QR.")
            NearbyAddressField(address) { address = it }
            OutlinedTextField(
                value = pin,
                onValueChange = { pin = it.filterNot(Char::isWhitespace).uppercase().take(24) },
                label = { Text("Empreinte du PC · 24 caractères") },
                keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Characters),
                modifier = Modifier.fillMaxWidth(), singleLine = true,
            )
            OutlinedTextField(
                value = code,
                onValueChange = { code = it.filter(Char::isDigit).take(8) },
                label = { Text("Code unique · 8 chiffres") },
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                modifier = Modifier.fillMaxWidth(), singleLine = true,
            )
            Button(
                onClick = {
                    focus.clearFocus()
                    nearby.manual(address, pin, code, name, save)
                    code = ""
                },
                enabled = !ui.working && address.contains(':') && pin.length == 24 && code.length == 8,
                modifier = Modifier.fillMaxWidth(),
            ) { Text("Vérifier les codes") }
        }
    }
}

@Composable
private fun NearbyAddressField(address: String, onChange: (String) -> Unit) {
    OutlinedTextField(
        value = address, onValueChange = { onChange(it.trim().take(21)) },
        label = { Text("Adresse et port") }, placeholder = { Text("192.168.1.20:43170") },
        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Ascii),
        modifier = Modifier.fillMaxWidth(), singleLine = true,
    )
}

@Composable
private fun NearbyCurrentDevice(nearby: Nearby, ui: NearbyUi, device: NearbyDevice) {
    var forget by remember(device.id) { mutableStateOf(false) }
    var edit by remember(device.id) { mutableStateOf(false) }
    var address by remember(device.address) { mutableStateOf(device.address.toString()) }
    val prefs = ui.local.prefs
    NearbyCard {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Icon(Icons.Outlined.Computer, null, tint = Green)
            Spacer(Modifier.width(10.dp))
            ItemText(
                device.name, if (ui.connected) "Connecté · ${device.address}" else "Hors ligne · ${device.address}",
                Modifier.weight(1f)
            )
        }
        NearbyHint("Identité · " + device.pin.take(24).uppercase().chunked(4).joinToString(" "))
        NearbyHint("Dernier catalogue · ${nearbyDate(ui.checkedAt.takeIf { it > 0 } ?: ui.catalog.updated)}")
        if (device.remember) NearbyToggle(
            "Reconnexion automatique", prefs.reconnect, !ui.working,
            "Quand Kava est ouvert, vérifier les envois et le suivi sur le réseau local."
        ) { nearby.preferences(prefs.copy(reconnect = it)) }
        else NearbyHint("Association temporaire. Les copies reçues resteront dans la bibliothèque.")
        if (edit) NearbyAddressField(address) { address = it }
        Button(
            onClick = { nearby.reconnect(address.takeIf { edit }) },
            enabled = !ui.working, modifier = Modifier.fillMaxWidth(),
        ) { Text(if (ui.connected && !edit) "Actualiser" else "Se reconnecter") }
        TextButton(onClick = { edit = !edit }, enabled = !ui.working) {
            Text(if (edit) "Utiliser l’adresse enregistrée" else "L’adresse du PC a changé")
        }
        TextButton(onClick = { forget = true }, enabled = !ui.working) {
            Text("Oublier ce PC", color = Danger)
        }
    }
    if (forget) NearbyConfirm(
        "Oublier ${device.name} ?",
        "Les autorisations, le catalogue hors ligne et les échanges incomplets de ce PC seront retirés. Les copies terminées et les playlists resteront sur le téléphone.",
        "Oublier", { forget = false }
    ) { nearby.forget() }
}

@Composable
internal fun NearbyDevices(nearby: Nearby, ui: NearbyUi) {
    var reset by remember { mutableStateOf(false) }
    var add by remember(ui.device?.id) { mutableStateOf(false) }
    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp)
    ) {
        if (!ui.accessible) {
            NearbyCard {
                SectionTitle("Identités locales inaccessibles")
                NearbyHint("Réinitialise les accès sur ce téléphone, puis associe de nouveau le PC.")
                TextButton(onClick = { reset = true }) { Text("Réinitialiser les accès", color = Danger) }
            }
        } else {
            ui.device?.let { current ->
                NearbyCurrentDevice(nearby, ui, current)
                for (other in ui.devices.filterNot { it.id == current.id }) {
                    OutlinedButton(
                        enabled = !ui.working,
                        onClick = { nearby.choose(other) }, modifier = Modifier.fillMaxWidth()
                    ) { Text("Ouvrir ${other.name} · ${other.address}") }
                }
                if (!add) OutlinedButton(onClick = { add = true }, modifier = Modifier.fillMaxWidth()) {
                    Text("Associer un autre PC")
                }
            }
            if (ui.device == null || add) NearbyPair(nearby, ui)
        }
        NearbyCard {
            Text("Réseau privé", style = type(16, 800))
            NearbyHint("Les échanges sont chiffrés entre les deux appareils. Aucun compte Kava ni accès Internet nécessaire.")
            NearbyHint("Si le PC reste introuvable, laisse Kava ouvert sur Windows, vérifie le pare-feu et évite les réseaux invités qui isolent les appareils.")
            NearbyHint("Les médias copiés peuvent contenir leurs propres métadonnées. Seuls les éléments sélectionnés sont proposés.")
        }
    }
    if (reset) NearbyConfirm(
        "Réinitialiser les liaisons ?", "Les accès et les échanges incomplets de tous les PC seront effacés sur ce téléphone. Retire aussi ce téléphone sur chaque PC.",
        "Réinitialiser", { reset = false }
    ) { nearby.reset() }
}
