@file:androidx.annotation.OptIn(androidx.media3.common.util.UnstableApi::class)

package com.kava.mobile

import android.media.MediaMetadataRetriever
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.exoplayer.ExoPlayer
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test

class StreamingDeviceTest {
    private val app =
        InstrumentationRegistry.getInstrumentation().targetContext.applicationContext as Kava

    @Test
    fun optionalHttpsVideoAndAudio() = runBlocking {
        assumeTrue(
            "Opt in to public MDN media samples",
            InstrumentationRegistry.getArguments().getString("kavaHttps") == "yes",
        )
        val base = "https://developer.mozilla.org/shared-assets"
        exercise(app.engine.analyze("$base/videos/flower.mp4"), DownloadChoice(), false)
        exercise(
            app.engine.analyze("$base/audio/t-rex-roar.mp3"),
            DownloadChoice(kind = Kind.AUDIO, audioExt = "mp3"),
            false,
        )
    }

    @Test
    fun separateAvcAndAacStartTogetherThenMuxOffline() = runBlocking {
        val host = InstrumentationRegistry.getArguments().getString("kavaStreamHost").orEmpty()
        assumeTrue(
            "Optional split test server",
            host.matches(Regex("http://127[.]0[.]0[.]1:[0-9]+")),
        )
        val preview =
            parsePreview(
                "$host/test",
                JSONObject(
                    """{"title":"Kava test","formats":[
              {"format_id":"136","url":"$host/video.mp4","ext":"mp4","height":360,"vcodec":"avc1","acodec":"none"},
              {"format_id":"140","url":"$host/sound.m4a","ext":"m4a","vcodec":"none","acodec":"mp4a","abr":128}
            ]}"""
                ),
            )
        exercise(preview, DownloadChoice(), true)
    }

    private suspend fun exercise(preview: Preview, requested: DownloadChoice, split: Boolean) =
        kotlinx.coroutines.coroutineScope {
            val plan = requireNotNull(preview.streamPlan(requested))
            val choice = plan.exact(requested)
            val video = requested.kind == Kind.VIDEO
            val media =
                Media.queued(preview.items.single(), choice, "", System.currentTimeMillis())
                    .copy(progressive = true)
            val directory = app.files.directory(media.id)
            val session =
                withContext(Dispatchers.Main) { app.streams.prepare(media, plan, null, false) }
            session.retain()
            val transfer = async { session.download(directory) {} }
            try {
                withContext(Dispatchers.Main) {
                    val player =
                        ExoPlayer.Builder(app).setMediaSourceFactory(StreamSources(app)).build()
                    try {
                        player.volume = 0f
                        player.setMediaItem(
                            MediaItem.Builder()
                                .setMediaId(media.id)
                                .setUri("$STREAM_SCHEME://media/${media.id}")
                                .build()
                        )
                        player.prepare()
                        player.play()
                        withTimeout(25_000) {
                            while (player.currentPosition < (if (split) 1000 else 120)) {
                                player.playerError?.let { throw it }
                                delay(120)
                            }
                        }
                        assertTrue(player.isPlaying)
                        assertEquals(video, player.currentTracks.isTypeSelected(C.TRACK_TYPE_VIDEO))
                        if (split || !video)
                            assertTrue(player.currentTracks.isTypeSelected(C.TRACK_TYPE_AUDIO))
                        if (split) assertFalse(transfer.isCompleted)
                    } finally {
                        player.release()
                    }
                }
                val (output, _) = transfer.await()
                val info = MediaMetadataRetriever()
                try {
                    info.setDataSource(output.path)
                    assertEquals(
                        video,
                        info.extractMetadata(MediaMetadataRetriever.METADATA_KEY_HAS_VIDEO) == "yes",
                    )
                    if (split || !video)
                        assertEquals(
                            "yes",
                            info.extractMetadata(MediaMetadataRetriever.METADATA_KEY_HAS_AUDIO),
                        )
                    val ms =
                        requireNotNull(
                                info.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)
                            )
                            .toLong()
                    if (split) assertTrue("Duration $ms", ms in 35_800..36_300)
                    else assertTrue("Duration $ms", ms > 120)
                } finally {
                    info.release()
                }
            } finally {
                withContext(Dispatchers.Main) { app.streams.discard(media.id) }
                directory.deleteRecursively()
            }
        }
}
