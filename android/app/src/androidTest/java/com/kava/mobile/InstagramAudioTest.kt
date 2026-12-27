package com.kava.mobile

import android.content.ContextWrapper
import android.media.MediaExtractor
import android.media.MediaFormat
import android.media.MediaMetadataRetriever
import android.webkit.CookieManager
import androidx.core.net.toUri
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import java.nio.ByteBuffer
import java.nio.file.Files
import java.security.MessageDigest
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test

/** Offline, opt-in. The production engine, extractor, selectors and FFmpeg run on the device. */
class InstagramAudioTest {
    // Compare encoded samples, not container metadata or just the presence of a track.
    private fun digest(source: File, mimePrefix: String): ByteArray {
        val extractor = MediaExtractor()
        try {
            extractor.setDataSource(source.path)
            val index = (0 until extractor.trackCount).single {
                extractor.getTrackFormat(it).getString(MediaFormat.KEY_MIME)?.startsWith(mimePrefix) == true
            }
            extractor.selectTrack(index)
            val hash = MessageDigest.getInstance("SHA-256")
            val buffer = ByteBuffer.allocate(64 * 1024)
            var packets = 0
            while (true) {
                buffer.clear()
                val bytes = extractor.readSampleData(buffer, 0)
                if (bytes < 0) break
                hash.update(buffer.array(), 0, bytes)
                packets++
                if (!extractor.advance()) break
            }
            check(packets > 0)
            return hash.digest()
        } finally {
            extractor.release()
        }
    }

