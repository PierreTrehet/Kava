@file:androidx.annotation.OptIn(androidx.media3.common.util.UnstableApi::class)

package com.kava.mobile

import android.content.ComponentName
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.media.MediaMetadataRetriever
import android.os.SystemClock
import androidx.core.content.FileProvider
import androidx.media3.common.Player
import androidx.media3.session.MediaController
import androidx.media3.session.SessionToken
import androidx.test.platform.app.InstrumentationRegistry
import coil.imageLoader
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.*
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test

internal fun File.silentWav(seconds: Int) {
    val bytes = 16_000 * 2 * seconds
    writeBytes(
        ByteBuffer.allocate(44 + bytes)
            .order(ByteOrder.LITTLE_ENDIAN)
            .put("RIFF".toByteArray())
            .putInt(36 + bytes)
            .put("WAVEfmt ".toByteArray())
            .putInt(16)
            .putShort(1)
            .putShort(1)
            .putInt(16_000)
            .putInt(32_000)
            .putShort(2)
            .putShort(16)
            .put("data".toByteArray())
            .putInt(bytes)
            .array()
    )
}

class PlaybackDeviceTest {
    private val app =
        InstrumentationRegistry.getInstrumentation().targetContext.applicationContext as Kava

    private suspend fun synthetic(action: suspend (Media, File) -> Unit) {
        assumeTrue(
            BuildConfig.DEBUG &&
                InstrumentationRegistry.getArguments().getString("kavaPlayback") == "yes"
        )
        val directory = File(app.cacheDir, "shared-clips").apply { mkdirs() }
        val source = File.createTempFile("silence-", ".wav", directory)
        source.silentWav(12)
        val uri = FileProvider.getUriForFile(app, app.packageName + ".clips", source)
        val item =
            Media(
                title = "Essai privé",
                creator = "Exemple",
                url = "",
                imported = true,
                hidden = true,
                kind = Kind.AUDIO,
                phase = Phase.READY,
                seconds = 12,
                trackNumber = 0,
                category = PlaybackCategory.COURSE.label,
                uri = uri.toString(),
                fileName = source.name,
                size = source.length(),
            )
        try {
            app.catalog.insert(listOf(item))
            action(item, source)
        } finally {
            app.catalog.forget(item.id)
            source.delete()
        }
    }

    @OptIn(coil.annotation.ExperimentalCoilApi::class)
    @Test
    fun anOldWebThumbnailAlreadyCachedByCoilIsAvailableOfflineForSharing() = runBlocking {
        synthetic { row, file ->
            val key = "https://example.invalid/${row.id}.jpg"
            val audio = row.copy(thumbnail = key)
            app.catalog.update(audio)
            val cache = checkNotNull(app.imageLoader.diskCache)
            try {
                val entry = checkNotNull(cache.openEditor(key))
                val bitmap = Bitmap.createBitmap(288, 288, Bitmap.Config.ARGB_8888)
                try {
                    bitmap.eraseColor(android.graphics.Color.CYAN)
                    entry.data.toFile().outputStream().use {
                        check(bitmap.compress(Bitmap.CompressFormat.JPEG, 83, it))
                    }
                    entry.commit()
                } finally { bitmap.recycle() }
                val picture = file.inputStream().use { checkNotNull(app.files.phoneArtwork(it.fd, audio)) }
                val decoded = BitmapFactory.decodeByteArray(picture, 0, picture.size)
                assertEquals(288, decoded.width)
                decoded.recycle()
                cache.remove(key)
                file.inputStream().use { assertNull(app.files.phoneArtwork(it.fd, audio)) }
            } finally { cache.remove(key) }
        }
    }

