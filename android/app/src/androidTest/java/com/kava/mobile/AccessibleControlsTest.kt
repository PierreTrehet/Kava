package com.kava.mobile

import android.os.Build
import android.os.SystemClock
import android.view.accessibility.AccessibilityNodeInfo
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.test.core.app.ActivityScenario
import androidx.test.platform.app.InstrumentationRegistry
import java.util.concurrent.atomic.AtomicInteger
import org.junit.Assert.*
import org.junit.Test

/** Verify the platform accessibility tree, without changing real preferences. */
class AccessibleControlsTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()

    private fun controls(node: AccessibilityNodeInfo): List<AccessibilityNodeInfo> = buildList {
        if (node.isCheckable && node.isVisibleToUser) add(node)
        for (i in 0 until node.childCount) node.getChild(i)?.let { addAll(controls(it)) }
    }

    private fun AccessibilityNodeInfo.matchesState(selected: Boolean): Boolean =
        if (Build.VERSION.SDK_INT >= 36)
            getChecked() == if (selected) AccessibilityNodeInfo.CHECKED_STATE_TRUE
                else AccessibilityNodeInfo.CHECKED_STATE_FALSE
        else {
            @Suppress("DEPRECATION")
            isChecked == selected
        }

    // A Compose toggleable row merges the text for screen readers. Services
    // requesting the full hierarchy also see its Text nodes as children.
    private fun AccessibilityNodeInfo.named(label: String): Boolean =
        text?.toString() == label ||
            contentDescription?.toString() == label ||
            (0 until childCount).any { getChild(it)?.named(label) == true }

    private fun waitFor(
        label: String,
        selected: Boolean,
        enabled: Boolean = true,
    ): AccessibilityNodeInfo {
        val until = SystemClock.uptimeMillis() + 6000
        var summary = "no window"
        while (SystemClock.uptimeMillis() < until) {
            val root = instrumentation.uiAutomation.rootInActiveWindow
            if (root != null && root.packageName?.toString() == "com.kava.mobile.debug") {
                val switches = controls(root)
                summary = switches.joinToString { "enabled=${it.isEnabled} named=${it.named(label)} state=${it.matchesState(selected)}" }
                val result = switches.singleOrNull { control ->
                    control.matchesState(selected) &&
                        control.isEnabled == enabled &&
                        control.named(label)
                }
                if (switches.size == 3 && result != null) return result
            }
            SystemClock.sleep(120)
        }
        throw AssertionError("Each switch must have a name and a unique state · $label · $summary")
    }

    @Test
    fun switchesAnnounceNameAndStateAndChangeExactlyOnce() {
        assertEquals("com.kava.mobile.debug", instrumentation.targetContext.packageName)
        val clicks = AtomicInteger()
        ActivityScenario.launch(MainActivity::class.java).use { scenario ->
            scenario.onActivity { activity ->
                activity.setContent {
                    var split by remember { mutableStateOf(false) }
                    var copy by remember { mutableStateOf(true) }
                    Column(Modifier.padding(32.dp)) {
                        OptionSwitch("Découper", split, "Créer les volumes") {
                            split = it
                            clicks.incrementAndGet()
                        }
                        NearbyToggle("Copier", copy, detail = "Contenu choisi") {
                            copy = it
                            clicks.incrementAndGet()
                        }
                        NearbyToggle("Lecture seule", true, enabled = false) { clicks.incrementAndGet() }
                    }
                }
            }
            assertTrue(waitFor("Découper", false).performAction(AccessibilityNodeInfo.ACTION_CLICK))
            waitFor("Découper", true)
            assertEquals(1, clicks.get())
            assertTrue(waitFor("Copier", true).performAction(AccessibilityNodeInfo.ACTION_CLICK))
            waitFor("Copier", false)
            val locked = waitFor("Lecture seule", true, enabled = false)
            assertFalse(locked.performAction(AccessibilityNodeInfo.ACTION_CLICK))
            assertEquals(2, clicks.get())
        }
    }
}
