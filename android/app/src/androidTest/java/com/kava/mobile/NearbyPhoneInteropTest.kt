package com.kava.mobile

import android.os.Build
import android.view.accessibility.AccessibilityNodeInfo
import androidx.lifecycle.Lifecycle
import androidx.test.core.app.ActivityScenario
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.json.JSONObject
import org.junit.Assume.assumeTrue
import org.junit.Test

/** Opt-in companion of the Windows reverse streaming lab. Only synthetic media
 * on a fresh, explicitly named debug emulator. No test endpoint in the app.
 */
class NearbyPhoneInteropTest {
    private val app get() = InstrumentationRegistry.getInstrumentation().targetContext.applicationContext as Kava

    private suspend fun fixture(file: File, title: String, kind: Kind): Media {
        check(file.isFile && file.length() in 45L..256L * 1024 * 1024)
        val digest = file.inputStream().use { it.nearbyHash() }
        val row = Media(url = "", kind = kind, title = title, phase = Phase.RUNNING, hidden = true)
        app.catalog.insert(listOf(row))
        app.files.publish(row, file, Candidate("", title, "Kava"), expectedDigest = digest)
        return requireNotNull(app.catalog.get(row.id)).also {
            check(it.phoneStreamable && it.fileDigest == digest && it.size == file.length())
        }
    }

    private suspend fun published(count: Int) = withTimeout(30_000) {
        val screen = app.nearby.ui.first {
            it.phone?.published == count || it.error.isNotEmpty() && !it.working
        }
        check(screen.phone?.published == count) { screen.error }
        check(screen.transfer == null && screen.local.sending.isEmpty() && screen.local.receiving.isEmpty())
    }

    private suspend fun awaitSignal(signal: String, seconds: Long) = withTimeout(seconds * 1_000L) {
        val file = File(app.filesDir, signal)
        while (!file.isFile) {
            val screen = app.nearby.ui.value
            check(screen.connected && screen.phone != null && screen.transfer == null) { screen.error }
            delay(100)
        }
        check(file.delete())
    }

