@file:androidx.annotation.OptIn(androidx.media3.common.util.UnstableApi::class)

package com.kava.mobile

import android.graphics.ImageFormat
import android.media.ImageReader
import android.os.Handler
import android.os.Looper
import androidx.media3.common.C
import androidx.media3.exoplayer.ExoPlayer
import androidx.test.platform.app.InstrumentationRegistry
import java.util.UUID
import kotlinx.coroutines.*
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test

/**
 * Only synthetic variants of one 10-second clip from an explicitly forwarded localhost fixture. The
 * stable catalog identity is a reserved example domain, never requested from the network.
 */
class AdaptivePlaybackTest {
    private val app =
        InstrumentationRegistry.getInstrumentation().targetContext.applicationContext as Kava

    @Test fun direct() = runBlocking { checkVariant("video.mp4", StreamType.DIRECT) }

    @Test fun hls() = runBlocking { checkVariant("video.m3u8", StreamType.HLS) }

    @Test fun dash() = runBlocking { checkVariant("video.mpd", StreamType.DASH) }

    @Test
    fun replacingAnAttachedLinkNeverReadsTheOldMediaCache() = runBlocking {
        val root = InstrumentationRegistry.getArguments().getString("kavaAdaptiveHost").orEmpty()
        assumeTrue(BuildConfig.DEBUG && root.matches(Regex("http://127[.]0[.]0[.]1:[0-9]+")))
        val old = requireNotNull(app.engine.analyze("$root/video.mp4").streamPlan(DownloadChoice()))
        val next =
            requireNotNull(app.engine.analyze("$root/short.mp4").streamPlan(DownloadChoice()))
        assertEquals(old.primary.id, next.primary.id)
        val tag = UUID.randomUUID().toString()
        val candidate = Candidate("https://example.org/$tag", "Cours", seconds = 10L)
        val list = Playlist(name = "Test $tag")
        val card =
            app.database
                .saveOnline(
                    listOf(candidate),
                    old.exact(DownloadChoice()),
                    playlist = list,
                    create = true,
                )
                .single()
        try {
            val first =
                withContext(Dispatchers.Main) {
                    app.streams.prepare(card, old, null, false).apply { attached = true }
                }
            val firstRange = withContext(Dispatchers.IO) { first.read(0, 0L) }
            app.catalog.toggleFavorite(card.id)
            app.catalog.remember(card.id, 3500L, System.currentTimeMillis())
            val newSource =
                candidate.copy(url = "https://example.org/repaired/$tag", title = "Nouvelle source")
            val updated = app.database.updateLink(card.id, newSource, expected = card)
            val second =
                withContext(Dispatchers.Main) {
                    app.streams.discard(card.id)
                    app.streams.prepare(updated, next, null, false)
                }
            val nextRange = withContext(Dispatchers.IO) { second.read(0, 0L) }
            assertTrue(nextRange.total in 1L until firstRange.total)
            assertFalse(firstRange.data.contentEquals(nextRange.data))
            assertTrue(withContext(Dispatchers.IO) { runCatching { first.read(0, 0L) }.isFailure })
            assertTrue(updated.favorite)
            assertEquals(3500L, updated.position)
            assertEquals(card.title, updated.title)
            assertEquals(newSource.url, updated.url)
            assertEquals(listOf(list.id), app.catalog.playlistsOf(card.id))
            assertTrue(runCatching { app.database.updateLink(card.id, candidate, card) }.isFailure)
            play(updated, updated.position)
        } finally {
            withContext(Dispatchers.Main) { app.streams.discard(card.id) }
            app.catalog.forget(card.id)
            app.catalog.removePlaylist(list.id)
        }
    }

