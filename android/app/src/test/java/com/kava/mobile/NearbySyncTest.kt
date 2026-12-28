package com.kava.mobile

import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class NearbySyncTest {
    @Test
    fun aSingleHtml5PlayerKeepsItsKeyWithoutAPositionalHintFromChrome() = runBlocking {
        val key = "kava-html5-v1-" + "e".repeat(64)
        val packet = JSONObject()
            .put("id", "a".repeat(32)).put("title", "Concert").put("kind", "video")
            .put("size", 0).put("version", "b".repeat(64)).put("seconds", 900)
            .put("link", "https://example.org/concert").put("videoId", key)
        // Windows analyzes a single player as a track, not a playlist entry.
        val single = NearbyItem.parse(packet)
        val source = requireNotNull(single.candidate)
        assertEquals(key, source.sourcePart)
        assertEquals(1, source.playlistIndex)
        val moved = single.copy(part = 3)
        assertEquals(source.identity(single.kind), moved.candidate?.identity(single.kind))
        val ordinary = single.copy(videoId = "concert-1")
        assertEquals(0, ordinary.candidate?.playlistIndex)
        assertEquals("", ordinary.candidate?.sourcePart)
        assertFalse(ordinary.candidate?.identity(single.kind) == source.identity(single.kind))

        val pages = nearbyRegisterPages(listOf(single, moved.copy(id = "c".repeat(32)))) { kind, offers ->
            assertEquals(1, offers.size)
            offers.map {
                Media(
                    id = "video", url = it.url, title = it.title, kind = kind, phase = Phase.READY,
                    savedLink = true, sourcePart = it.sourcePart, playlistIndex = it.playlistIndex,
                )
            }
        }
        val media = pages.getValue(single.id)
        for (row in listOf(media, media.copy(playlistIndex = 0))) {
            val page = NearbySendPlan(listOf(row.id), mode = NearbyMode.LINKS).page(row)
            val answer = NearbyUpload("d".repeat(32), row, 0, "", "", page).wire()
            assertEquals(key, answer.getString("videoId"))
            assertTrue(answer.getInt("part") > 0)
            val fileOnly = NearbyUpload("d".repeat(32), row, 10, "d".repeat(64), "mp4", "").wire()
            assertFalse(fileOnly.has("videoId") || fileOnly.has("part"))
        }
    }

    @Test
    fun html5IdentitySurvivesAFullOfferWithTheActualSourceIndex() {
        val stamp = "kava-html5-v1-" + "b".repeat(64)
        val media = Media(
            id = "video", url = "https://example.org/show", title = "Exemple", kind = Kind.VIDEO,
            savedLink = true, phase = Phase.READY, sourcePart = stamp, playlistIndex = 3,
        )
        val page = NearbySendPlan(listOf(media.id), mode = NearbyMode.LINKS).page(media)
        assertEquals(media.url, page)
        val offer = NearbyUpload("f".repeat(32), media, 0L, "", "", page).wire()
        assertEquals(3, offer.getInt("part"))
        assertEquals(stamp, offer.getString("videoId"))
        val item = NearbyItem.parse(offer.put("version", "a".repeat(64)))
        assertEquals(stamp, item.candidate?.sourcePart)
        assertEquals(3, item.candidate?.playlistIndex)
    }

    private fun samplePage() = NearbyItem.parse(JSONObject()
        .put("id", "a".repeat(32)).put("title", "Même titre").put("kind", "audio")
        .put("size", 0).put("version", "f".repeat(64)).put("seconds", 900)
        .put("link", "https://example.org/course").put("shared", true))

    @Test
    fun editionAndKindAlwaysTakePrecedenceOverANameOrAnUnverifiedPage() {
        val card = samplePage()
        val item = Media(
            id = "saved", url = card.link, title = card.title, kind = Kind.AUDIO,
            savedLink = true, seconds = 900, phase = Phase.READY,
        )
        val catalog = NearbyCatalog(items = mapOf(card.id to card))
        val linked = NearbyLocal(refs = mapOf(card.id to NearbyRef(item.id, card.version, "")))
        assertEquals(item, nearbyMatched(listOf(item), linked, catalog)[card.id])
        val remixed = item.copy(seconds = 720)
        for (local in listOf(linked, NearbyLocal())) {
            assertTrue(nearbyMatched(listOf(remixed), local, catalog).isEmpty())
        }
        // A file with the same bytes but a different rendition is not a
        // destination for a remote playback bookmark.
        val digest = "d".repeat(64)
        val video = item.copy(
            kind = Kind.VIDEO, fileDigest = digest, uri = "content://test/1", size = 500L
        )
        val local = NearbyLocal(refs = mapOf(card.id to NearbyRef(video.id, card.version, digest)))
        val source = NearbyCatalog(items = mapOf(card.id to card.copy(size = 500, format = "mp3")))
        assertTrue(nearbyMatched(listOf(video), local, source).isEmpty())
    }

    @Test
    fun largePageSelectionsAreSavedInBatchesAndReconciledByIdentityNotRoomOrder() = runBlocking {
        val sample = samplePage()
        val items = List(5_000) {
            sample.copy(
                id = it.toString(16).padStart(32, '0'), link = "https://example.org/course/$it",
                kind = if (it % 2 == 0) Kind.AUDIO else Kind.VIDEO,
            )
        } + sample.copy(id = "b".repeat(32), link = "https://example.org/course/2")
        val batches = mutableListOf<Int>()
        val saved = nearbyRegisterPages(items) { kind, pages ->
            batches.add(pages.size)
            pages.distinctBy { it.url }.map { candidate ->
                Media(
                    id = candidate.url.substringAfterLast('/'), url = candidate.url,
                    title = candidate.title, phase = Phase.READY, savedLink = true, kind = kind,
                )
            }.reversed()
        }
        assertEquals(listOf(2500, 2500), batches.sorted())
        assertEquals(items.size, saved.size)
        for (item in items) assertEquals(item.link, saved[item.id]?.url)
        assertEquals(saved[items[2].id]?.id, saved[items.last().id]?.id)
        assertTrue(runCatching {
            nearbyRegisterPages(items.take(1)) { _, _ -> emptyList() }
        }.isFailure)
    }

    @Test
    fun aPublicLabelNeverCarriesAPathOrCredential() {
        for (value in listOf(
            "C:\\Music\\title", "/storage/emulated/0", "Audio /storage/emulated/0/title.mp3",
            "Cookie: sid", "authorization: anything", "Access_token=1234", "password =test",
            "bearer 123", "www.example.org/song?id=123", "SessionID=abc", "Titre \u202eexecutable",
        )) {
            assertEquals("", value.nearbyPublicText(96))
            assertEquals("", JSONObject().put("title", value).nearbyText("title"))
            val change = NearbyDifference("x", "title", "v", "Test", "", "", value, true)
            assertFalse(change.canSend(value))
        }
        for (value in listOf("AC/DC", "Rock / Pop", "Cookies et thé", "عربي", "Morceau 2026")) {
            assertEquals(value, value.nearbyPublicText(96))
        }
    }

    @Test
    fun missingOrFilteredCorrectionsAreNotExplicitResets() {
        val raw = JSONObject()
            .put("id", "a".repeat(32)).put("title", "Concert").put("kind", "audio")
            .put("size", 0).put("version", "f".repeat(64)).put("seconds", 900)
        assertNull(NearbyItem.parse(raw).customTitle)
        val mixed = NearbyItem.parse(raw.put("customTitle", "https://example.org/track")
            .put("artist", "Cookie: sid").put("tags", JSONArray().put("Solo").put("C:\\Artist")))
        assertNull(mixed.customTitle)
        assertNull(mixed.customArtist)
        assertNull(mixed.sharedTags)
        assertTrue(mixed.artist.isEmpty())
        assertTrue(mixed.tags.isEmpty())
        val clear = NearbyItem.parse(raw.put("customTitle", "").put("artist", "").put("tags", JSONArray()))
        assertEquals("", clear.customTitle)
        assertEquals("", clear.customArtist)
        assertEquals(emptyList<String>(), clear.sharedTags)
        val change = NearbyDifference("x", "title", "v", "Concert", "Solo", "Solo", "", true)
        assertTrue(change.canSend(""))
        assertFalse(change.canSend("  "))
        assertFalse(change.copy(field = "album").canSend("Été"))
        assertFalse(change.copy(field = "tags").canSend("""["Été","été"]"""))
        assertTrue(change.copy(field = "tags").canSend("""["Concert","Solo"]"""))
    }

    @Test
    fun selectionModesNeverAddAFileOrALinkWithoutConsent() {
        val both = NearbyOptions(files = 1, links = 1, together = 1)
        assertEquals(1, both.count(NearbyMode.BOTH))
        assertEquals(1, both.count(NearbyMode.LINKS))
        assertEquals(1, both.count(NearbyMode.COPY))
        val mixed = NearbyOptions(files = 2, links = 2, together = 1)
        assertEquals(3, mixed.count(NearbyMode.BOTH))
        assertEquals(2, mixed.count(NearbyMode.LINKS))
        assertEquals(2, mixed.count(NearbyMode.COPY))
        assertFalse(NearbyOptions(files = 0, links = 1, together = 0).enabled(NearbyMode.COPY))
        assertFalse(NearbyOptions(files = 1, links = 0, together = 0).enabled(NearbyMode.BOTH))
        val media = Media(
            id = "file", title = "Local", url = "https://example.org/kava", kind = Kind.VIDEO,
            uri = "content://test/file", phase = Phase.READY, fileName = "local.mp4",
        )
        for (mode in NearbyMode.entries) {
            val plan = NearbySendPlan(listOf("file"), mode = mode)
            assertEquals(plan, NearbySendPlan.parse(plan.encode()))
            assertEquals(mode != NearbyMode.LINKS, plan.includesCopy(media))
            assertEquals(if (mode == NearbyMode.COPY) "" else media.url, plan.page(media))
            assertEquals("", plan.page(media.copy(url = media.url + "?token=secret")))
            assertFalse(plan.includesCopy(media.copy(uri = null)))
            val previous = JSONObject(plan.encode()).apply { remove("mode"); put("links", true) }
            assertEquals(NearbyMode.BOTH, NearbySendPlan.parse(previous.toString()).mode)
        }
    }

    @Test
    fun receivingAPageAloneNeverClaimsAnUnverifiedLocalFileIsTheSharedEdition() {
        val remote = NearbyItem.parse(JSONObject()
            .put("id", "a".repeat(32)).put("title", "Atelier")
            .put("kind", "video").put("size", 4096).put("version", "f".repeat(64))
            .put("format", "mp4").put("seconds", 62).put("shared", true)
            .put("link", "https://example.org/link")
        )
        val local = Media(
            id = "a", title = remote.title, kind = remote.kind, url = remote.link,
            uri = "content://test/copy", fileName = "file.mp4", size = remote.size,
            phase = Phase.READY, savedLink = true, fileDigest = "b".repeat(64),
        )
        fun matched(digest: String, media: Media, item: NearbyItem = remote) =
            nearbyMatched(listOf(media), NearbyLocal(
                refs = mapOf(item.id to NearbyRef(local.id, remote.version, digest)),
            ), NearbyCatalog(items = mapOf(item.id to item)))[item.id]
        assertNull(matched("", local))
        assertEquals(local, matched(local.fileDigest, local))
        assertNull(matched(local.fileDigest, local.copy(fileDigest = "c".repeat(64))))
        assertNull(matched(local.fileDigest, local, remote.copy(version = "e".repeat(64))))
        val page = local.withoutLocalCopy()
        assertEquals(page, matched("", page))
    }

    @Test
    fun resumingDoesNotOverwriteAnotherPausedSelection() {
        val from = NearbySelection(listOf("a", "b"), NearbyMode.BOTH, listOf("p"), "batch", true)
        assertTrue(from.canReplace(""))
        assertTrue(from.copy(automatic = false).canReplace(from.encoded()))
        assertFalse(from.copy(ids = listOf("a")).canReplace(from.encoded()))
        assertFalse(from.copy(mode = NearbyMode.COPY).canReplace(from.encoded()))
        assertFalse(from.copy(batch = "other").canReplace(from.encoded()))
    }

    @Test
    fun theLatestPhoneBookmarkWinsOnlyForTheSameVerifiedEdition() {
        val item = samplePage().copy(kind = Kind.VIDEO, format = "mp4", size = 2048, stream = true)
        val digest = "d".repeat(64)
        val row = Media(
            id = "local", title = item.title, url = item.link, seconds = 900, kind = item.kind,
            phase = Phase.READY, uri = "content://test/1", size = item.size, fileDigest = digest,
        )
        val ref = NearbyRef(row.id, item.version, digest)
        val local = NearbyLocal(refs = mapOf(item.id to ref)).withPlayback(item.playbackId, 40_000, 100)
        assertEquals(NearbyBookmark(40_000, 100), item.phoneBookmark(local, null))
        assertEquals(NearbyBookmark(40_000, 100), item.phoneBookmark(local, row))
        val replay = row.copy(position = 0, lastPlayed = 200)
        assertEquals(NearbyBookmark(0, 200), item.phoneBookmark(local, replay))
        assertEquals(NearbyBookmark(0, 300), item.phoneBookmark(
            local.withPlayback(item.playbackId, 0, 300), row.copy(position = 65_000, lastPlayed = 200)
        ))
        val different = item.copy(version = "e".repeat(64))
        assertNull(different.phoneBookmark(local, null))
        for (other in listOf(
            row.copy(id = "another"), row.copy(fileDigest = "a".repeat(64)),
            row.copy(size = item.size - 1), row.copy(kind = Kind.AUDIO), row.copy(missing = true),
        )) assertEquals(NearbyBookmark(0, 0), item.phoneBookmark(local, other))
        assertEquals(NearbyBookmark(0, 0), different.phoneBookmark(local, row))
        assertEquals(NearbyBookmark(0, 0), item.phoneBookmark(local.copy(refs = emptyMap()), row))
    }

    @Test
    fun delayedSamplesCannotEraseAnIntentionalReplay() {
        val id = samplePage().playbackId
        val local = NearbyLocal()
            .withPlayback(id, 40_000, 100)
            .withPlayback(id, 0, 300)
            .withPlayback(id, 50_000, 200)
        assertEquals("0", local.playback[id])
        assertEquals("300", local.playback["$id|date"])
    }

    @Test
    fun remotePlaybackOnlyKeepsTheMostRecentTwoHundredPairs() {
        var state = NearbyLocal()
        for (n in 1..240) state = state.withPlayback("pc-$n", n * 1000L, n.toLong())
        state = state.withPlayback("pc-41", 2_500, 500)
        state = state.withPlayback("pc-241", 3_000, 501)
        assertEquals(400, state.playback.size)
        assertNull(state.playback["pc-40"])
        assertNull(state.playback["pc-42|date"])
        assertEquals("2500", state.playback["pc-41"])
        assertEquals("500", state.playback["pc-41|date"])
    }
    @Test
    fun receivedListNamesAlwaysFitThePortableLibrary() {
        val base = "Cours ".repeat(20)
        val name = nearbyListName(base, emptyList())
        assertTrue(name.length <= 80)
        val alternative = nearbyListName(base, listOf(Playlist(name = name)))
        assertTrue(alternative.length <= 80)
        assertTrue(alternative.endsWith("(PC)"))
    }
    @Test
    fun independentAppendsMergeButTwoDifferentReordersNeedBothCopies() {
        val old = listOf("a", "b", "c")
        assertEquals(old + listOf("x", "y"), nearbyMergeOrder(old, old + "x", old + "y"))
        assertEquals(listOf("b", "c", "y"), nearbyMergeOrder(old, listOf("b", "c"), old + "y"))
        assertNull(nearbyMergeOrder(old, listOf("a", "c", "b"), listOf("b", "a", "c")))
        assertNull(nearbyMergeOrder(old, old, listOf("a", "b", "b")))
        // Moving an entry that was removed on the other device is NOT
        // an independent change. Keep the order including the moved song.
        assertNull(nearbyMergeOrder(old, listOf("a", "c"), listOf("a", "c", "b")))
        assertNull(nearbyMergeOrder(old, listOf("b", "a", "c"), listOf("a", "c")))
        assertEquals(listOf("c", "b"), nearbyMergeOrder(old, listOf("b", "c"), listOf("a", "c", "b")))
    }

    @Test
    fun fullOrderComparisonIncludesChangesPastTheFirstScreenAndDifferentLengths() {
        val tracks = (1..5000).map { "track$it" }
        val phone = tracks.take(4997) + listOf(tracks[4998], tracks[4997])
        assertEquals(listOf(4997, 4998, 4999), nearbyChangedRanks(tracks, phone))
        assertEquals(emptyList<Int>(), nearbyChangedRanks(emptyList(), emptyList()))
    }

    @Test
    fun theOfflineCatalogFiltersLocalAndRemoteEditionsWithoutAConnection() {
        val one = NearbyItem.parse(JSONObject()
            .put("id", "a".repeat(32)).put("title", "Été à Montréal")
            .put("kind", "audio").put("size", 256).put("version", "f".repeat(64))
            .put("format", "mp3").put("seconds", 82).put("shared", true))
        val two = one.copy(id = "b".repeat(32), title = "Autre")
        val three = one.copy(id = "c".repeat(32), link = "https://example.org/track", size = 0)
        val source = listOf(one, two, three)
        val here = Media(
            title = "Sur le téléphone", url = "", kind = Kind.AUDIO, uri = "content://test/1", phase = Phase.READY,
        )
        val local = mapOf(one.id to here)
        assertEquals(listOf(one), source.nearbyFilter(local, "montreal ete", NearbyLocation.BOTH))
        assertEquals(listOf(one), source.nearbyFilter(local, "", NearbyLocation.PHONE))
        assertEquals(listOf(two), source.nearbyFilter(local, "", NearbyLocation.PC))
        assertEquals(listOf(three), source.nearbyFilter(local, "ete", NearbyLocation.LINK))
        assertEquals(listOf(one, three), source.nearbyFilter(local, "montreal", NearbyLocation.ALL))
    }

    @Test
    fun positionsAreOnlyOfferedAndFirstMergeNeverOverridesAPhoneEdit() {
        val item = NearbyDifference(
            id = "x", field = "position", version = "version", title = "Cours",
            base = "120000", pc = "90000", phone = "120000", writable = true,
        )
        assertTrue(item.propose)
        assertTrue(item.copy(field = "title", base = null).propose)
        assertTrue(item.copy(field = "title", base = "90000", writable = false).propose)
        assertFalse(item.copy(field = "title").propose)
        assertFalse(item.copy(field = "title", base = "90000").propose)
        assertTrue(item.copy(field = "order", pc = "[1]", phone = "[2]", base = "[3]").propose)
    }

    @Test
    fun cachedCatalogContainsReferencesOnlyAndRejectsUnstableLinks() {
        val card = JSONObject().put("id", "a".repeat(32)).put("title", "Atelier")
            .put("kind", "video").put("size", 4096).put("version", "f".repeat(64))
            .put("format", "mp4").put("seconds", 62).put("shared", true)
            .put("link", "https://example.org/song?token=secret")
        val snapshot = JSONObject().put("version", 1).put("updated", 3000)
            .put("items", JSONArray().put(card)).put("lists", JSONArray())
            .put("batches", JSONArray()).put("policy", JSONObject())
        val item = NearbyCatalog.parse(snapshot).shared.single()
        assertNull(item.candidate)
        assertTrue(item.file)
        assertFalse(item.stream)
        assertTrue(item.asMedia(10L).uri!!.startsWith("kava-nearby://"))
        assertFalse(item.asMedia(10L).availableLocally)
        card.put("id", "C:\\temp\\a.mp4")
        assertTrue(runCatching { NearbyCatalog.parse(snapshot) }.isFailure)
    }

    @Test
    fun aSavedPlanSurvivesInterruptionAndDoesNotContainACredential() {
        val req = NearbySelection(listOf("a", "b"), NearbyMode.BOTH, listOf("p"), "batch")
        assertEquals(req, NearbySelection.decode(req.encoded()))
        val plan = NearbySendPlan(listOf("a", "b"), queuePosition = 10, id = "2".repeat(32))
        val state = NearbyLocal(
            bases = mapOf("x" to "100"), sending = plan.encode(),
            refs = mapOf("p" to NearbyRef("one", "v1", "h")),
            prefs = NearbyPrefs(positions = true, following = setOf("p")),
        )
        val json = state.toJson().toString()
        assertFalse("secret" in json)
        val restored = NearbyLocal.parse(JSONObject(json))
        assertEquals(state, restored)
        assertEquals(plan, NearbySendPlan.parse(restored.sending))
    }
}
