package com.kava.mobile

import android.os.SystemClock
import androidx.core.content.FileProvider
import androidx.lifecycle.ViewModelProvider
import androidx.media3.common.Player
import androidx.test.core.app.ActivityScenario
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import kotlin.math.abs
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test

/** Explicit opt-in, only on the disposable gesture profile described in android/qa/README.md. */
class MixedQueueDeviceTest {
    private val app =
        InstrumentationRegistry.getInstrumentation().targetContext.applicationContext as Kava
    private val directory = File(app.cacheDir, "shared-clips/gesture-fixture")
    private val titles = listOf("Aube · 001", "Balade · 001", "Ciel ouvert · 001")
    private val ids = titles.indices.map { "gesture-fixture-$it" }
    private val listName = "Les trois paysages"

    private fun checkProfile() {
        assumeTrue(
            BuildConfig.DEBUG &&
                InstrumentationRegistry.getArguments().getString("kavaMixedQueue") == "yes"
        )
        check(File(app.filesDir, ".kava-mobile-synthetic").isFile)
    }

    @Test
    fun repairingAFailedOnlineTransferDiscardsOnlyItsFragmentAndPreservesTheCard() = runBlocking {
        checkProfile()
        app.recovered.await()
        val failed =
            Media(
                url = "https://example.org/post",
                title = "Édition B",
                sourcePart = "episode-b",
                playlistIndex = 2,
                kind = Kind.VIDEO,
                phase = Phase.ERROR,
                savedLink = true,
                favorite = true,
                position = 3500L,
                error = "La collection a changé.",
                customTitle = "Mon titre B",
                customCover = "essai",
            )
        val directory = app.files.directory(failed.id)
        val fragment = File(directory, "media.mp4.part")
        val recovered = failed.candidate().copy(playlistIndex = 1)
        check(directory.mkdirs())
        fragment.writeText("synthetic fixture")
        app.catalog.insert(listOf(failed))
        val playlist = app.database.staticPlaylist("Test " + failed.id, listOf(failed))
        try {
            ActivityScenario.launch(MainActivity::class.java).use { scenario ->
                scenario.onActivity {
                    ViewModelProvider(it)[KavaModel::class.java].replaceLink(failed, recovered)
                }
                withTimeout(12_000L) {
                    while (app.catalog.get(failed.id)?.playlistIndex != 1) delay(100)
                }
                val repaired = requireNotNull(app.catalog.get(failed.id))
                assertTrue(repaired.ready && repaired.onlineOnly && repaired.favorite)
                assertEquals("episode-b", repaired.sourcePart)
                assertEquals(failed.customTitle, repaired.customTitle)
                assertEquals(failed.customCover, repaired.customCover)
                assertEquals(failed.position, repaired.position)
                assertEquals(listOf(playlist.id), app.catalog.playlistsOf(repaired.id))
                assertFalse(fragment.exists())
            }
        } finally {
            app.catalog.removePlaylist(playlist.id)
            app.catalog.cancel(failed.id)
            app.catalog.forget(failed.id)
            fragment.delete()
            directory.delete()
        }
    }

    @Test
    fun seedDisposableProfile() = runBlocking {
        checkProfile()
        val video = File(requireNotNull(app.getExternalFilesDir(null)), "window-fixture.mp4")
        check(video.isFile && video.length() > 0L)
        fun uri(file: File) = FileProvider.getUriForFile(app, app.packageName + ".clips", file)
        directory.mkdirs()
        val tracks =
            titles.mapIndexed { index, title ->
                val file =
                    if (index == 1) video.copyTo(File(directory, "test.mp4"), overwrite = true)
                    else File(directory, "silence-$index.wav").apply { silentWav(24) }
                Media(
                    id = ids[index],
                    url = "",
                    title = title,
                    creator = "Atelier mobile",
                    album = "Paysages",
                    phase = Phase.READY,
                    completed = System.currentTimeMillis(),
                    trackNumber = index + 1,
                    uri = uri(file).toString(),
                    fileName = file.name,
                    size = file.length(),
                    imported = true,
                    favorite = index != 2,
                    kind = if (index == 1) Kind.VIDEO else Kind.AUDIO,
                    seconds = if (index == 1) 10 else 24,
                )
            }
        val dao = app.catalog
        val present = dao.allMedia().filter { it.id in ids }
        if (present.isEmpty()) dao.insert(tracks) else check(present.size == 3)
        if (dao.allPlaylists().none { it.name == listName })
            app.database.staticPlaylist(listName, tracks)
        val captions = File(directory, "test.fr.vtt")
        captions.writeText("WEBVTT\n\n00:01.000 --> 00:05.000\nRivière au petit matin\n")
        val (config, lines) = app.loadCaptions(tracks[1], uri(captions), manual = false)
        assertTrue(config.active)
        assertEquals(1, lines.size)
    }