    private suspend fun checkVariant(path: String, expected: StreamType) {
        val root = InstrumentationRegistry.getArguments().getString("kavaAdaptiveHost").orEmpty()
        assumeTrue(BuildConfig.DEBUG && root.matches(Regex("http://127[.]0[.]0[.]1:[0-9]+")))
        val preview = app.engine.analyze("$root/$path")
        val source = preview.items.single()
        val plan =
            requireNotNull(preview.streamPlan(DownloadChoice())) {
                "Aucune piste compatible pour $path · " +
                    preview.tracks.map { it.ext to it.stream?.type }
            }
        assertEquals(expected, plan.primary.stream?.type)
        val choice = plan.exact(DownloadChoice())
        val tag = UUID.randomUUID().toString()
        val card = source.copy(url = "https://example.org/$tag", title = "Kava essai $tag")
        val list = Playlist(name = "Test $tag")
        val media =
            app.database.saveOnline(listOf(card), choice, playlist = list, create = true).single()
        val directory = app.files.directory(media.id)
        try {
            val session =
                withContext(Dispatchers.Main) { app.streams.prepare(media, plan, null, false) }
            assertTrue(media.onlineOnly && media.ready)
            play(media, 0)
            app.catalog.toggleFavorite(media.id)
            app.catalog.remember(media.id, 3500, System.currentTimeMillis())
            assertEquals(1, app.database.queueDownload(listOf(card), choice))
            assertEquals(1, app.catalog.claim(media.id))
            val transfer = requireNotNull(app.catalog.get(media.id))
            val output =
                if (plan.adaptive) app.engine.download(source, choice, directory) {}
                else {
                    session.retain()
                    session.download(directory) {}
                }
            app.files.publish(transfer, output.first, output.second)
            withContext(Dispatchers.Main) { app.streams.discard(media.id) }
            val local = requireNotNull(app.catalog.get(media.id))
            assertTrue(local.availableLocally && local.savedLink && local.favorite)
            assertEquals(3500L, local.position)
            assertEquals(listOf(list.id), app.catalog.playlistsOf(media.id))
            assertTrue(local.uri?.startsWith("content://") == true)
            play(local, local.position)
            app.files.remove(local, keepLink = true)
            val online = requireNotNull(app.catalog.get(media.id))
            assertTrue(online.onlineOnly && online.favorite)
            assertEquals(3500L, online.position)
        } finally {
            withContext(Dispatchers.Main) { app.streams.discard(media.id) }
            val current = app.catalog.get(media.id)
            if (current?.availableLocally == true) app.files.remove(current)
            else if (current?.ready == true) app.catalog.forget(media.id)
            else if (current != null) app.catalog.cancelTransfer(media.id)
            app.catalog.removePlaylist(list.id)
            if (directory.name == media.id) directory.deleteRecursively()
        }
    }

    private suspend fun play(media: Media, position: Long) =
        withContext(Dispatchers.Main) {
            val surface = ImageReader.newInstance(320, 180, ImageFormat.PRIVATE, 3)
            var rendered = 0
            surface.setOnImageAvailableListener(
                { sink -> sink.acquireLatestImage()?.use { rendered++ } },
                Handler(Looper.getMainLooper()),
            )
            val decoder = ExoPlayer.Builder(app).setMediaSourceFactory(StreamSources(app)).build()
            try {
                decoder.volume = 0f
                decoder.setVideoSurface(surface.surface)
                decoder.setMediaItem(media.asPlayerItem(), position)
                decoder.prepare()
                decoder.play()
                suspend fun progress(minimum: Long) {
                    val ready =
                        withTimeoutOrNull(25_000) {
                            while (decoder.currentPosition < minimum || rendered == 0) {
                                decoder.playerError?.let { throw it }
                                delay(25)
                            }
                            true
                        }
                    assertTrue(
                        "Image non reçue · " + decoder.currentPosition + " ms",
                        ready == true,
                    )
                    assertTrue(decoder.currentTracks.isTypeSelected(C.TRACK_TYPE_AUDIO))
                    assertTrue(decoder.currentTracks.isTypeSelected(C.TRACK_TYPE_VIDEO))
                    assertNotNull(decoder.audioFormat)
                    assertTrue((decoder.audioDecoderCounters?.renderedOutputBufferCount ?: 0) > 0)
                }
                progress(position + 300)
                decoder.pause()
                rendered = 0
                decoder.seekTo(6000)
                decoder.play()
                progress(6400)
            } finally {
                decoder.release()
                surface.setOnImageAvailableListener(null, null)
                surface.close()
            }
        }
}
