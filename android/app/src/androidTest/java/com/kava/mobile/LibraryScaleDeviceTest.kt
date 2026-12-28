@file:androidx.annotation.OptIn(androidx.media3.common.util.UnstableApi::class)

package com.kava.mobile

import android.net.Uri
import android.os.Bundle
import androidx.media3.common.MediaItem
import androidx.media3.common.Player
import androidx.media3.exoplayer.ExoPlayer
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.system.measureNanoTime
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test

/** Run explicitly on the same QA AVD for both versions. Never reads the device library. */
class LibraryScaleDeviceTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val context = instrumentation.targetContext

    @Test
    fun libraryToPlaylistToSilentDecoder() = runBlocking {
        assumeTrue(InstrumentationRegistry.getArguments().getString("kavaScale") == "yes")
        val file = File.createTempFile("kava-scale", ".wav", context.cacheDir)
        try {
            val bytes = 16_000 * 2 * 3
            file.writeBytes(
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
            for (size in listOf(5000, 25000)) measure(file, size)
        } finally {
            file.delete()
        }
    }

    private suspend fun measure(file: File, size: Int) {
        val uri = Uri.fromFile(file)
        val all =
            List(size) { index ->
                val title = "Lecture " + index.toString().padStart(5, '0')
                Media(
                    id = "track-$index",
                    url = "",
                    title = title,
                    creator = ('A' + index % 26) + " · Créateur",
                    kind = if (index % 4 == 0) Kind.VIDEO else Kind.AUDIO,
                    phase = Phase.READY,
                    imported = true,
                    uri = uri.toString(),
                    fileName = "$title.wav",
                    seconds = 3,
                    completed = size.toLong() - index,
                )
            }
        val lists =
            all.chunked(100).mapIndexed { index, tracks ->
                PlaylistSummary(Playlist(id = "series-$index", name = "Dossier $index"), tracks, 0)
            }
        val query = LibraryFilter(Order.NEW, query = "lecture 00918")
        val artists = LibraryFilter(Order.ARTIST)
        val playlist = PlaylistBrowse(query = "lecture 00918")
        suspend fun timed(label: String, action: suspend () -> Unit) {
            val samples = List(4) { measureNanoTime { action() } / 1000L }
            val median = samples.drop(1).sorted()[1]
            val line =
                "KAVA_SCALE size=$size step=$label coldUs=" + samples[0] + " medianUs=$median"
            instrumentation.sendStatus(0, Bundle().apply { putString("stream", "\n$line\n") })
        }
        timed("search") { assertEquals("track-918", query.applyTo(all).items.single().id) }
        timed("alphabet") {
            val indexed = artists.applyTo(all)
            assertEquals(26, indexed.sections.size)
            val letter = indexed.sections.first { it.letter == 'W' }
            assertTrue(indexed.items[letter.first].creator.startsWith("W"))
            assertEquals('W', indexed.sections.atGridItem(letter.header).letter)
        }
        timed("selection") {
            val selection = TrackSelection()
            selection.toggle("track-918")
            selection.toggle(all.last().id)
            val byId = all.associateBy { it.id }
            selection.retain(byId.keys)
            assertEquals(2, selection.ids.mapNotNull { byId[it] }.size)
        }
        timed("playlist") {
            val hit = playlist.applyTo(lists).single()
            assertEquals("track-918", hit.match?.id)
            assertEquals("series-9", hit.summary.list.id)
            assertEquals(hit.summary.list.id, playlist.applyTo(lists).single().summary.list.id)
        }
        val row = playlist.applyTo(lists).single()
        val audio = row.summary.playable.filter { it.kind == Kind.AUDIO }
        val start = audio.indexOfFirst { it.id == "track-918" }
        assertTrue(start >= 0)
        timed("decoder") {
            withContext(Dispatchers.Main) {
                val decoder = ExoPlayer.Builder(context).build()
                try {
                    decoder.volume = 0f
                    decoder.setMediaItems(
                        audio.map { MediaItem.Builder().setMediaId(it.id).setUri(uri).build() },
                        start,
                        200,
                    )
                    decoder.prepare()
                    decoder.play()
                    withTimeout(8000) {
                        while (
                            decoder.playbackState != Player.STATE_READY ||
                                decoder.currentPosition < 320
                        ) delay(15)
                    }
                    decoder.pause()
                    assertEquals("track-918", decoder.currentMediaItem?.mediaId)
                    assertTrue(decoder.currentPosition >= 320)
                    assertEquals(audio.size, decoder.mediaItemCount)
                } finally {
                    decoder.release()
                }
            }
        }
    }
}