    @Test
    fun startingOverAndMarkingDoneResetTheSavedQueueEvenWithNoLivePlayer() = runBlocking {
        checkProfile()
        if (app.catalog.allPlaylists().none { it.name == listName }) seedDisposableProfile()
        val tracks = ids.map { requireNotNull(app.catalog.get(it)) }
        val item = tracks[1]
        val snapshot = ListeningSession(ids, item.id, 4600L, false, Player.REPEAT_MODE_ALL)
        ActivityScenario.launch(MainActivity::class.java).use { scenario ->
            suspend fun until(condition: (KavaModel, Player) -> Boolean) {
                withTimeout(12_000L) {
                    var ready = false
                    while (!ready) {
                        scenario.onActivity {
                            val model = ViewModelProvider(it)[KavaModel::class.java]
                            model.player?.let { player -> ready = condition(model, player) }
                        }
                        if (!ready) delay(80)
                    }
                }
            }
            try {
                for (done in listOf(false, true)) {
                    until { model, _ ->
                        if (model.media.value.none { it.id == item.id }) false
                        else {
                            model.restoreSession(snapshot, snapshot.restore(tracks))
                            true
                        }
                    }
                    until { _, p ->
                        if (p.playbackState != Player.STATE_READY ||
                            app.memory.last.value.currentId != item.id ||
                            abs(app.memory.last.value.position - snapshot.position) > 30L
                        ) false
                        else {
                            p.stop()
                            p.clearMediaItems()
                            true
                        }
                    }
                    until { _, p -> p.mediaItemCount == 0 }
                    delay(250)
                    val previous = SessionMemory(app).last.value
                    assertTrue(abs(previous.position - snapshot.position) <= 30L)
                    app.catalog.remember(item.id, previous.position, System.currentTimeMillis())
                    until { model, _ ->
                        model.finish(tracks[0], done)
                        true
                    }
                    withTimeout(5_000L) {
                        while (app.catalog.get(ids[0])?.finished != done) delay(50)
                    }
                    assertEquals(previous, app.memory.last.value)
                    until { model, _ ->
                        model.finish(item, done)
                        true
                    }
                    withTimeout(5_000L) {
                        while (app.catalog.get(item.id)?.position != 0L) delay(50)
                    }
                    InstrumentationRegistry.getInstrumentation().waitForIdleSync()
                    assertEquals(done, app.catalog.get(item.id)?.finished)
                    val reset = previous.copy(position = 0L)
                    assertEquals(reset, app.memory.last.value)
                    assertEquals(reset, SessionMemory(app).last.value)
                    assertEquals(0L, reset.restore(tracks).position)
                }
            } finally {
                scenario.onActivity {
                    ViewModelProvider(it)[KavaModel::class.java].player?.apply {
                        repeatMode = Player.REPEAT_MODE_OFF
                        stop()
                        clearMediaItems()
                    }
                }
                tracks.take(2).forEach { app.catalog.update(it) }
            }
        }
    }

    @Test
    fun aRelinkedRecordingReplacesThePausedDecoderInPlace() = runBlocking {
        checkProfile()
        if (app.catalog.allPlaylists().none { it.name == listName }) seedDisposableProfile()
        val original = requireNotNull(app.catalog.get(ids[0]))
        val source = app.catalog.allPlaylists().single { it.name == listName }
        val tracks = ids.map { requireNotNull(app.catalog.get(it)) }
        val replacement = File(directory, "relocated.wav").apply { silentWav(36) }
        val uri = FileProvider.getUriForFile(app, app.packageName + ".clips", replacement)
        val moved =
            original.copy(
                uri = uri.toString(),
                fileName = replacement.name,
                size = replacement.length(),
                seconds = 36,
            )
        try {
            ActivityScenario.launch(MainActivity::class.java).use { scenario ->
                fun await(name: String, action: (KavaModel, Player) -> Boolean) {
                    var details = ""
                    repeat(100) {
                        var ready = false
                        scenario.onActivity {
                            val model = ViewModelProvider(it)[KavaModel::class.java]
                            val p = model.player ?: return@onActivity
                            details =
                                "id=" +
                                    p.currentMediaItem?.mediaId +
                                    " state=" +
                                    p.playbackState +
                                    " position=" +
                                    p.currentPosition +
                                    " duration=" +
                                    p.duration +
                                    " origin=" +
                                    (p.currentMediaItem?.playlistId == source.id) +
                                    " ready=" +
                                    p.playWhenReady +
                                    " error=" +
                                    p.playerError?.errorCode
                            ready = action(model, p)
                        }
                        if (ready) return
                        SystemClock.sleep(100)
                    }
                    fail("Recording not updated: $name · $details")
                }
                try {
                    await("start original") { model, player ->
                        if (model.media.value.none { it.id == original.id }) return@await false
                        model.playFromPlaylist(original, tracks, source.id)
                        player.pause()
                        true
                    }
                    await("seekable recording") { _, player ->
                        if (
                            player.playbackState != Player.STATE_READY ||
                                !player.isCurrentMediaItemSeekable
                        )
                            false
                        else {
                            player.seekTo(3500L)
                            true
                        }
                    }
                    await("original decoder") { _, p ->
                        !p.playWhenReady &&
                            p.playbackState == Player.STATE_READY &&
                            p.duration == 24_000L &&
                            abs(p.currentPosition - 3500L) <= 30L
                    }
                    app.catalog.update(moved)
                    await("change location") { model, _ ->
                        model.refreshLocations(listOf(moved))
                        true
                    }
                    await("new decoder") { _, p ->
                        !p.playWhenReady &&
                            p.playbackState == Player.STATE_READY &&
                            p.duration == 36_000L &&
                            p.currentMediaItem?.mediaId == original.id &&
                            p.currentMediaItem?.playlistId == source.id &&
                            p.mediaItemCount == tracks.size &&
                            abs(p.currentPosition - 3500L) <= 30L
                    }
                } finally {
                    scenario.onActivity {
                        ViewModelProvider(it)[KavaModel::class.java].player?.apply {
                            stop()
                            clearMediaItems()
                        }
                    }
                }
            }
        } finally {
            app.catalog.update(original)
            replacement.delete()
        }
    }

