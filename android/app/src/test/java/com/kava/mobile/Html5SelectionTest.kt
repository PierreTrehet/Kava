package com.kava.mobile

import java.io.File
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class Html5SelectionTest {
    private fun JSONObject.selectedPlayer(expected: Candidate): SelectedPlayer {
        val lookup = Html5Lookup(expected)
        val entries = optJSONArray("entries")
        if (entries == null) lookup.accept(this)
        else repeat(entries.length()) { lookup.accept(entries.getJSONObject(it)) }
        return lookup.selected()
    }

    private val page = "https://example.org/post"
    private val common = JSONArray(File("../../shared/kava-html5.fixture.json").readText())

    private fun player(position: Int, path: String, token: String = "discard") =
        JSONObject().apply {
            put("id", "post-$position")
            put("title", "Film ($position)")
            put("webpage_url", page)
            put("playlist_index", position)
            put("playlist_id", "post")
            put("extractor", "html5")
            put("extractor_key", "HTML5MediaEmbed")
            put("url", "https://cdn.example.org/$path?token=$token")
            put("formats", JSONArray().put(JSONObject().put("url", getString("url"))))
        }

    private fun post(vararg players: JSONObject) =
        JSONObject().apply {
            put("_type", "playlist")
            put("id", "post")
            put("extractor", "generic")
            put("entries", JSONArray(players.toList()))
        }

    @Test
    fun portablePlayerKeyMatchesTheWindowsCanonicalFixtures() {
        repeat(common.length()) { i ->
            val row = common.getJSONObject(i)
            val entry = row.getJSONObject("entry")
            val position = entry.getString("id").substringAfterLast('-').toInt()
            entry.put("playlist_index", position)
            val candidate = parsePreview(page, post(entry)).items.single()
            assertEquals(row.getString("name"), row.getString("id"), candidate.sourcePart)
            assertEquals(position, candidate.playlistIndex)
            assertEquals(page, candidate.url)
            assertFalse(candidate.toString().contains("discard"))
        }
    }

    @Test
    fun onlyTheSelectedPlayerFollowsAnInversionEvenWhenPositionIdsAndTitlesAreReused() {
        val first = parsePreview(page, post(player(1, "a.mp4"), player(2, "b.mp4")))
        val saved =
            Media.queued(first.items.last(), DownloadChoice(), "", 1)
                .copy(phase = Phase.READY, savedLink = true, favorite = true, position = 75_000L)
        val moved = parsePreview(page, post(player(1, "b.mp4", "new"), player(2, "a.mp4", "new")))
        assertEquals(saved.identity, moved.items.first().identity(Kind.VIDEO))
        assertNotEquals(saved.identity, moved.items.last().identity(Kind.VIDEO))
        assertNotEquals(saved.identity, moved.items.first().identity(Kind.AUDIO))
        assertEquals(moved.items.first(), saved.confirmedPart(moved.items))
        val incoming = Media.queued(moved.items.first(), saved.choice(), "", 2)
        val promoted = saved.forDownload(incoming)
        assertEquals(saved.id, promoted.id)
        assertTrue(promoted.favorite)
        assertEquals(saved.position, promoted.position)
        assertEquals(saved.queueKey(), promoted.queueKey())
        assertEquals(1, promoted.playlistIndex)
        val list = Playlist(name = "Mes films", manualOrder = true)
        val member = Member(list.id, saved.id, 0L, "known")
        val changes = moved.collectionReview(list, Kind.VIDEO, listOf(saved), listOf(member))
        assertEquals(setOf(1), changes.present)
        assertEquals(setOf(2), changes.additions)
        assertTrue(changes.absent.isEmpty())
        val replaced = parsePreview(page, post(player(1, "a.mp4"), player(2, "c.mp4")))
        assertEquals(
            listOf(saved),
            replaced.collectionReview(list, Kind.VIDEO, listOf(saved), listOf(member)).absent,
        )
        assertThrows(KavaError::class.java) { saved.confirmedPart(replaced.items) }
    }

    @Test
    fun indistinguishableOrMalformedPlayersDoNotFallBackToAReusedPosition() {
        val one = player(1, "file.mp4", "a")
        val two = player(2, "file.mp4", "b")
        assertThrows(KavaError::class.java) { parsePreview(page, post(one, two)) }
        val invalid =
            player(4, "broken").put("formats", JSONArray()).put("url", "file:///data/private")
        val remaining = parsePreview(page, post(one, two, player(3, "usable.webm"), invalid))
        assertEquals(3, remaining.skipped)
        assertEquals(3, remaining.selectable.single().playlistIndex)
        val old =
            Media(
                url = page,
                title = "Film (3)",
                kind = Kind.VIDEO,
                sourcePart = "post-3",
                playlistIndex = 3,
            )
        assertThrows(KavaError::class.java) { old.confirmedPart(remaining.items) }
    }

    @Test
    fun aLegacyPositionNeverPreselectsTheWrongReplacementAndDuplicateButtonsTargetOnlyOneFile() {
        val first = parsePreview(page, post(player(1, "a.mp4"), player(2, "b.mp4")))
        val moved = parsePreview(page, post(player(1, "b.mp4"), player(2, "a.mp4")))
        val saved =
            Media.queued(first.items.last(), DownloadChoice(), "", 1)
                .copy(phase = Phase.READY, uri = "content://original/B")
        val legacy = saved.copy(sourcePart = "post-2")
        val matches = moved.repairPlayers(saved)
        assertEquals(moved.items.first(), matches.suggested)
        val choices = moved.repairPlayers(legacy)
        assertNull(choices.suggested)
        assertEquals(2, choices.options.size)
        assertNull(parsePreview(page, post(player(1, "a.mp4"))).repairPlayers(saved).suggested)
        val movedA = moved.items.last()
        val copies =
            mapOf(
                1 to saved,
                2 to
                    Media.queued(movedA, DownloadChoice(), "", 1)
                        .copy(phase = Phase.READY, savedLink = true),
            )
        assertEquals(saved, copies.selectedCopy(setOf(1)))
        assertNull(copies.selectedCopy(setOf(2)))
        assertNull(copies.selectedCopy(setOf(1, 2)))
    }

    @Test
    fun onlyTheResolvedPlayerIsEligibleAndTheDownloadCannotRetryThePage() {
        val a = player(1, "a.mp4")
        val b =
            player(2, "b.mp4").apply {
                put("additional_urls", JSONArray().put("https://private.example/discard"))
                put("original_url", page)
                put("playlist_webpage_url", page)
                put("description", "token=discard")
                put("title", "Titre https://cdn.example.org/secret?token=discard")
                put("thumbnail", "https://cdn.example.org/image?token=discard")
            }
        val raw = post(a, b)
        val selected = parsePreview(page, raw).items.last()
        assertFalse(selected.toString().contains("discard"))
        val verified = raw.selectedPlayer(selected)
        val payload = JSONObject(verified.stdin())
        assertFalse(payload.has("entries"))
        assertFalse(payload.has("webpage_url"))
        assertFalse(payload.has("original_url"))
        assertFalse(payload.has("additional_urls"))
        assertFalse(payload.has("description"))
        assertFalse(payload.optString("title").contains("discard"))
        assertEquals(selected.sourcePart, payload.getString("id"))
        assertTrue(
            payload.getJSONArray("formats").getJSONObject(0).getString("url").contains("/b.mp4")
        )
        assertThrows(KavaError::class.java) { post(a).selectedPlayer(selected) }
        assertThrows(KavaError::class.java) { post(b, b).selectedPlayer(selected) }
        assertThrows(KavaError::class.java) {
            raw.selectedPlayer(selected.copy(sourcePart = "post-2"))
        }
        assertThrows(KavaError::class.java) {
            post(b.put("is_live", true)).selectedPlayer(selected)
        }
        b.remove("is_live")
        assertThrows(KavaError::class.java) {
            post(b.put("has_drm", true)).selectedPlayer(selected)
        }
    }

    @Test
    fun aPlayerCanMoveBeyondAnOverviewPageAndALateDuplicateMustStillBlockIt() {
        val saved = parsePreview(page, post(player(1, "kept.mp4"))).items.single()
        val prior = (1..500).map { player(it, "movie-$it.mp4") }
        val moved = player(501, "kept.mp4")
        val overview = post(*prior.toTypedArray(), moved)
        val verified = overview.selectedPlayer(saved)
        assertEquals(501, verified.preview.items.single().playlistIndex)
        assertThrows(KavaError::class.java) {
            post(player(1, "kept.mp4"), *prior.toTypedArray(), moved).selectedPlayer(saved)
        }
    }

    @Test
    fun aManifestWithNoFormatTableMustUseTheManifestItselfNotTheTransientTopLevelUrl() {
        val raw =
            player(1, "foreign.mp4").apply {
                remove("formats")
                put("manifest_url", "https://cdn.example.org/source/master.m3u8?token=rotating")
                put("format_id", "hls")
                put("ext", "mp4")
                put("protocol", "m3u8_native")
                put("vcodec", "avc1")
                put("acodec", "mp4a")
            }
        val current = parsePreview(page, raw)
        val verified = raw.selectedPlayer(current.items.single())
        assertEquals(raw.getString("manifest_url"), JSONObject(verified.stdin()).getString("url"))
        assertFalse(verified.stdin().contains("foreign.mp4"))
        val stream = requireNotNull(current.streamPlan(DownloadChoice())).primary.stream
        assertEquals(raw.getString("manifest_url"), stream?.url)
    }

    @Test
    fun aManifestIdentityDoesNotAuthorizeAnUnrelatedFileOnTheSamePlayer() {
        val entry =
            player(1, "fallback.mp4").apply {
                put(
                    "formats",
                    JSONArray(
                        """[
                    {"format_id":"hls","manifest_url":"https://cdn.example.org/a/master.m3u8",
                     "url":"https://cdn.example.org/a/variant.m3u8","protocol":"m3u8_native",
                     "height":360,"ext":"mp4","vcodec":"avc1","acodec":"mp4a"},
                    {"format_id":"other","url":"https://cdn.example.org/b.mp4",
                     "height":720,"ext":"mp4","vcodec":"avc1","acodec":"mp4a"}
                ]"""
                    ),
                )
            }
        val preview = parsePreview(page, entry)
        assertEquals(listOf("hls"), preview.tracks.map { it.id })
        val checked = post(entry).selectedPlayer(preview.items.single())
        assertFalse(checked.stdin().contains("b.mp4"))
        assertEquals("hls", checked.preview.streamPlan(DownloadChoice())!!.primary.id)
    }

    @Test
    fun aSingleEmbeddedPlayerRemainsIdentifiableWhenAnotherIsAddedButDirectSourcesStayDirect() {
        val first =
            player(1, "a.mp4").apply {
                remove("playlist_index")
                remove("playlist_id")
            }
        val only = parsePreview(page, first).items.single()
        val many = parsePreview(page, post(player(1, "other.mp4"), player(2, "a.mp4"))).items
        assertEquals(1, only.playlistIndex)
        assertEquals(only.identity(Kind.VIDEO), many.last().identity(Kind.VIDEO))
        val direct =
            JSONObject(
                """{"id":"post-1","extractor":"generic","url":"https://cdn.example.org/post-1.mp4"}"""
            )
        assertEquals(
            "",
            parsePreview("https://cdn.example.org/post-1.mp4", direct).items.single().sourcePart,
        )
        val episode =
            player(1, "episode.mp3")
                .put("extractor", "generic")
                .put("extractor_key", "Generic")
                .put("id", "episode-b")
        assertEquals("episode-b", parsePreview(page, post(episode)).items.single().sourcePart)
        val independent =
            episode.put("_type", "url").put("webpage_url", "https://media.example.org/episode-b")
        val own = parsePreview(page, post(independent)).items.single()
        assertEquals(0, own.playlistIndex)
        assertEquals("https://media.example.org/episode-b", own.url)
    }
}
