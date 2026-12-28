@file:androidx.annotation.OptIn(androidx.media3.common.util.UnstableApi::class)

package com.kava.mobile

import android.app.UiAutomation
import android.os.SystemClock
import android.view.InputDevice
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.view.accessibility.AccessibilityNodeInfo
import androidx.lifecycle.ViewModelProvider
import androidx.media3.common.Player
import androidx.media3.ui.AspectRatioFrameLayout
import androidx.media3.ui.PlayerView
import androidx.test.core.app.ActivityScenario
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test

/** Run with -e kavaGestures yes on a dedicated emulator seeded by android-smoke.mjs. */
class PlayerGestureTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()

    private fun View.playerView(): PlayerView? {
        if (this is PlayerView) return this
        if (this is ViewGroup)
            for (i in 0 until childCount) getChildAt(i).playerView()?.let { return it }
        return null
    }

    private fun dismissImmersiveHint(automation: UiAutomation) {
        val root = automation.rootInActiveWindow ?: return
        if (root.packageName?.toString() !in setOf("android", "com.android.systemui")) return
        if (listOf("full screen", "plein écran").none { root.findAccessibilityNodeInfosByText(it).isNotEmpty() })
            return
        val confirm = listOf("Got it", "Compris", "OK")
            .flatMap(root::findAccessibilityNodeInfosByText)
            .firstOrNull { it.isClickable && it.isVisibleToUser } ?: return
        if (confirm.performAction(AccessibilityNodeInfo.ACTION_CLICK)) SystemClock.sleep(500)
    }

    private fun pinch(out: Boolean, width: Int, height: Int) {
        val down = SystemClock.uptimeMillis()
        val fingers = Array(2) { i ->
            MotionEvent.PointerProperties().apply { id = i; toolType = MotionEvent.TOOL_TYPE_FINGER }
        }
        fun send(action: Int, size: Int, amount: Float) {
            val radius = width * if (out) amount else .32f - amount
            val coords = Array(2) { i -> MotionEvent.PointerCoords().apply {
                x = width / 2f + if (i == 0) -radius else radius
                // Below Android's first-run immersive-mode hint and clear of the seek bar.
                y = height * .68f
                pressure = 1f
                this.size = 1f
            } }
            val event = MotionEvent.obtain(
                down, SystemClock.uptimeMillis(), action, size, fingers, coords,
                0, 0, 1f, 1f, 0, 0, InputDevice.SOURCE_TOUCHSCREEN, 0,
            )
            try {
                assertTrue(instrumentation.uiAutomation.injectInputEvent(event, true))
            } finally {
                event.recycle()
            }
            SystemClock.sleep(24)
        }
        val second = 1 shl MotionEvent.ACTION_POINTER_INDEX_SHIFT
        send(MotionEvent.ACTION_DOWN, 1, .06f)
        send(MotionEvent.ACTION_POINTER_DOWN or second, 2, .06f)
        for (i in 1..10) send(MotionEvent.ACTION_MOVE, 2, .06f + .02f * i)
        send(MotionEvent.ACTION_POINTER_UP or second, 2, .26f)
        send(MotionEvent.ACTION_UP, 1, .26f)
    }

    private fun doubleTap(automation: UiAutomation, width: Int, height: Int) {
        repeat(2) {
            val down = SystemClock.uptimeMillis()
            for (action in listOf(MotionEvent.ACTION_DOWN, MotionEvent.ACTION_UP)) {
                val event = MotionEvent.obtain(down, SystemClock.uptimeMillis(), action,
                    width * .16f, height * .67f, 0).apply { source = InputDevice.SOURCE_TOUCHSCREEN }
                try {
                    assertTrue(automation.injectInputEvent(event, true))
                } finally {
                    event.recycle()
                }
                SystemClock.sleep(20)
            }
            SystemClock.sleep(40)
        }
    }

    private fun clickAction(automation: UiAutomation, label: String) {
        repeat(40) {
            fun named(node: AccessibilityNodeInfo): AccessibilityNodeInfo? {
                if (node.isVisibleToUser && node.contentDescription?.toString() == label) return node
                return (0 until node.childCount).firstNotNullOfOrNull { i -> node.getChild(i)?.let(::named) }
            }
            var node = automation.rootInActiveWindow?.let(::named)
            while (node != null) {
                if (node.isClickable && node.performAction(AccessibilityNodeInfo.ACTION_CLICK)) return
                node = node.parent
            }
            SystemClock.sleep(100)
        }
        fail("Action unavailable: $label")
    }

    @Test fun queueReordersWithAccessibilityActionsWithoutExtraButtons() {
        assumeTrue(BuildConfig.DEBUG && InstrumentationRegistry.getArguments().getString("kavaGestures") == "yes")
        val automation = instrumentation.uiAutomation
        val titles = listOf("Aube · 001", "Balade · 001", "Ciel ouvert · 001")
        fun AccessibilityNodeInfo.named(label: String): AccessibilityNodeInfo? {
            if (isVisibleToUser && (text?.toString() == label || contentDescription?.toString() == label))
                return this
            return (0 until childCount).firstNotNullOfOrNull { getChild(it)?.named(label) }
        }
        fun node(label: String): AccessibilityNodeInfo {
            repeat(70) {
                val found = automation.rootInActiveWindow?.named(label)
                if (found != null) return found
                SystemClock.sleep(120)
            }
            throw AssertionError("Missing $label")
        }
        fun trigger(label: String, action: String? = null) {
            // Media3 reports the new order before Compose publishes the updated actions.
            repeat(40) {
                var item = automation.rootInActiveWindow?.named(label)
                while (item != null) {
                    val id = if (action == null) AccessibilityNodeInfo.ACTION_CLICK
                        else item.actionList.firstOrNull { it.label?.toString() == action }?.id
                    if (id != null && item.performAction(id)) return
                    item = item.parent
                }
                SystemClock.sleep(100)
            }
            throw AssertionError("Missing action $action for $label")
        }
        ActivityScenario.launch(MainActivity::class.java).use { scenario ->
            var ids = emptyList<String>()
            fun awaitOrder(expected: List<Int>) {
                repeat(90) {
                    var ready = false
                    scenario.onActivity {
                        val model = ViewModelProvider(it)[KavaModel::class.java]
                        val player = model.player ?: return@onActivity
                        if (ids.isEmpty()) {
                            val media = model.media.value.associateBy { it.title }
                            val tracks = titles.map { name -> media[name] ?: return@onActivity }
                            ids = tracks.map { track -> track.id }
                            model.play(tracks.first(), tracks)
                            player.pause()
                        }
                        ready = List(player.mediaItemCount) { i -> player.getMediaItemAt(i).mediaId } ==
                            expected.map { i -> ids[i] } && !player.playWhenReady &&
                            player.currentMediaItem?.mediaId == ids.first()
                    }
                    if (ready) return
                    SystemClock.sleep(100)
                }
                throw AssertionError("Expected paused queue $expected")
            }
            try {
                awaitOrder(listOf(0, 1, 2))
                trigger("File de lecture")
                node("File de lecture · 3")
                val root = automation.rootInActiveWindow
                for (label in listOf("Monter", "Descendre"))
                    assertNull(root.named(label))
                trigger(titles.last(), "Monter")
                awaitOrder(listOf(0, 2, 1))
                trigger(titles.last(), "Descendre")
                awaitOrder(listOf(0, 1, 2))
            } finally {
                scenario.onActivity {
                    ViewModelProvider(it)[KavaModel::class.java].player?.apply {
                        stop()
                        clearMediaItems()
                    }
                }
            }
        }
    }

    @Test fun rotateAndZoomWhilePaused() {
        assumeTrue(BuildConfig.DEBUG && InstrumentationRegistry.getArguments().getString("kavaGestures") == "yes")
        val automation = instrumentation.uiAutomation
        assertTrue(automation.setRotation(UiAutomation.ROTATION_FREEZE_0))
        try {
            ActivityScenario.launch(MainActivity::class.java).use { scenario ->
                var width = 0
                var height = 0
                fun waitFor(label: String, check: (KavaModel, PlayerView?) -> Boolean) {
                    repeat(100) {
                        SystemClock.sleep(120)
                        var ready = false
                        scenario.onActivity {
                            val view = it.window.decorView.playerView()
                            width = view?.width ?: 0
                            height = view?.height ?: 0
                            ready = check(ViewModelProvider(it)[KavaModel::class.java], view)
                        }
                        if (ready) return
                    }
                    fail("$label ($width x $height)")
                }
                waitFor("video fixture") { m, _ ->
                    val item = m.media.value.firstOrNull { it.title == "Balade · 001" }
                    if (m.player == null || item == null) false else {
                        m.play(item)
                        true
                    }
                }
                waitFor("video surface") { _, v -> v != null }
                assertTrue(automation.setRotation(UiAutomation.ROTATION_FREEZE_0))
                waitFor("portrait") { m, view ->
                    val p = m.player!!
                    if (view == null || view.useController || p.playbackState != Player.STATE_READY) false
                    else {
                        p.pause()
                        p.seekTo(5000)
                        true
                    }
                }
                assertTrue(automation.setRotation(UiAutomation.ROTATION_FREEZE_90))
                waitFor("automatic fullscreen") { _, v -> v?.useController == true && width > height && height > 0 }
                SystemClock.sleep(1600)
                dismissImmersiveHint(automation)
                pinch(true, width, height)
                waitFor("pinch outward") { _, v -> v?.resizeMode == AspectRatioFrameLayout.RESIZE_MODE_ZOOM }
                pinch(false, width, height)
                waitFor("pinch inward") { _, v -> v?.resizeMode == AspectRatioFrameLayout.RESIZE_MODE_FIT }
                fun assertUnchanged() {
                    SystemClock.sleep(350)
                    scenario.onActivity {
                        val player = ViewModelProvider(it)[KavaModel::class.java].player!!
                        assertFalse(player.playWhenReady)
                        assertTrue("Paused at ${player.currentPosition}", player.currentPosition in 4950..5050)
                    }
                }
                assertUnchanged()
                scenario.onActivity { it.window.decorView.playerView()?.showController() }
                clickAction(automation, "Verrouiller les commandes")
                waitFor("locked controls") { _, v -> v != null && !v.useController }
                doubleTap(automation, width, height)
                assertUnchanged()
                clickAction(automation, "Déverrouiller les commandes")
                waitFor("unlocked controls") { _, v -> v?.useController == true }
                val settings = (instrumentation.targetContext.applicationContext as Kava).listening
                val previous = settings.gestures.value
                try {
                    settings.setGestures(false)
                    SystemClock.sleep(300)
                    doubleTap(automation, width, height)
                    assertUnchanged()
                    settings.setGestures(true)
                    SystemClock.sleep(300)
                    doubleTap(automation, width, height)
                    waitFor("double tap left") { model, _ ->
                        val player = model.player!!
                        if (!player.playWhenReady && player.currentPosition < 4900) {
                            player.seekTo(5_000)
                            true
                        } else false
                    }
                } finally {
                    settings.setGestures(previous)
                }
                assertUnchanged()
                assertTrue(automation.setRotation(UiAutomation.ROTATION_FREEZE_0))
                waitFor("return from landscape") { _, v -> v != null && !v.useController }
                scenario.onActivity {
                    val player = ViewModelProvider(it)[KavaModel::class.java].player!!
                    assertFalse(player.playWhenReady)
                    assertTrue("Paused at ${player.currentPosition}", player.currentPosition in 4950..5050)
                    player.stop()
                    player.clearMediaItems()
                }
            }
        } finally {
            automation.setRotation(UiAutomation.ROTATION_UNFREEZE)
        }
    }
}
