package com.kava.mobile

import android.os.SystemClock
import android.view.accessibility.AccessibilityNodeInfo
import androidx.activity.compose.setContent
import androidx.lifecycle.ViewModelProvider
import androidx.test.core.app.ActivityScenario
import androidx.test.platform.app.InstrumentationRegistry
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test

/** Exercise the real transfer surfaces with an offline fixture and no Instagram account. */
class InstagramPreviewTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()

    private fun AccessibilityNodeInfo.containsText(label: String): Boolean {
        if (text?.contains(label) == true || contentDescription?.contains(label) == true)
            return isVisibleToUser
        return (0 until childCount).any { getChild(it)?.containsText(label) == true }
    }

    private fun find(label: String) {
        repeat(80) {
            if (instrumentation.uiAutomation.rootInActiveWindow?.containsText(label) == true) return
            SystemClock.sleep(120)
        }
        throw AssertionError("Missing $label")
    }

    @Test
    fun singleStoryDefaultsToSavingAnMp4EvenWhenAudioIsPreferred() {
        assumeTrue(BuildConfig.DEBUG && InstrumentationRegistry.getArguments().getString("kavaGestures") == "yes")
        ActivityScenario.launch(MainActivity::class.java).use { scenario ->
            val url = "${INSTAGRAM}stories/kava_demo/47/"
            val preview = parsePreview(url, JSONObject("""{"title":"Départ","formats":[
                {"format_id":"direct","url":"https://example.invalid/file.mov","ext":"mov","vcodec":"avc1","acodec":"mp4a"}
            ]}"""))
            scenario.onActivity { activity ->
                val model = ViewModelProvider(activity)[KavaModel::class.java]
                model.updateLink(url)
                model.dismissPreview()
                val options = model.app.options.value.copy(kind = Kind.AUDIO)
                activity.setContent {
                    KavaTheme {
                        PreviewSheet(model, preview, emptyList(), options, emptyList())
                    }
                }
            }
            find("MP4 avec son")
            find("Télécharger en MP4")
            find("Regarder et télécharger")
        }
    }

    @Test
    fun storyCanBeExpandedAndTheCollectionIsPreselected() {
        assumeTrue(BuildConfig.DEBUG && InstrumentationRegistry.getArguments().getString("kavaGestures") == "yes")
        ActivityScenario.launch(MainActivity::class.java).use { scenario ->
            val collection = "${INSTAGRAM}stories/kava_demo/"
            scenario.onActivity {
                val model = ViewModelProvider(it)[KavaModel::class.java]
                // Cancel the paste debounce synchronously, before it can start the engine.
                model.updateLink("${collection}123?utm_source=example")
                model.dismissPreview()
                model.analysisError = "Instagram demande une connexion."
                assertEquals("${collection}123/", model.link)
                assertFalse(model.allStories)
            }
            find("Toutes les stories vidéo disponibles")
            find("Se connecter à Instagram")
            val preview = parsePreview(collection, JSONObject("""{"entries":[
                {"id":"B-x","title":"Départ","kava_audio_issue":"music"},{"id":"B_y","title":"Arrivée"}
            ]}"""))
            scenario.onActivity { activity ->
                val model = ViewModelProvider(activity)[KavaModel::class.java]
                model.updateLink(collection)
                model.dismissPreview()
                val options = model.app.options.value
                activity.setContent {
                    KavaTheme {
                        PreviewSheet(model, preview, emptyList(), options, emptyList())
                    }
                }
            }
            find("1 sur 2 sélectionnés")
            find("Stories exclues")
            find("Télécharger (1)")
        }
    }
}