    @Test
    fun localProbeLevelAndClipLeaveTheOriginalIntact() = runBlocking {
        synthetic { row, file ->
            val digest = file.inputStream().use { it.digestBytes() }
            val result = app.inspectRecording(row, measure = true)
            assertEquals(row.size, result.bytes)
            assertNotNull(result.mean)
            assertNotNull(result.peak)
            val clip = app.makeClip(row, Segment(row.id, 500, 2500), small = true)
            val meta = MediaMetadataRetriever()
            try {
                assertTrue(clip.file.length() > 0L)
                assertTrue(clip.file.length() < row.size)
                meta.setDataSource(clip.file.path)
                val duration =
                    meta.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)!!.toLong()
                assertTrue(duration in 1900..2300)
                assertNull(meta.extractMetadata(MediaMetadataRetriever.METADATA_KEY_TITLE))
                assertEquals(digest, file.inputStream().use { it.digestBytes() })
            } finally {
                meta.release()
                clip.file.delete()
            }
        }
    }

    @Test
    fun windowsVttImportedIntoASpokenTrackKeepsTextTimeLanguageAndSearch() = runBlocking {
        synthetic { row, file ->
            val captions = File.createTempFile("windows-transcript-", ".fr.vtt", file.parentFile)
            val source = "windows-transcript.fr.vtt"
            try {
                InstrumentationRegistry.getInstrumentation().context.assets.open(source).use { input
                    ->
                    captions.outputStream().use { input.copyTo(it) }
                }
                val uri = FileProvider.getUriForFile(app, app.packageName + ".clips", captions)
                val (config, lines) = app.loadCaptions(row, uri, manual = false)
                assertEquals("fr", config.language)
                assertEquals(
                    listOf(
                        Caption(1200L, 5700L, "Première leçon <édition> & \"aide\""),
                        Caption(5900L, 9300L, "Épisode deux\nIndice et prénom."),
                    ),
                    lines,
                )
                val db = app.database.playback()
                db.replaceLines(row.id, lines.indexed(row.id, config.name, config.language))
                val result =
                    db.search(captionsQuery("indice prenom")).single { it.mediaId == row.id }
                assertEquals(5900L, result.start)
                assertEquals("fr", result.language)
                assertEquals(1, lines.nearestCaption(result.start, config.offset))
                db.unbind(row.id)
                assertTrue(captions.isFile)
                assertTrue(file.isFile)
            } finally {
                captions.delete()
            }
        }
    }

    @Test
    fun invalidSidecarLeavesPreviouslyLoadedAndIndexedAudioTranscriptIntact() = runBlocking {
        synthetic { row, file ->
            val captions = File.createTempFile("transcript-", ".fr.vtt", file.parentFile)
            val bad = File.createTempFile("unreadable-", ".srt", file.parentFile)
            fun uri(f: File) = FileProvider.getUriForFile(app, app.packageName + ".clips", f)
            try {
                captions.writeText("WEBVTT\n\n00:02.800 --> 00:04.000\nDébut du tutoriel\n")
                bad.writeText("1\n00:10.800 --> 00:09.000\nCadre invalide")
                val (settings, cues) = app.loadCaptions(row, uri(captions), false)
                assertEquals("fr", settings.language)
                val dao = app.database.playback()
                dao.replaceLines(row.id, cues.indexed(row.id, settings.name, settings.language))
                val adjusted = settings.copy(offset = -300, size = 29, contrast = false)
                dao.bind(adjusted)
                assertEquals(adjusted, app.loadCaptions(row, uri(captions), false).first)
                assertTrue(runCatching { app.loadCaptions(row, uri(bad), false) }.isFailure)
                assertEquals(adjusted, dao.attachment(row.id))
                assertEquals(
                    2500,
                    dao.search(captionsQuery("debut tutoriel"))
                        .single { it.mediaId == row.id }
                        .start,
                )
                dao.unbind(row.id)
                assertTrue(
                    dao.search(captionsQuery("debut tutoriel")).none { it.mediaId == row.id }
                )
                assertTrue(file.isFile && file.length() == row.size)
            } finally {
                captions.delete()
                bad.delete()
            }
        }
    }

    @Test
    fun cleaningStorageKeepsImportedOriginalAndPausedFragments() = runBlocking {
        assumeTrue(InstrumentationRegistry.getArguments().getString("kavaStorage") == "yes")
        assumeTrue(File(app.filesDir, ".kava-mobile-synthetic").isFile)
        synthetic { row, file ->
            app.recovered.await()
            val bytes = file.inputStream().use { it.digestBytes() }
            app.catalog.toggleFavorite(row.id)
            val task =
                Media(
                    url = "https://example.org/placeholder",
                    title = "En pause",
                    kind = Kind.AUDIO,
                    phase = Phase.PAUSED,
                )
            val directory = app.files.directory(task.id)
            check(directory.mkdirs())
            val part = File(directory, "part.bin").apply { writeBytes(ByteArray(256)) }
            val share =
                File(
                    file.parentFile,
                    "Kava-" + java.util.UUID.randomUUID().toString().take(12) + ".m4a",
                )
            val transient = java.util.UUID.randomUUID().toString() + "/audio"
            val keep = task.id + "/audio"
            val cache = app.streams.cache.store
            val memberships = mutableListOf<Playlist>()
            try {
                app.catalog.insert(listOf(task))
                repeat(2) { memberships += app.database.staticPlaylist(row.id + it, listOf(row)) }
                share.writeBytes(ByteArray(320))
                for (key in listOf(keep, transient)) {
                    val span = cache.startReadWrite(key, 0, 128L)
                    try {
                        val fragment = cache.startFile(key, 0, 128L)
                        fragment.writeBytes(ByteArray(128))
                        cache.commitFile(fragment, 128L)
                    } finally {
                        cache.releaseHoleSpan(span)
                    }
                }
                val previous = app.storageUsage(false)
                assertTrue(previous.interrupted >= 384)
                assertTrue(previous.extracts >= 320L)
                assertTrue(previous.streaming >= 128L)
                val after = app.storageUsage(true)
                assertTrue(after.interrupted >= 384)
                assertFalse(share.exists())
                assertEquals(128L, cache.getCachedBytes(keep, 0L, 128L))
                assertEquals(0L, cache.getCachedBytes(transient, 0L, 128L))
                assertEquals(256L, part.length())
                assertEquals(row.copy(favorite = true), app.catalog.get(row.id))
                assertEquals(bytes, file.inputStream().use { it.digestBytes() })
                assertEquals(2, app.catalog.playlistsOf(row.id).size)
                assertEquals(task, app.catalog.get(task.id))
            } finally {
                memberships.forEach { app.catalog.removePlaylist(it.id) }
                app.catalog.cancel(task.id)
                share.delete()
                part.delete()
                directory.delete()
                cache.removeResource(keep)
                cache.removeResource(transient)
            }
        }
    }

    @Test
    fun replacementAtTheSameUriCannotBecomeTheOriginalWhileCheckingOrExporting() = runBlocking {
        synthetic { row, file ->
            val bytes = file.readBytes()
            file.appendBytes(byteArrayOf(7))
            val denied = app.checkLocations(listOf(row)).single()
            assertEquals(row.copy(missing = true), denied)
            file.writeBytes(bytes)
            val verified = app.checkLocations(listOf(denied), hash = true).single()
            assertEquals(bytes.sha256(), verified.fileDigest)
            val list = PlaylistSummary(Playlist(name = "Essai"), listOf(verified), 0)
            val plan = preparePortable(listOf(list), mapOf(verified.id to verified))
            val altered = bytes.clone().apply { this[lastIndex] = 9 }
            file.writeBytes(altered)
            val missing = app.checkLocations(listOf(verified)).single()
            assertEquals(verified.copy(missing = true), missing)
            assertEquals(missing, app.catalog.get(row.id))
            assertTrue(offlineReview(listOf(missing)).ready.isEmpty())
            assertTrue(prepareM3u(listOf(missing)).entries.isEmpty())
            val checked = app.checkLocations(listOf(missing), hash = true).single()
            assertEquals(missing, checked)
            assertEquals(1, preparePortable(listOf(list), mapOf(row.id to checked)).excluded)
            val out = File(file.parentFile, file.name + ".zip")
            try {
                val destination = FileProvider.getUriForFile(app, app.packageName + ".clips", out)
                assertTrue(runCatching { app.writePortable(destination, plan) {} }.isFailure)
                assertFalse(out.exists() && out.length() > 0)
            } finally {
                out.delete()
            }
            file.writeBytes(bytes)
            assertEquals(verified, app.checkLocations(listOf(missing)).single())
            assertEquals(verified, app.catalog.get(row.id))
        }
    }

    @Test
    fun deletingAReplacedMediaStoreFileIsBlockedEvenAtTheSameSize() = runBlocking {
        synthetic { _, file ->
            val bytes = file.readBytes()
            val row = Media(
                title = "Essai Kava " + java.util.UUID.randomUUID(),
                url = "", kind = Kind.AUDIO, phase = Phase.RUNNING, hidden = true,
            )
            app.catalog.insert(listOf(row))
            try {
                app.files.publish(row, file, row.candidate(), expectedDigest = bytes.sha256())
                val saved = requireNotNull(app.catalog.get(row.id))
                val uri = android.net.Uri.parse(requireNotNull(saved.uri))
                fun write(data: ByteArray) =
                    requireNotNull(app.contentResolver.openOutputStream(uri, "wt")).use { it.write(data) }
                val altered = bytes.clone().apply { this[lastIndex] = 12 }
                write(altered)
                assertTrue(runCatching { app.files.remove(saved) }.isFailure)
                assertArrayEquals(altered, app.contentResolver.openInputStream(uri)!!.use { it.readBytes() })
                val held = requireNotNull(app.catalog.get(saved.id))
                assertTrue(held.missing)
                assertEquals(saved.fileDigest, held.fileDigest)
                write(bytes)
                val restored = app.checkLocations(listOf(held)).single()
                assertEquals(saved, restored)
                app.files.remove(restored)
                assertNull(app.catalog.get(saved.id))
            } finally {
                val current = app.catalog.get(row.id)
                if (current != null && current.ready && current.fileName.startsWith(row.title)) {
                    val uri = android.net.Uri.parse(requireNotNull(current.uri))
                    app.contentResolver.openOutputStream(uri, "wt")?.use { it.write(bytes) }
                    app.files.remove(app.checkLocations(listOf(current)).single())
                } else if (current != null && !current.ready) app.catalog.cancelTransfer(row.id)
            }
        }
    }

    @Test
    fun inaccessibleDocumentKeepsFingerprintAndEditsNeverChangeOriginalBytesOrDate() = runBlocking {
        synthetic { row, file ->
            val before = file.lastModified()
            val expected = file.inputStream().use { it.digestBytes() }
            val checked = app.checkLocations(listOf(row), hash = true).single()
            assertEquals(expected, checked.fileDigest)
            val undo =
                app.database.applyOverrides(
                    mapOf(row.id to Overrides(row).copy(title = "Correction"))
                )
            val current = requireNotNull(app.catalog.get(row.id))
            assertEquals(expected, current.fileDigest)
            assertEquals("Correction", current.withReadableTags().title)
            app.database.applyOverrides(undo)
            assertEquals(before, file.lastModified())
            assertEquals(expected, file.inputStream().use { it.digestBytes() })
            val hidden = File(file.parentFile, file.name + ".hidden")
            check(file.renameTo(hidden))
            try {
                val missing = app.checkLocations(listOf(checked), hash = true).single()
                assertTrue(missing.missing)
                assertEquals(expected, missing.fileDigest)
                file.writeBytes(ByteArray(row.size.toInt()))
                assertTrue(app.checkLocations(listOf(missing)).single().missing)
                check(file.delete())
                check(hidden.renameTo(file))
                assertFalse(app.checkLocations(listOf(missing)).single().missing)
                assertEquals(checked, app.catalog.get(row.id))
            } finally {
                hidden.delete()
            }
        }
    }

    @Test
    fun aDelayedDecoderClockCannotMoveThePausedFrameDuringQueueEdits() = runBlocking {
        synthetic { row, _ ->
            withContext(Dispatchers.Main) {
                val decoder = androidx.media3.exoplayer.ExoPlayer.Builder(app).build()
                var delayed = 0L
                val lag =
                    object : androidx.media3.common.ForwardingPlayer(decoder) {
                        override fun getContentPosition() = super.getContentPosition() + delayed
                    }
                val session = PrivateSessionPlayer(lag)
                try {
                    session.setMediaItems(
                        listOf(
                            row.copy(id = "a").asPlayerItem(),
                            row.asPlayerItem(),
                            row.copy(id = "c").asPlayerItem(),
                        ),
                        1,
                        1900L,
                    )
                    session.prepare()
                    withTimeout(8000) {
                        while (session.playbackState != Player.STATE_READY) delay(25)
                    }
                    val expected = session.currentPosition
                    delayed = 288L
                    session.moveMediaItem(0, 2)
                    assertEquals(row.id, session.currentMediaItem?.mediaId)
                    assertEquals(expected, session.currentPosition)
                    assertEquals(expected + delayed, lag.contentPosition)
                    assertFalse(session.playWhenReady)
                    delayed = 0L
                    session.seekTo(4120L)
                    withTimeout(8000) {
                        while (session.playbackState != Player.STATE_READY) delay(25)
                    }
                    assertEquals(4120L, session.currentPosition)
                    session.moveMediaItem(2, 0)
                    assertEquals(4120L, session.currentPosition)
                    assertFalse(session.playWhenReady)
                } finally {
                    session.release()
                }
            }
        }
    }

    @Test
    fun controllerUsesOneTimelineForLoopPrivateModeAndTimer() = runBlocking {
        synthetic { row, _ ->
            val future =
                withContext(Dispatchers.Main) {
                    val token = SessionToken(app, ComponentName(app, PlaybackService::class.java))
                    MediaController.Builder(app, token).buildAsync()
                }
            val player = future.get(12, TimeUnit.SECONDS)
            val discreet = app.discreet.value
            val settings = app.listening
            val previous = settings.profiles.value
            val history = app.memory.history.value
            val snapshot = app.memory.last.value
            withContext(Dispatchers.Main) {
                suspend fun await(label: String, test: () -> Boolean) {
                    val ok =
                        withTimeoutOrNull(8000) {
                            while (!test()) delay(25)
                            true
                        }
                    assertTrue(label + " · " + player.playerError?.errorCodeName, ok == true)
                }
                try {
                    app.discreet.value = true
                    settings.profiles.value =
                        previous + (PlaybackCategory.COURSE to PlaybackProfile(speed = 1.25f))
                    player.setMediaItems(
                        listOf(row.asPlayerItem(), row.copy(id = "other-" + row.id).asPlayerItem()),
                        0,
                        0,
                    )
                    player.prepare()
                    player.play()
                    await("lecture") { player.isPlaying && player.currentPosition > 250 }
                    await("masquage") { player.mediaMetadata.title == "Kava" }
                    assertEquals(2, player.mediaItemCount)
                    assertEquals(row.id, player.currentMediaItem?.mediaId)
                    assertEquals(1.25f, player.playbackParameters.speed, .001f)
                    settings.loop.value = Segment(row.id, 250, 1500)
                    player.seekTo(1800)
                    await("boucle") { player.currentPosition in 250..1400 }
                    settings.loop.value = null
                    settings.timer.value = StopPlan(deadline = SystemClock.elapsedRealtime() + 500)
                    await("minuterie") { settings.timer.value == null && !player.playWhenReady }
                    assertTrue(player.currentPosition in 200..5000)
                    assertEquals(history, app.memory.history.value)
                    app.discreet.value = false
                    await("sortie du mode discret") { player.mediaMetadata.title == row.title }
                    val before = player.currentPosition
                    player.seekToNextMediaItem()
                    await("suivant") { player.currentMediaItemIndex == 1 }
                    assertFalse(player.playWhenReady)
                    assertEquals(2, player.mediaItemCount)
                    assertTrue(before > 0)
                    delay(100)
                    assertEquals(snapshot, app.memory.last.value)
                    assertEquals(row.lastPlayed, app.catalog.get(row.id)?.lastPlayed)
                    assertEquals(history, app.memory.history.value)
                } finally {
                    settings.timer.value = null
                    settings.loop.value = null
                    settings.profiles.value = previous
                    app.discreet.value = discreet
                    player.stop()
                    player.clearMediaItems()
                    player.release()
                }
            }
        }
    }
}
