package com.kava.mobile

import java.io.File
import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class NearbyPhoneWebTest {
    @get:Rule val cache = TemporaryFolder()
    private val page = Media(
        id = "bookmark", url = "https://media.example.org/clip", title = "Titre",
        creator = "Artiste", kind = Kind.VIDEO, seconds = 42, phase = Phase.READY,
        savedLink = true, hidden = true, thumbnail = "https://images.example.org/clip.jpg",
    )
    private val local = page.copy(
        id = "download", uri = "content://private/film", size = 777, fileName = "film.mp4",
        fileDigest = "e".repeat(64),
    )
    private val all = NearbyPhoneSelection.initial
    private val stamp = NearbyPhoneStamp(1, 2, local.size, 3, 4)

    @Test
    fun temporaryPrivateRemoteOrAmbiguousLinksNeverBecomePublications() {
        val refused = listOf(
            page.copy(savedLink = false), page.copy(imported = true), page.copy(missing = true),
            page.copy(phase = Phase.RUNNING), page.copy(phase = Phase.ERROR), page.copy(progressive = true),
            page.copy(uri = "kava-nearby://media/other"), page.copy(id = "pc-other"),
            page.copy(url = "https://127.0.0.1/video"), page.copy(url = "https://intranet.local/video"),
            page.copy(url = "https://0x7f.0x0.0x0.0x1/video"),
            page.copy(url = "https://media.example.org/clip?token=secret"),
            page.copy(url = "https://media.example.org/a%2Fb"),
            page.copy(url = "https://media.example.org/%2574oken/value"),
            page.copy(url = "https://redirector.googlevideo.com/abc"),
            page.copy(playlistIndex = 2), page.copy(playlistIndex = -1),
            page.copy(playlistIndex = 1_000_001, sourcePart = "clip"),
            page.copy(playlistIndex = 2, sourcePart = "a/b"),
            page.copy(playlistIndex = 2, sourcePart = "kava-html5-v1-invalid"),
            page.copy(url = "https://www.instagram.com/stories/account/"),
            page.copy(url = "https://www.instagram.com/stories/highlights/12/"),
            page.copy(url = "https://www.youtube.com/playlist?list=PL123"),
            local.copy(uri = null), local.copy(missing = true),
        )
        refused.forEachIndexed { i, item -> assertFalse("Refused case $i", item.phoneStreamable) }
        assertTrue(page.copy(url = "https://www.instagram.com/stories/highlights/12/#kava-story=abc").phoneStreamable)
    }

    @Test
    fun aSavedLibraryPageCanBeSelectedByIdPlaylistOrFullLibrary() {
        // saveOnline hides links from download history, never from the library.
        assertTrue(page.phoneStreamable)
        assertTrue(page.copy(kind = Kind.AUDIO).phoneStreamable)
        assertTrue(page.copy(playlistIndex = 2, sourcePart = "clip_2").phoneStreamable)
        val rows = listOf(page, local.copy(url = "https://media.example.org/other"))
        val list = Playlist(id = "list", name = "Choix")
        val members = listOf(Member(list.id, page.id, 1))
        val manual = NearbyPhoneSelection(playlistIds = setOf(list.id))
        assertEquals(rows, all.resolve(rows, listOf(list), members))
        assertEquals(rows.drop(1), all.toggleTitle(page.id, false).resolve(rows, emptyList(), emptyList()))
        assertEquals(listOf(page), manual.resolve(rows, listOf(list), members))
        assertTrue(manual.toggleTitle(page.id, true).resolve(rows, listOf(list), members).isEmpty())
        assertEquals(listOf(page), NearbyPhoneSelection(setOf(page.id)).resolve(rows, emptyList(), emptyList()))
        assertFalse(manual.toJson().toString().contains(page.url))
    }

    @Test
    fun aSavedPageCanOnlyReuseAnImageBoundToTheSamePageAndPlayer() {
        val old = File(cache.root, "covers/${page.id}.jpg")
        old.parentFile!!.mkdirs()
        old.writeBytes(testCoverBytes())
        assertNull(page.phoneArtworkFile(cache.root))
        val shown = requireNotNull(page.shownArtworkFile(cache.root))
        shown.parentFile!!.mkdirs()
        shown.writeBytes(testCoverBytes())
        assertEquals(shown, page.phoneArtworkFile(cache.root))
        assertNull(page.copy(url = "https://media.example.org/another").phoneArtworkFile(cache.root))
        assertNull(page.copy(playlistIndex = 2, sourcePart = "other").phoneArtworkFile(cache.root))
        assertNull(page.copy(seconds = 105).phoneArtworkFile(cache.root))
        assertNull(page.copy(savedLink = false).phoneArtworkFile(cache.root))
        assertFalse(shown.path.contains("example.org"))
    }

    @Test
    fun onlyAVerifiedFileForTheSamePlayerAndEditionSupersedesABookmark() {
        val entry = NearbyPhoneFile(page, null, nearbyRandom())
        fun visible(vararg files: NearbyPhoneFile) =
            files.associateBy { it.id }.visiblePhoneTitles().values.toList()
        assertEquals(listOf(entry), visible(entry))
        val verified = NearbyPhoneFile(local.copy(seconds = page.seconds + 2), stamp, nearbyRandom())
        assertEquals(listOf(verified), visible(entry, verified))
        for (different in listOf(
            local.copy(seconds = page.seconds + 3), local.copy(sourcePart = "part", playlistIndex = 1),
            local.copy(kind = Kind.AUDIO, fileName = "test.mp3"), local.copy(url = ""),
        )) {
            val file = NearbyPhoneFile(different, stamp, nearbyRandom())
            assertEquals(listOf(entry, file), visible(entry, file))
        }
    }

    @Test
    fun webPayloadIsNegotiatedAndContainsOnlyThePublicLocator() {
        val item = page.copy(
            url = page.url + "?utm_source=private", title = "content://private/film", creator = page.url,
            tags = """["private"]""", folder = "private", customCover = "content://private/art",
            videoTrack = "private", audioTrack = "private", position = 5_000,
        )
        val entry = NearbyPhoneFile(item, null, nearbyRandom())
        assertThrows(IllegalArgumentException::class.java) { entry.wireForPc(true, false) { error("cache lookup") } }
        val wire = entry.wireForPc(false, true) { error("cache lookup") }
        assertEquals("link", wire.getString("format"))
        assertEquals(0L, wire.getLong("size"))
        assertEquals("Sans titre", wire.getString("title"))
        assertEquals("", wire.getString("creator"))
        assertEquals(setOf("id", "version", "title", "creator", "kind", "format", "size", "seconds", "webStream"),
            wire.keys().asSequence().toSet())
        assertEquals(1, wire.getJSONObject("webStream").length())
        assertEquals(page.url, wire.getJSONObject("webStream").getString("url"))
        assertFalse(wire.toString().contains("private"))
        assertFalse(wire.toString().contains("images.example.org"))
        val key = "kava-html5-v1-" + "f".repeat(64)
        for (row in listOf(page.copy(sourcePart = key), page.copy(playlistIndex = 3, sourcePart = "clip-2"))) {
            val web = NearbyPhoneFile(row, null, nearbyRandom()).wire().getJSONObject("webStream")
            assertEquals(row.playlistIndex.coerceAtLeast(1), web.getInt("part"))
            assertEquals(row.sourcePart, web.getString("videoId"))
        }
        val file = NearbyPhoneFile(local, stamp, nearbyRandom()).wireForPc(false, true) { error("cache lookup") }
        assertEquals("mp4", file.getString("format"))
        assertFalse(file.has("webStream"))
        assertFalse(file.toString().contains("example.org"))
        assertEquals(listOf(local), all.resolve(listOf(page, local), emptyList(), emptyList(), webStreaming = false))
    }

    @Test
    fun aPageNeverGrantsBytesAndItsCoverRequiresTheSameEditionBeforeAndAfterReading() = runBlocking {
        val entry = NearbyPhoneFile(page, null, nearbyRandom())
        val query = JSONObject().put("id", entry.id).put("version", entry.version).put("request", nearbyRandom())
        assertThrows(IllegalArgumentException::class.java) {
            NearbyPhoneRead.parse(JSONObject(query.toString()).put("start", 0).put("end", 0), entry)
        }
        val cover = NearbyPhoneRead.parse(query.put("artwork", true), entry)
        val replacement = page.copy(url = "https://media.example.org/other")
        var row = page
        val allowed = { entry.current(row, null, all, emptyList()) }
        assertArrayEquals(testCoverBytes(), cover.checked({ allowed() }) { testCoverBytes() })
        assertTrue(runCatching { cover.checked({ allowed() }) { row = replacement; testCoverBytes() } }.isFailure)
        val same = NearbyPhoneFile(page.copy(position = 456), null, nearbyRandom(), previous = entry)
        assertEquals(entry.id, same.id)
        assertEquals(entry.version, same.version)
        assertEquals(entry.coverIdentity("pc", null), same.coverIdentity("pc", null))
        for (other in listOf(replacement, page.copy(playlistIndex = 2, sourcePart = "another"), page.copy(seconds = 55))) {
            val next = NearbyPhoneFile(other, null, nearbyRandom(), previous = entry)
            assertNotEquals(entry.id, next.id)
            assertNotEquals(entry.version, next.version)
            assertNotEquals(entry.coverIdentity("pc", null), next.coverIdentity("pc", null))
        }
    }

    @Test
    fun onlyTheFullLibraryCanReplaceALinkWithAnotherEditionOrACompletedFile() = runBlocking {
        val grant = NearbyPhonePublication(emptyList(), all) {}
        suspend fun update(row: Media, supportsPages: Boolean = true) {
            grant.offerLibrary(listOf(row, local), webStreaming = supportsPages)
            grant.inspectPending { NearbyPhoneFile(it, if (it.onlineOnly) null else stamp, nearbyRandom()) }
        }
        update(page, false)
        val player = grant.current.files.values.single()
        update(page)
        fun current() = grant.current.files.values.single { it.media.id == page.id }
        val initial = current()
        update(page.copy(position = 124))
        assertSame(initial, current())
        update(page, false)
        assertSame(player, grant.current.files.values.single())
        update(page)
        assertNotEquals(initial.id, current().id)
        val restored = current()
        val changed = page.copy(playlistIndex = 2, sourcePart = "clip")
        update(changed)
        assertNotEquals(restored.id, current().id)
        val replacement = local.copy(id = page.id, uri = "content://private/download")
        update(replacement)
        assertNull(current().page)
        assertFalse(current().wire().has("webStream"))
        update(page.copy(savedLink = false))
        assertSame(player, grant.current.files.values.single())
        val manual = NearbyPhonePublication(listOf(page)) {}
        manual.inspect(emptyMap(), { mapOf(page.id to page) }, { _, _ -> initial })
        assertSame(initial, manual.current.files.values.single())
        manual.retain(mapOf(page.id to changed))
        manual.retain(mapOf(page.id to page))
        assertTrue(manual.current.files.isEmpty())
    }
}