    @Test
    fun originalAndSeparateAudioAreSavedAndSilentStoriesAreRejected() = runBlocking {
        assumeTrue(BuildConfig.DEBUG && InstrumentationRegistry.getArguments().getString("kavaStoryAudio") == "yes")
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val app = instrumentation.targetContext.applicationContext as Kava
        app.recovered.await()
        val manager = withContext(Dispatchers.Main) { CookieManager.getInstance() }
        assumeTrue(manager.getCookie(INSTAGRAM).isNullOrEmpty() && app.updates.activeFile() == null)
        val inputs = File(app.filesDir, "story-test")
        for (name in listOf("picture.mp4", "sound.m4a", "direct.mp4", "silence.mp4", "direct.mov"))
            check(File(inputs, name).isFile) { "Missing offline fixture $name" }

        val isolated = Files.createTempDirectory(app.cacheDir.toPath(), "story-runtime").toFile()
        val engine = Engine(object : ContextWrapper(app) {
            override fun getNoBackupFilesDir() = isolated
        })
        try {
            // Inject the offline HTTP fixture into a temporary copy of the runtime only.
            val zip = File(isolated, "bundled.zip")
            app.assets.open("yt-dlp").use { src -> zip.outputStream().use { src.copyTo(it) } }
            val entry = File(isolated, "engine/yt-dlp-${BuildConfig.ENGINE_VERSION}")
            check(checkNotNull(entry.parentFile).mkdirs())
            // Android's JSONObject may escape "/" as "\/". A Python string
            // would preserve that backslash, so normalize it before runpy.
            fun literal(path: File) = JSONObject.quote(path.path).replace("\\/", "/")
            entry.writeText(
                "import sys\nsys.path.insert(0, " + literal(zip) + ")\n" +
                    "media_dir = " + literal(inputs) + "\n" +
                    instrumentation.context.assets.open("story_offline.py").bufferedReader().use { it.readText() }
            )
            manager.setCookie(INSTAGRAM, "sessionid=synthetic; Domain=.instagram.com; Path=/; Secure; HttpOnly")
            assertTrue(app.instagram.confirm())
            val tray = "${INSTAGRAM}stories/demo/"
            val preview = runCatching { engine.analyze(tray) }.getOrElse { throw AssertionError("Tray", it) }
            assertEquals(listOf(1, 2, 5, 6), preview.selectable.map { it.index })
            assertEquals(listOf(3, 4), preview.items.filter { it.audioIssue != null }.map { it.index })
            assertEquals(StoryAudioIssue.MUSIC, preview.items[3].audioIssue)
            for (id in listOf(42, 43, 46, 47)) {
                val single = runCatching { engine.analyze("$tray$id/") }.getOrElse { throw AssertionError("Story $id", it) }
                assertTrue(single.allowsAudio && single.allowsVideo)
                if (id == 43) {
                    assertEquals(2, single.tracks.size)
                    assertTrue(single.tracks.any { it.audio && !it.video })
                    assertTrue(single.tracks.any { it.video && !it.audio })
                }
                val track = single.items.single()
                val choice = DownloadChoice()
                val item = Media.queued(track, choice, "", System.currentTimeMillis())
                val dir = app.files.directory(item.id)
                val name = "StoryTest-${item.id}"
                try {
                    app.catalog.insert(listOf(item))
                    assertEquals(1, app.catalog.claim(item.id))
                    val (file, _) = engine.download(track, choice, dir) {}
                    if (id == 47) assertEquals("mov", file.extension)
                    else assertEquals("mp4", file.extension)
                    val publication = runCatching { app.files.publish(item, file, track.copy(title = name)) }
                    val saved = checkNotNull(app.catalog.get(item.id))
                    if (id == 46) {
                        assertEquals(STORY_NO_SOUND, publication.exceptionOrNull()?.message)
                        assertFalse(saved.ready)
                        assertNull(saved.uri)
                        assertFalse(file.exists())
                    } else {
                        publication.getOrThrow()
                        assertTrue(saved.ready)
                        assertTrue(saved.fileName, saved.fileName.endsWith(".mp4"))
                        val uri = checkNotNull(saved.uri).toUri()
                        assertEquals("video/mp4", app.contentResolver.getType(uri))
                        val bytes = app.contentResolver.openInputStream(uri)!!.use { it.readBytes() }
                        if (id != 47) assertArrayEquals(file.readBytes(), bytes)
                        assertEquals("ftyp", String(bytes, 4, 4, Charsets.US_ASCII))
                        assertNotEquals("qt  ", String(bytes, 8, 4, Charsets.US_ASCII))
                        val copy = File(dir, "published.mp4").apply { writeBytes(bytes) }
                        assertArrayEquals("Audio $id", digest(File(inputs, "sound.m4a"), "audio/"), digest(copy, "audio/"))
                        assertArrayEquals("Video $id", digest(File(inputs, "picture.mp4"), "video/"), digest(copy, "video/"))
                        val probe = MediaMetadataRetriever()
                        try {
                            probe.setDataSource(app, uri)
                            assertEquals("yes", probe.extractMetadata(MediaMetadataRetriever.METADATA_KEY_HAS_AUDIO))
                            assertEquals("yes", probe.extractMetadata(MediaMetadataRetriever.METADATA_KEY_HAS_VIDEO))
                        } finally {
                            probe.release()
                        }
                    }
                } finally {
                    val saved = app.catalog.get(item.id)
                    if (saved?.ready == true && saved.fileName.startsWith(name)) app.files.remove(saved)
                    app.catalog.cancel(item.id)
                    dir.deleteRecursively()
                }
            }
            for (id in listOf(44, 45)) {
                val error = runCatching { engine.analyze("$tray$id/") }.exceptionOrNull()
                assertEquals(if (id == 45) STORY_MUSIC else STORY_NO_SOUND, error?.message)
            }
            for (name in listOf("picture.mp4", "silence.mp4")) {
                val error = runCatching { engine.verifyStorySound(File(inputs, name), true) }.exceptionOrNull()
                assertEquals(STORY_NO_SOUND, error?.message)
            }
        } finally {
            withContext(Dispatchers.Main) { app.instagram.forget() }
            isolated.deleteRecursively()
        }
    }
}
