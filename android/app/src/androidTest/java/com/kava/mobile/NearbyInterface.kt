package com.kava.mobile

import android.graphics.Bitmap
import android.os.Bundle
import android.os.SystemClock
import android.view.accessibility.AccessibilityNodeInfo
import androidx.test.core.app.ActivityScenario
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File

/**
 * Opt-in companion of NearbyInteropTest. Takes place after the real credentials
 * have been revoked. All interaction is limited to the isolated debug APK.
 */
internal class NearbyInterface(private val app: Kava) {
    private val automation = InstrumentationRegistry.getInstrumentation().uiAutomation

    private fun visit(node: AccessibilityNodeInfo, accept: (AccessibilityNodeInfo) -> Boolean): AccessibilityNodeInfo? {
        if (accept(node)) return node
        repeat(node.childCount) { position ->
            val child = node.getChild(position) ?: return@repeat
            visit(child, accept)?.let { return it }
        }
        return null
    }

    private fun wait(label: String, accept: (AccessibilityNodeInfo) -> Boolean): AccessibilityNodeInfo {
        repeat(100) {
            val root = automation.rootInActiveWindow
            if (root?.packageName == app.packageName) {
                visit(root) { it.isVisibleToUser && accept(it) }?.let { return it }
            }
            SystemClock.sleep(100)
        }
        error("Missing Android control in the lab: $label")
    }

    private fun label(text: String) = wait(text) { it.text?.toString() == text || it.contentDescription?.toString() == text }

    private fun tap(text: String) {
        var node = label(text)
        while (!node.isClickable) node = checkNotNull(node.parent)
        check(node.isEnabled && node.packageName == app.packageName)
        check(node.performAction(AccessibilityNodeInfo.ACTION_CLICK))
    }

    private fun query(input: String) {
        val field = wait("search") { it.isEditable }
        val args = Bundle().apply {
            putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, input)
        }
        check(field.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args))
    }

    private fun capture(name: String) {
        SystemClock.sleep(350)
        check(automation.rootInActiveWindow?.packageName == app.packageName)
        check(app.nearby.ui.value.page != NearbyPage.DEVICE)
        val bitmap = checkNotNull(automation.takeScreenshot())
        try {
            File(app.filesDir, "nearby-$name.png").outputStream().use {
                check(bitmap.compress(Bitmap.CompressFormat.PNG, 100, it))
            }
        } finally { bitmap.recycle() }
    }

    fun verify(catalog: NearbyCatalog, order: NearbyDifference, local: Media) {
        val nearby = app.nearby
        val before = nearby.ui.value
        val status = app.updates.status.value
        check(BuildConfig.DEBUG && File(app.filesDir, ".kava-nearby-synthetic").isFile)
        check(before.device == null && NearbyVault(app).load().isEmpty())
        val fake = NearbyDevice(
            "1".repeat(32), "PC de test", NearbyAddress("192.168.40.1", 48751),
            "2".repeat(64), "3".repeat(64), false,
        )
        val ids = listOf(catalog.shared.single { it.kind == Kind.VIDEO }.id,
            catalog.shared.first { !it.file && it.candidate != null }.id)
        val batch = NearbyBatch("4".repeat(32), "Sélection Chrome", "chrome", ids,
            emptyList(), null, "waiting", System.currentTimeMillis())
        try {
            app.updates.status.value = status.copy(automatic = false)
            nearby.ui.value = NearbyUi(
                visible = true, page = NearbyPage.PC, connected = false,
                devices = listOf(fake), device = fake, issues = listOf(order),
                catalog = catalog.copy(batches = listOf(batch)),
            )
            ActivityScenario.launch(MainActivity::class.java).use {
                label("5000 titres")
                capture("catalog")
                query("archive 4995")
                label("Archive 4995")
                tap("Tout cocher")
                label("Fichiers")
                capture("filtered")
                query("")
                tap("Sur ce téléphone")
                label("Seulement sur ce téléphone")
                capture("local")
                nearby.select(NearbyPage.RECEIVE)
                tap("Voir les titres")
                label("Les deux")
                tap("Fichiers")
                label("1 sur 2 avec ce choix")
                tap("Liens")
                label("Liens publics uniquement")
                tap("Les deux")
                capture("batch")
                nearby.select(NearbyPage.SYNC)
                tap("Comparer les 3 places différentes")
                label("Différences d’ordre")
                capture("order")
                tap("Fermer")
                nearby.open(listOf(local))
                tap("Liens")
                tap("Proposer")
                label("Envoyer à PC de test ?")
                capture("sending")
                tap("Annuler")
                nearby.close()
            }
        } finally {
            nearby.ui.value = before
            app.updates.status.value = status
        }
    }
}
