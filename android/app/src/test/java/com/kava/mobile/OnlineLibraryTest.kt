package com.kava.mobile

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class OnlineLibraryTest {
    private val page = "https://media.example.org/collection"

    @Test
    fun allSharedLinksCanBeReviewedBeforeSplittingBatches() {
        val links = (1..54).map { "$page/$it" }
        assertEquals(links, Links.shared(links.joinToString("\n")))
    }

    @Test
    fun savedArtworkCannotContainSessionParameters() {
        val item =
            Candidate(page, "Tutoriel", thumbnail = "https://cdn.example.org/art?token=private")
        assertEquals("", Media.queued(item, DownloadChoice(), "", 0).thumbnail)
    }

    @Test
    fun adaptiveSourcesRecognizePlayableOnDemandManifests() {
        for ((protocol, ext) in listOf("m3u8_native" to "m3u8", "http_dash_segments" to "mpd")) {
            val format =
                JSONObject(
                    """{"format_id":"720","ext":"mp4","height":720,"vcodec":"avc1","acodec":"mp4a","protocol":"$protocol","url":"https://cdn.example.org/film.$ext"}"""
                )
            assertNotNull(ext, parsePreview(page, format).streamPlan(DownloadChoice()))
            format.put("has_drm", true)
            assertThrows(KavaError::class.java) { parsePreview(page, format) }
        }
    }

    @Test
    fun onlineAndLocalMediaRemainPlayableWhileUnresolvedImportsStayOut() {
        val online = Media(url = page, kind = Kind.VIDEO, title = "Film", phase = Phase.READY)
        val local = online.copy(id = "local", url = "", uri = "content://library/file")
        val missing = local.copy(id = "unknown", uri = null, imported = true)
        val tracks = listOf(online, local, missing)
        assertEquals(listOf(online, local), TrackFilter().applyTo(tracks).playable)
        assertEquals(
            listOf(online, local),
            PlaylistSummary(Playlist(name = "Week-end"), tracks, 0).playable,
        )
    }
}
