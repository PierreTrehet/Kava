package com.kava.mobile

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class PlaylistDownloadTest {
    private fun preview(url: String) =
        parsePreview(
            url,
            JSONObject(
                """{"title":"  Concert  ","entries":[{"title":"Ouverture","_type":"url","url":"https://example.org/intro"}]}"""
            ),
        )

    @Test
    fun onlyAnAnalyzedPlaylistSuggestsALocalList() {
        val link = "https://example.org/show"
        assertNull(
            parsePreview(link, JSONObject("""{"title":"Concert"}""")).defaultPlaylist(emptyList())
        )
        val batch =
            Preview(
                "Lot de 2 liens",
                listOf(Candidate(link, "Un"), Candidate("https://example.org/end", "Fin")),
            )
        assertNull(batch.defaultPlaylist(emptyList()))
        val proposal = checkNotNull(preview(link).defaultPlaylist(emptyList()))
        assertEquals("Concert", proposal.name)
        assertEquals(64, proposal.sourceKey.length)
    }

    @Test
    fun preservesHomonymsAndFindsTheRenamedListFromAnotherShareLink() {
        val user = Playlist(name = "Concert")
        val yt = preview("https://www.youtube.com/playlist?list=PLconcert&si=one")
        val local = checkNotNull(yt.defaultPlaylist(listOf(user)))
        assertEquals("Concert (2)", local.name)
        val renamed = local.copy(name = "Mon concert")
        val again = preview("https://music.youtube.com/watch?v=abcdefghijk&list=PLconcert&index=2")
        assertEquals(renamed, again.defaultPlaylist(listOf(user, renamed)))
        assertNotEquals(
            local.sourceKey,
            preview("https://www.youtube.com/playlist?list=PLother")
                .defaultPlaylist(listOf(local))
                ?.sourceKey,
        )
    }
}