    @Test
    fun publishPlaylistAndVideoThenRevoke() = runBlocking(Dispatchers.IO) {
        val args = InstrumentationRegistry.getArguments()
        val avd = args.getString("kavaNearbyLab")
        assumeTrue(avd == "KavaNearbyQA52")
        assumeTrue(BuildConfig.DEBUG && Build.HARDWARE in setOf("ranchu", "goldfish"))
        val seconds = args.getString("phoneWaitSeconds")?.toLong()?.coerceIn(120, 1800) ?: 240L
        val handoff = File(app.filesDir, "nearby-lab.json")
        check(handoff.isFile && handoff.length() in 64..65536)
        val invitation = runCatching { JSONObject(handoff.readText()) }.getOrNull() ?: error("Lab invitation")
        check(handoff.delete())
        app.recovered.await()
        val vault = NearbyVault(app)
        check(vault.load().isEmpty() && app.catalog.allMedia().isEmpty() && app.catalog.allPlaylists().isEmpty())
        val phase = File(app.filesDir, "phone-phase")
        check(!phase.exists())
        val nearby = app.nearby
        val endpoint = invitation.getString("endpoint")
        check(NearbyAddress.parse(endpoint).host == "10.0.2.2")
        nearby.manual(endpoint, invitation.getString("pin"), invitation.getString("manual"), requireNotNull(avd), true).join()
        check(nearby.ui.value.pending != null) { nearby.ui.value.error }
        nearby.confirm()
        val paired = withTimeout(25_000) { nearby.ui.first { it.pending == null && !it.working } }
        check(paired.hasLiveCatalog) { paired.error }
        val device = requireNotNull(paired.device)
        val controls = if (args.getString("kavaNearbyInterface") == "yes") {
            check(File(app.filesDir, ".kava-nearby-synthetic").isFile)
            NearbyInterface(app)
        } else null
        val previousStatus = app.updates.status.value
        val rows = mutableListOf<Media>()
        val list = Playlist(name = "Audio du téléphone")
        val scratch = File.createTempFile("private", ".wav", app.cacheDir).apply { silentWav(3) }
        try {
            app.updates.status.value = previousStatus.copy(automatic = false)
            rows += fixture(scratch, "Titre non partagé", Kind.AUDIO)
            val source = File(app.filesDir, "phone-lab.mp3").takeIf { it.isFile }
                ?: File(app.filesDir, "phone-lab.wav")
            val audio = fixture(source, "Android audio", Kind.AUDIO)
            rows += audio
            val video = fixture(File(app.filesDir, "phone-lab.mp4"), "Android vidéo", Kind.VIDEO)
            rows += video
            app.catalog.create(list)
            app.catalog.addMembers(listOf(Member(list.id, audio.id, 0L)))
            val initial = NearbyPhoneSelection(setOf(video.id), setOf(list.id))
            val onlyAudio = initial.copy(ids = emptySet())
            nearby.open()
            nearby.select(NearbyPage.STREAMING)
            ActivityScenario.launch(MainActivity::class.java).use { scenario ->
                if (controls == null) nearby.applyStreaming(initial, listOf(video, audio), publish = true).join()
                else {
                    controls.tap("Playlists")
                    controls.tap(list.name)
                    controls.tap("Titres")
                    controls.tap(video.title)
                    controls.label("2 titres")
                    controls.tap("Partager")
                }
                published(2)
                check(vault.profile(device).local.value.streaming == initial)
                // No request from the PC is needed to retire a playlist item.
                // Re-adding it to the local playlist does not grant access.
                app.catalog.removeMember(list.id, audio.id)
                published(1)
                app.catalog.addMembers(listOf(Member(list.id, audio.id, 0L)))
                delay(1_200)
                check(nearby.ui.value.phone?.published == 1)
                nearby.applyStreaming(initial, listOf(video, audio), publish = true).join()
                published(2)
                controls?.capture("phone-ready")
                scenario.moveToState(Lifecycle.State.CREATED)
                phase.writeText("ready")
                awaitSignal("phone-remove", seconds)

                scenario.moveToState(Lifecycle.State.RESUMED)
                if (controls == null) nearby.applyStreaming(onlyAudio, listOf(audio), publish = true).join()
                else {
                    controls.label("Arrêter")
                    controls.capture("phone-resumed")
                    // With the active sharing bar the first row may now sit
                    // below the fold. The title list has just three items.
                    val header = controls.label("Tout décocher")
                    generateSequence(header) { it.parent }.firstOrNull { it.isScrollable }
                        ?.performAction(AccessibilityNodeInfo.ACTION_SCROLL_FORWARD)
                    controls.tap(video.title)
                    controls.label("1 titre")
                    controls.tap("Appliquer")
                }
                published(1)
                check(vault.profile(device).local.value.streaming == onlyAudio)
                controls?.capture("phone-removed")
                phase.writeText("removed")
                awaitSignal("phone-stop", seconds)

                if (controls == null) nearby.stopStreaming() else controls.tap("Arrêter")
                withTimeout(5_000) { nearby.ui.first { it.phone == null } }
                controls?.capture("phone-stopped")
                delay(1_000)
                check(nearby.ui.value.phone == null && nearby.media.value.isEmpty())
                check(vault.profile(device).local.value.streaming == onlyAudio)
                check(app.catalog.allMedia().map { it.id }.toSet() == rows.map { it.id }.toSet())
                check(app.catalog.members(list.id).single().mediaId == audio.id)
                phase.writeText("stopped")
            }
        } finally {
            nearby.stopStreaming()
            app.updates.status.value = previousStatus
            app.catalog.removePlaylist(list.id)
            for (row in rows) app.files.remove(row)
            scratch.delete()
        }
    }
}
