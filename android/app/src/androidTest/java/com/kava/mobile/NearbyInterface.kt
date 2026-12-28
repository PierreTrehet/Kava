package com.kava.mobile

import android.graphics.Bitmap
import android.os.Bundle
import android.os.SystemClock
import android.view.accessibility.AccessibilityNodeInfo
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.ViewRootForTest
import androidx.compose.ui.semantics.ScrollAxisRange
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.test.core.app.ActivityScenario
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import java.net.ConnectException
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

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

    // Accessibility text alone can include ellipsized words. Check the actual Compose
    // layout and scroll to the end without assuming a separate Android scroll parent.
    private fun narrowNotice(scenario: ActivityScenario<MainActivity>, message: String) {
        val ready = CountDownLatch(1)
        lateinit var view: ViewRootForTest
        scenario.onActivity { activity ->
            activity.setContent {
                view = LocalView.current as ViewRootForTest
                val large = Density(LocalDensity.current.density, 1.6f)
                CompositionLocalProvider(LocalDensity provides large) {
                    Box(Modifier.safeDrawingPadding().width(240.dp).onGloballyPositioned { ready.countDown() }) {
                        NearbyNotice(message, true) {}
                    }
                }
            }
        }
        check(ready.await(5, TimeUnit.SECONDS))
        label(message)
        lateinit var range: ScrollAxisRange
        scenario.onActivity {
            val nodes = mutableListOf<SemanticsNode>()
            fun collect(node: SemanticsNode) {
                nodes.add(node)
                node.children.forEach(::collect)
            }
            collect(view.semanticsOwner.unmergedRootSemanticsNode)
            val text = nodes.single { node ->
                node.config.getOrNull(SemanticsProperties.Text)?.singleOrNull()?.text == message
            }
            val layouts = mutableListOf<TextLayoutResult>()
            check(text.config[SemanticsActions.GetTextLayoutResult].action?.invoke(layouts) == true)
            val layout = layouts.single()
            check(!layout.hasVisualOverflow && layout.getLineEnd(layout.lineCount - 1) == message.length)
            val scroll = nodes.single { SemanticsProperties.VerticalScrollAxisRange in it.config }
            range = scroll.config[SemanticsProperties.VerticalScrollAxisRange]
            check(range.maxValue() > 0f && range.value() == 0f)
            check(scroll.config[SemanticsActions.ScrollBy].action?.invoke(0f, range.maxValue()) == true)
        }
        val deadline = SystemClock.uptimeMillis() + 5_000
        while (range.value() < range.maxValue() && SystemClock.uptimeMillis() < deadline) SystemClock.sleep(40)
        check(range.value() == range.maxValue())
        label("Masquer le message")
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
            ActivityScenario.launch(MainActivity::class.java).use { scenario ->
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
                val failure = runCatching {
                    nearbyPairRequest(NearbyAddress("172.22.208.1", 48751), true) { throw ConnectException() }
                }.exceptionOrNull()
                check(failure is NearbyProblem)
                val message = requireNotNull(failure.message)
                nearby.ui.value = NearbyUi(visible = true, error = message)
                label(message)
                tap("Masquer le message")
                label("Associer mon PC")
                check(nearby.ui.value.error.isEmpty())
                nearby.close()
                narrowNotice(scenario, message)
            }
        } finally {
            nearby.ui.value = before
            app.updates.status.value = status
        }
    }
}