    @Test
    fun pausedMixedQueueReordersRestoresAndRemovesWithoutEditingThePlaylist() = runBlocking {
        checkProfile()
        if (app.catalog.allPlaylists().none { it.name == listName }) seedDisposableProfile()
        // Another gesture test can finish with this video paused near the very end.
        app.catalog.remember(ids[1], 0L, 0L)
        val source = app.catalog.allPlaylists().single { it.name == listName }
        val tracks = ids.map { requireNotNull(app.catalog.get(it)) }
        val edited = listOf(ids[1], ids[2], ids[0])
        ActivityScenario.launch(MainActivity::class.java).use { scenario ->
            fun await(description: String, condition: (KavaModel, Player) -> Boolean) {
                var detail = ""
                repeat(120) {
                    var ready = false
                    scenario.onActivity {
                        val model = ViewModelProvider(it)[KavaModel::class.java]
                        val p = model.player ?: return@onActivity
                        detail =
                            "id=" +
                                p.currentMediaItem?.mediaId +
                                " ms=" +
                                p.currentPosition +
                                " state=" +
                                p.playbackState +
                                " remembered=" +
                                app.memory.last.value
                        ready = condition(model, p)
                    }
                    if (ready) return
                    SystemClock.sleep(100)
                }
                fail(description + " · " + detail)
            }
            fun state(p: Player, queue: List<String>) =
                !p.playWhenReady &&
                    p.currentMediaItem?.mediaId == ids[1] &&
                    List(p.mediaItemCount) { p.getMediaItemAt(it).mediaId } == queue &&
                    p.repeatMode == Player.REPEAT_MODE_ALL &&
                    p.playbackState == Player.STATE_READY
            try {
                await("initial reading") { model, _ ->
                    if (model.media.value.none { it.id == ids[1] }) false
                    else {
                        model.playFromPlaylist(tracks[1], tracks, source.id)
                        true
                    }
                }
                await("playing") { _, player ->
                    if (
                        !player.isPlaying ||
                            player.currentMediaItem?.mediaId != ids[1] ||
                            player.currentPosition < 250
                    )
                        false
                    else {
                        player.repeatMode = Player.REPEAT_MODE_ALL
                        player.pause()
                        true
                    }
                }
                var pause = 0L
                await("pause") { _, player ->
                    if (state(player, ids) && player.currentPosition > 0) {
                        pause = player.currentPosition
                        true
                    } else false
                }
                await("manual move") { model, _ ->
                    model.moveInQueue(ids, 0, 2)
                    true
                }
                await("reordered") { _, player ->
                    state(player, edited) && app.memory.last.value.ids == edited
                }
                SystemClock.sleep(450)
                val snapshot = SessionMemory(app).last.value
                assertEquals(edited, snapshot.ids)
                assertEquals(ids[1], snapshot.currentId)
                assertTrue(
                    "pause=$pause, remembered=" + snapshot.position,
                    abs(snapshot.position - pause) <= 30,
                )
                await("restoring") { model, player ->
                    assertTrue(
                        "pause=$pause, observed=" + player.currentPosition,
                        abs(player.currentPosition - pause) <= 30,
                    )
                    player.stop()
                    player.clearMediaItems()
                    model.restoreSession(snapshot, snapshot.restore(tracks))
                    true
                }
                await("restored paused snapshot") { _, player ->
                    state(player, edited) && abs(player.currentPosition - pause) <= 30
                }
                for (index in edited.indices) {
                    val left = edited.drop(index)
                    await("remove paused entry") { model, player ->
                        if (player.currentMediaItem?.mediaId != left.first()) false
                        else {
                            model.removeFromQueue(left, 0)
                            true
                        }
                    }
                    await("remaining queue") { _, player ->
                        !player.playWhenReady &&
                            player.mediaItemCount == left.size - 1 &&
                            app.memory.last.value.ids == left.drop(1)
                    }
                }
                SystemClock.sleep(450)
                assertTrue(SessionMemory(app).last.value.ids.isEmpty())
                assertEquals(ids, app.catalog.members(source.id).map { it.mediaId })
            } finally {
                scenario.onActivity {
                    ViewModelProvider(it)[KavaModel::class.java].player?.apply {
                        repeatMode = Player.REPEAT_MODE_OFF
                        stop()
                        clearMediaItems()
                    }
                }
            }
        }
    }
}
