package com.kava.mobile

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class NearbyLibraryTest {
    private val video = NearbyItem.parse(JSONObject()
        .put("id", "a".repeat(32)).put("version", "f".repeat(64)).put("title", "Évasion")
        .put("kind", "video").put("size", 4096L).put("format", "mp4").put("seconds", 600)
        .put("creator", "Atelier").put("stream", true).put("streaming", true))
    private val audio = video.copy(id = "b".repeat(32), kind = Kind.AUDIO, format = "mp3", title = "Forêt")
    private val catalog = NearbyCatalog(items = listOf(video, audio).associateBy { it.id })
    private val live = NearbyUi(connected = true, checkedAt = 1L, catalog = catalog)
    private val phone = Media(
        id = "phone", title = video.title, url = "", uri = "content://test/item", fileName = "a.mp4",
        size = video.size, seconds = video.seconds, kind = Kind.VIDEO, fileDigest = "d".repeat(64),
        phase = Phase.READY, imported = true,
    )

    @Test
    fun streamedMediaIsNeverALocalFileOrTransfer() {
        val item = video.asMedia(12000L)
        assertEquals("PC", item.source)
        assertTrue(item.playable && item.hidden)
        assertFalse(item.availableLocally || item.onlineOnly)
        assertTrue(LibraryFilter(Order.NEW, query = "kava").applyTo(listOf(item)).items.isEmpty())
        assertFalse(video.castableFromPc)
        assertEquals(12000L, item.position)
    }

    @Test
    fun streamingIsNotAReceiptOrASharedSelection() {
        val selection = NearbySelection(listOf(video.id), NearbyMode.COPY)
        assertTrue(catalog.shared.isEmpty())
        assertTrue(selection.cardsIn(catalog, emptyList()).isEmpty())
        assertTrue(selection.copy(batch = "old").cardsIn(catalog, emptyList()).isEmpty())
        val offer = NearbyBatch("now", "Avec accord", "pc", listOf(audio.id),
            emptyList(), null, "waiting", 1000)
        val available = catalog.copy(batches = listOf(offer))
        val batch = selection.copy(ids = listOf(video.id, audio.id), batch = offer.id)
        assertEquals(listOf(audio), batch.cardsIn(available, emptyList()))
    }

    @Test
    fun aCachedCatalogIsNotAConnectionAndCannotTrapTheLibraryOnAnEmptyPage() {
        val shelf = MediaShelf.from(listOf(phone))
        for (ui in listOf(live.copy(connected = false), live.copy(checkedAt = 0L))) {
            assertFalse(ui.hasLiveCatalog)
            assertSame(shelf.library, ui.libraryRows(shelf, LibraryDeviceFilter.PC))
            assertFalse(ui.canPlayPc(video.playbackId))
        }
    }

    @Test
    fun thePhoneKeepsItsOwnRecordsAndOnlyAddsPlayablePcFiles() {
        val page = phone.copy(id = "link", uri = null, url = "https://example.org/v",
            savedLink = true, imported = false)
        val broken = phone.copy(id = "missing", missing = true)
        val shelf = MediaShelf.from(listOf(phone, page, broken))
        val access = video.copy(id = "c".repeat(32), streaming = false, shared = true)
        val batchOnly = access.copy(id = "d".repeat(32), shared = false)
        val disabled = video.copy(id = "e".repeat(32), stream = false)
        val unavailable = video.copy(id = "f".repeat(32), size = 0)
        val rows = listOf(audio, video, access, batchOnly, disabled, unavailable)
        val ui = live.copy(catalog = NearbyCatalog(items = rows.associateBy { it.id }))
        assertTrue(video.streaming)
        assertEquals(setOf(video, audio, access, disabled, unavailable), ui.catalog.browsable.toSet())
        assertEquals(listOf(phone), ui.libraryRows(shelf, LibraryDeviceFilter.PHONE))
        val pc = ui.libraryRows(shelf, LibraryDeviceFilter.PC)
        assertEquals(setOf(video.playbackId, audio.playbackId, access.playbackId), pc.map { it.id }.toSet())
        val all = ui.libraryRows(shelf, LibraryDeviceFilter.ALL)
        assertEquals(shelf.library + pc, all)
        assertEquals(3, shelf.library.size)
        assertEquals(listOf(audio.playbackId), LibraryFilter(Order.TITLE, kind = Kind.AUDIO,
            query = "foret atelier").applyTo(all).items.map { it.id })
        assertEquals(2, LibraryFilter(Order.ARTIST, kind = Kind.VIDEO, query = "evasion atelier")
            .applyTo(all).items.size)
    }

    @Test
    fun onlyAVerifiedLocalEditionHidesTheMatchingPcCard() {
        val ref = NearbyRef(phone.id, video.version, phone.fileDigest)
        val ui = live.copy(local = NearbyLocal(refs = mapOf(video.id to ref)), matches = mapOf(video.id to phone))
        val shelf = MediaShelf.from(listOf(phone))
        assertEquals(listOf(audio.playbackId), ui.libraryRows(shelf, LibraryDeviceFilter.PC).map { it.id })
        assertEquals(listOf(phone.id, audio.playbackId), ui.libraryRows(shelf, LibraryDeviceFilter.ALL).map { it.id })
        for (row in listOf(phone.copy(missing = true), phone.copy(fileDigest = "c".repeat(64)),
            phone.copy(size = 12L), phone.copy(uri = null, url = "https://example.org/s", savedLink = true))) {
            // ui.matches may predate the latest Room emission.
            assertEquals(2, ui.libraryRows(MediaShelf.from(listOf(row)), LibraryDeviceFilter.PC).size)
        }
        val previous = ui.local.copy(refs = mapOf(video.id to ref.copy(version = "c".repeat(64))))
        val changed = ui.copy(local = previous, matches = mapOf(video.id to phone.copy(position = 4000L)))
            .libraryRows(shelf, LibraryDeviceFilter.PC)
        assertEquals(2, changed.size)
        assertEquals(0L, changed.single { it.id == video.playbackId }.position)
    }

    @Test
    fun queueAndBookmarksKeepTheExactEditionWhileWatchingThePc() {
        val state = live.copy(local = NearbyLocal(prefs = NearbyPrefs(positions = true))
            .withPlayback(video.playbackId, 15000, 21000))
        val current = state.streamMedia(video)
        assertEquals(15000L, current.position)
        assertEquals(21000L, current.lastPlayed)
        val changed = video.copy(version = "a".repeat(64), position = 3000)
        assertEquals(0L, state.streamMedia(changed).position)
        assertTrue(state.canPlayPc(current.id))
        assertFalse(state.canPlayPc(changed.playbackId))
        val mixed = listOf(phone, state.streamMedia(audio), current)
        assertEquals(mixed, mixed.libraryQueueFor(phone, state))
        assertEquals(listOf(phone), queueEntries(mixed.map { it.id }, mixed))
        val song = phone.copy(kind = Kind.AUDIO, id = "song")
        assertEquals(listOf(phone), listOf(phone, song).libraryQueueFor(phone, state))
    }

    @Test
    fun artworkIsBoundToTheLiveEditionAndTheCurrentGrant() {
        val card = audio.copy(artwork = true)
        fun ui(row: NearbyItem) = live.copy(catalog = NearbyCatalog(items = mapOf(row.id to row)))
        assertEquals(card, ui(card).posterCard(card.playbackId))
        assertNull(ui(card).copy(connected = false).posterCard(card.playbackId))
        assertNull(ui(card.copy(artwork = false)).posterCard(card.playbackId))
        assertNull(ui(card.copy(version = "e".repeat(64))).posterCard(card.playbackId))
        assertNull(ui(card.copy(stream = false)).posterCard(card.playbackId))
        val withdrawn = ui(card.copy(stream = false))
        assertNull(withdrawn.posterCard(card.playbackId, forPlayback = false))
        val copyOnly = card.copy(shared = true, streaming = false, stream = false)
        assertEquals(copyOnly, ui(copyOnly).posterCard(copyOnly.playbackId, forPlayback = false))
        val offer = NearbyBatch("now", "Avec accord", "pc", listOf(card.id),
            emptyList(), null, "waiting", 1000)
        val offered = withdrawn.copy(catalog = withdrawn.catalog.copy(batches = listOf(offer)))
        assertNotNull(offered.posterCard(card.playbackId, forPlayback = false))
        assertNull(offered.posterCard(card.playbackId))
    }

    @Test
    fun aPhonePlaylistAlwaysNeedsALocalLibraryEntry() {
        val track = live.streamMedia(audio)
        val records = listOf(track, phone).associateBy { it.id }
        val queue = listOf(track.id)
        assertFalse(queue.canSavePlaylist(records))
        assertTrue((queue + phone.id).canSavePlaylist(records))
        assertFalse((queue + "deleted").canSavePlaylist(records))
    }

    @Test
    fun anAutomaticPcQueueFollowsTheNextSelectionAndItsVisibleOrder() {
        val sound = phone.copy(id = "sound", kind = Kind.AUDIO)
        val remoteAudio = live.streamMedia(audio)
        val remoteVideo = live.streamMedia(video)
        val all = listOf(phone, sound, remoteAudio, remoteVideo)
        val ids = all.map { it.id }
        fun reusable(next: List<Media>, ui: NearbyUi = live) =
            QueueOrigin.PC_LIBRARY.reuse(next.libraryQueueFor(remoteAudio, ui), ids.size, ids::get) { true }

        assertTrue(reusable(all))
        assertFalse(reusable(all.filter { it.fromPc }))
        assertFalse(reusable(all.filter { it.kind == Kind.AUDIO }))
        assertFalse(reusable(all.reversed()))
        assertFalse(reusable(all, live.copy(catalog = NearbyCatalog(items = mapOf(audio.id to audio)))))
        assertTrue(reusable(all + sound + phone.copy(id = "broken", missing = true)))
        val disconnected = live.copy(connected = false)
        assertEquals(listOf(sound), all.libraryQueueFor(sound, disconnected))
    }

    @Test
    fun editingRestoringAndDeliberatelyMixingRemainIndependentOfBrowserFilters() {
        val remoteAudio = live.streamMedia(audio)
        val next = listOf(remoteAudio)
        val previous = listOf(phone.id, remoteAudio.id)
        fun keep(origin: QueueOrigin, mixed: Boolean) =
            origin.reuse(next, previous.size, previous::get) { mixed }
        assertTrue(keep(QueueOrigin.EDITED, false))
        assertTrue(keep(QueueOrigin.EDITED, true))
        assertTrue(keep(QueueOrigin.OTHER, true))
        assertFalse(keep(QueueOrigin.OTHER, false))
        assertFalse(keep(QueueOrigin.PC_LIBRARY, true))
    }
}
