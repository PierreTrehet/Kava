package com.kava.mobile

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class TransferAcceptanceTest {
    private val page = "https://example.org/film"
    private val item = Candidate(page, "Essai", seconds = 100)

    private fun track(id: String, height: Int = 0, bitrate: Int = 0, bytes: Long = 0) =
        Track(
            id,
            if (height == 0) "m4a" else "mp4",
            height > 0,
            bitrate > 0,
            height,
            bitrate,
            bytes,
            if (height == 0) "aac" else "avc1",
            "",
        )

    @Test
    fun checkedFormatsIncludeNonStreamableTracksAndKeepManualSelection() {
        val preview =
            Preview(
                "Essai",
                listOf(item),
                listOf(
                    track("only", height = 1080, bytes = 25_000_000),
                    track("fr", bitrate = 128, bytes = 1_600_000),
                ),
            )
        val auto = DownloadChoice()
        assertNull(preview.streamPlan(auto))
        val source = item.withPlan(preview.downloadPlan(auto))
        assertEquals(1080, source.sourceHeight)
        assertEquals(1, source.sourceSound)
        assertEquals(26_600_000L, source.estimatedBytes)
        val manual = auto.copy(videoTrack = "only", audioTrack = "fr")
        assertEquals(manual, preview.downloadPlan(manual)?.exact(auto))
        assertNull(preview.downloadPlan(manual.copy(audioTrack = "absent")))
        val disabled = Preview("Essai", listOf(item), listOf(track("silent", height = 360)))
        assertEquals(0, item.withPlan(disabled.downloadPlan(auto)).sourceSound)
    }

    @Test
    fun strictProfilePinsTheFormatSoDisappearanceCannotSilentlyDowngradeIt() {
        val preview =
            Preview(
                "Essai",
                listOf(item),
                listOf(
                    track("v", height = 720),
                    track("low", height = 360),
                    track("a", bitrate = 192),
                    track("too-low", bitrate = 96),
                ),
            )
        val strict =
            TransferProfile("Cours", Kind.VIDEO, Quality.MEDIUM, "mp3", "", "", fallback = false)
        val picked = strict.pinned(preview)!!
        assertEquals("v+a", picked.selector())
        assertNull(preview.copy(tracks = preview.tracks.drop(1)).downloadPlan(picked))
        assertTrue(
            strict.problem(preview.copy(tracks = preview.tracks.drop(1)), emptyList()).isNotEmpty()
        )
        assertEquals("a", strict.copy(kind = Kind.AUDIO).pinned(preview)?.selector())
        assertNull(strict.copy(fallback = true).pinned(preview))
    }

    @Test
    fun actualSourceAndUnknownAudioAreNotGuessedFromTheTarget() {
        val info =
            JSONObject("""{"height":360,"abr":112.9,"acodec":"none","title":"Essai"}""")
                .toCandidate(page)
        assertEquals(360, info.sourceHeight)
        assertEquals(112, info.sourceBitrate)
        assertEquals(0, info.sourceSound)
        assertEquals(-1, JSONObject("""{"title":"Essai"}""").toCandidate(page).sourceSound)
        assertEquals(-1, JSONObject("""{"acodec":"unknown"}""").toCandidate(page).sourceSound)
        val audio = DownloadChoice(Kind.AUDIO, Quality.HIGH)
        val preview =
            Preview("Essai", listOf(item), listOf(track("aac", bitrate = 64, bytes = 800_000)))
        assertTrue(item.withPlan(preview.downloadPlan(audio), audio).estimatedBytes >= 3_200_000)
    }

    @Test
    fun batchSummaryFlagsHigherLowerSilentAndUnknownButNotExpertExceptions() {
        fun completed(height: Int, sound: Int = 1, manual: String = "") =
            Media.queued(item, DownloadChoice(videoTrack = manual), "", 1)
                .copy(
                    actualHeight = height,
                    actualSound = sound,
                    uri = "content://file",
                    phase = Phase.READY,
                )
        val review =
            qualityExceptions(
                listOf(
                    completed(1080),
                    completed(360, 0),
                    completed(0),
                    completed(720),
                    completed(360, 1, "v"),
                    completed(0).copy(phase = Phase.QUEUED),
                )
            )
        assertEquals(1, review.higher)
        assertEquals(1, review.lower)
        assertEquals(1, review.muted)
        assertEquals(1, review.unknown)
        assertEquals(5, review.files)
    }

    @Test
    fun reusableCopyWinsOverLinksAndStaleEditionsRegardlessOfQueryOrder() {
        val local =
            Media.queued(item, DownloadChoice(), "", 2)
                .copy(phase = Phase.READY, completed = 2, uri = "content://1")
        val older = local.copy(id = "older", completed = 1, uri = "content://2")
        val online = local.copy(id = "online", uri = null, savedLink = true, completed = 3)
        val stale = local.copy(id = "missing", missing = true, completed = 4)
        val pending = local.copy(id = "pending", phase = Phase.QUEUED, uri = null, completed = 8)
        for (items in
            listOf(
                listOf(local, older, online, pending, stale),
                listOf(online, older, stale, pending, local),
            )) assertEquals(local.id, reusableCopies(items)[local.identity]?.id)
        assertEquals(online.id, reusableCopies(listOf(stale, online))[online.identity]?.id)
    }
}
