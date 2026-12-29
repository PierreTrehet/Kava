package com.kava.mobile

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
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

    // A local cover that does not exist inside the MP3. A distinct size
    // makes an in-session replacement observable through the real WebView.
    private fun localCover(media: Media, side: Int) {
        val file = File(app.cacheDir, "covers/${media.id}.jpg")
        file.parentFile?.mkdirs()
        val bitmap = Bitmap.createBitmap(side, side, Bitmap.Config.ARGB_8888)
        val pending = File.createTempFile("cover-", ".tmp", file.parentFile)
        try {
            val canvas = Canvas(bitmap)
            val paint = Paint(Paint.ANTI_ALIAS_FLAG)
            val blue = side == 352
            canvas.drawColor(if (blue) Color.rgb(9, 59, 87) else Color.rgb(18, 82, 58))
            canvas.scale(side / 320f, side / 320f)
            paint.color = if (blue) Color.rgb(139, 223, 221) else Color.rgb(252, 200, 79)
            canvas.drawCircle(160f, 126f, 79f, paint)
            for (i in 0..5) {
                paint.color = if (blue) Color.rgb(21, 87 + 13 * i, 119 + 10 * i)
                    else Color.rgb(16, 100 + 11 * i, 66 + 14 * i)
                canvas.drawCircle(if (i % 2 == 0) 24f else 296f, 356f + 26f * i, 210f, paint)
            }
            pending.outputStream().use { check(bitmap.compress(Bitmap.CompressFormat.JPEG, 90, it)) }
            check(pending.renameTo(file))
        } finally {
            bitmap.recycle()
            pending.delete()
        }
    }

    private suspend fun published(count: Int) = withTimeout(30_000) {
        val screen = app.nearby.ui.first {
            it.phone?.published == count || it.error.isNotEmpty() && !it.working
        }
        check(screen.phone?.published == count) { screen.error }
        check(screen.transfer == null && screen.local.sending.isEmpty() && screen.local.receiving.isEmpty())
    }

    private suspend fun awaitSignal(signal: String, seconds: Long, sharing: Boolean = true) = withTimeout(seconds * 1_000L) {
        val file = File(app.filesDir, signal)
        while (!file.isFile) {
            val screen = app.nearby.ui.value
            check(screen.connected && (screen.phone != null) == sharing && screen.transfer == null) { screen.error }
            delay(100)
        }
        check(file.delete())
    }

    @Test
    fun publishPlaylistAndVideoThenRevoke() = runBlocking(Dispatchers.IO) {
        val args = InstrumentationRegistry.getArguments()
        val reconnect = args.getString("kavaArtworkCache") == "yes"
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
        check(paired.local.streaming.wholeLibrary && paired.phone == null)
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
            if (reconnect) localCover(audio, 320)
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
                    controls.label("Toute la bibliothèque")
                    controls.label("3 titres")
                    check(nearby.ui.value.phone == null)
                    controls.tap("Ma sélection")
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
                if (reconnect) {
                    awaitSignal("phone-restart", seconds, sharing = false)
                    val hidden = rows.first()
                    val all = onlyAudio.copy(wholeLibrary = true, libraryExcludedIds = setOf(hidden.id))
                    if (controls == null) nearby.applyStreaming(all, listOf(video, audio), publish = true).join()
                    else {
                        // Reopen the sheet from the persisted manual selection.
                        nearby.close()
                        delay(350)
                        nearby.open()
                        nearby.select(NearbyPage.STREAMING)
                        controls.label("1 titre")
                        controls.tap("Toute la bibliothèque")
                        controls.label("3 titres")
                        val header = controls.label("Vers ${device.name}")
                        generateSequence(header) { it.parent }.firstOrNull { it.isScrollable }
                            ?.performAction(AccessibilityNodeInfo.ACTION_SCROLL_FORWARD)
                        controls.tap(hidden.title)
                        controls.label("2 titres")
                        controls.label("1 exclusion")
                        check(nearby.ui.value.phone == null)
                        controls.tap("Partager")
                    }
                    published(2)
                    check(vault.profile(device).local.value.streaming == all)
                    controls?.capture("phone-restarted")
                    phase.writeText("restarted")
                    awaitSignal("phone-add", seconds)
                    val extra = File.createTempFile("addition", ".wav", app.cacheDir)
                    try {
                        extra.silentWav(45)
                        rows += fixture(extra, "Android ajout", Kind.AUDIO)
                    } finally { extra.delete() }
                    published(3)
                    controls?.capture("phone-added")
                    phase.writeText("added")
                    awaitSignal("phone-replace", seconds)
                    localCover(audio, 336)
                    awaitSignal("phone-album", seconds)
                    // Eleven audio covers, including ten songs from the same
                    // album. An exclusion must survive both automatic changes
                    // and a fresh grant.
                    app.catalog.update(video.copy(missing = true))
                    app.catalog.update(rows.last().copy(missing = true))
                    for (n in 1..10) {
                        val item = fixture(source, "Horizon · ${n.toString().padStart(2, '0')}", Kind.AUDIO)
                        rows += item
                        localCover(item, 352)
                    }
                    published(11)
                    controls?.capture("phone-album")
                    phase.writeText("album")
                    awaitSignal("phone-pause", seconds)
                    nearby.stopStreaming()
                    withTimeout(5_000) { nearby.ui.first { it.phone == null } }
                    awaitSignal("phone-resume", seconds, sharing = false)
                    nearby.applyStreaming(all, emptyList(), publish = true).join()
                    published(11)
                    controls?.capture("phone-warm")
                    phase.writeText("warm")
                    awaitSignal("phone-finish", seconds)
                    // The last available file leaving Room must not end the
                    // explicit service. Stop it before the files return.
                    for (row in rows.drop(1)) app.catalog.update(row.copy(missing = true))
                    published(0)
                    if (controls == null) nearby.stopStreaming() else controls.tap("Arrêter")
                    withTimeout(5_000) { nearby.ui.first { it.phone == null } }
                    for (row in rows.drop(1)) app.catalog.update(row)
                    delay(1_000)
                    check(nearby.ui.value.phone == null && nearby.ui.value.transfer == null)
                    check(vault.profile(device).local.value.streaming == all)
                    controls?.capture("phone-finished")
                    phase.writeText("finished")
                }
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
