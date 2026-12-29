package com.kava.mobile

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class NearbyArtworkCacheTest {
    @get:Rule val cache = TemporaryFolder()
    private val peer = nearbyHash("pair A")
    private val other = nearbyHash("pair B")
    private val picture = testCoverBytes()
    private val key = "c".repeat(64)
    private fun parse(value: Any? = key) = NearbyItem.parse(JSONObject()
        .put("id", "a".repeat(32)).put("version", "b".repeat(64)).put("kind", "audio")
        .put("format", "mp3").put("size", 8192L).put("seconds", 30).put("stream", true)
        .put("streaming", true).put("artwork", true).put("artworkKey", value))
    private val card = parse()
    private fun disk(count: Int = 10, bytes: Long = 1024 * 1024L) =
        NearbyArtworkCache(cache.root, count, bytes) { it.contentEquals(picture) }
    private fun files() = cache.root.walk().filter { it.isFile }.toList()
    private var reads = 0

    private suspend fun read(
        row: NearbyItem = card, pair: String = peer, store: NearbyArtworkCache = disk(),
        allowed: () -> Boolean = { true },
    ) = NearbyArtwork(store).load(row.playbackId, allowed, row.artworkFile(pair)) { reads++; picture }

    @Test
    fun aPlayerAndLibraryRequestTheSameMissingPosterOnlyOnce() = runBlocking {
        val posters = NearbyArtwork(disk())
        val ready = CompletableDeferred<Unit>()
        val file = card.artworkFile(peer)
        val calls = List(4) {
            async(start = CoroutineStart.UNDISPATCHED) {
                posters.load(card.playbackId, { true }, file) {
                    reads++
                    ready.await()
                    picture
                }
            }
        }
        ready.complete(Unit)
        calls.forEach { assertArrayEquals(picture, it.await()) }
        assertEquals(1, reads)
    }

    @Test
    fun optionalCacheKeysAreStrictAndOldPeersRemainUsable() = runBlocking {
        assertEquals(key, card.artworkKey)
        for (value in listOf(null, true, 199, "", key.uppercase(), "../$key", " $key", key.drop(1))) {
            val row = parse(value)
            assertNull(row.artworkKey)
            assertArrayEquals(picture, read(row))
        }
        assertTrue(files().isEmpty())
    }

    @Test
    fun aChangedPictureCannotBeReturnedToAnOldViewEvenWhenPlaybackContinues() {
        val newer = card.copy(artworkKey = "d".repeat(64))
        val view = NearbyUi(connected = true, checkedAt = 1L,
            catalog = NearbyCatalog(items = mapOf(newer.id to newer)))
        assertTrue(view.canPlayPc(card.playbackId))
        assertFalse(view.currentPoster(card, true))
        assertTrue(view.currentPoster(newer, true))
        assertFalse(view.copy(connected = false).currentPoster(newer, false))
        assertFalse(view.copy(checkedAt = 0).currentPoster(newer, false))
        assertFalse(view.copy(catalog = NearbyCatalog()).currentPoster(newer, false))
        assertNull(newer.copy(artwork = false).artworkFile(peer))
    }

    @Test
    fun samePairAndEditionReuseThePictureAcrossInstancesButNeverWhenAccessIsLost() = runBlocking {
        assertArrayEquals(picture, read())
        assertNull(read { false })
        assertArrayEquals(picture, read())
        assertEquals(1, reads)
        assertEquals(1, files().size)
        assertFalse(files().single().path.contains(card.id))
        read(pair = other)
        read(card.copy(id = "d".repeat(32)))
        read(card.copy(version = "d".repeat(64)))
        read(card.copy(artworkKey = "e".repeat(64)))
        assertEquals(5, reads)
    }

    @Test
    fun aCorruptedFileOrFormatFailureDoesNotPoisonTheNextRequest() = runBlocking {
        read()
        val file = files().single()
        file.writeBytes(file.readBytes().also { it[50] = it[50].inc() })
        assertArrayEquals(picture, read())
        assertEquals(2, reads)
        file.writeBytes(ByteArray(3))
        assertArrayEquals(picture, read())
        assertEquals(3, reads)
        file.delete()
        val posters = NearbyArtwork(disk())
        posters.load("bad", { true }, card.artworkFile(peer)) { byteArrayOf(1, 2, 3) }
        assertTrue(files().isEmpty())
    }

    @Test
    fun accessIsCheckedAroundACacheHitAndBeforeSavingAResponse() = runBlocking {
        val posters = NearbyArtwork(disk())
        var live = true
        assertNull(posters.load("revoked", { live }, card.artworkFile(peer)) { live = false; picture })
        assertTrue(files().isEmpty())
        read()
        var allowed = 0
        assertNull(read { ++allowed == 1 })
        assertEquals(1, reads)
    }

    @Test
    fun bothLimitsApplyAcrossPeersAndAHitRefreshesTheEvictionOrder() = runBlocking {
        val shared = disk(2)
        read(store = shared)
        read(pair = other, store = shared)
        read(store = shared)
        read(card.copy(id = "e".repeat(32)), store = shared)
        assertEquals(2, files().size)
        read(store = shared)
        assertEquals(3, reads)
        read(pair = other, store = shared)
        assertEquals(4, reads)
        val single = disk(bytes = picture.size + 64L)
        read(store = single)
        assertEquals(1, files().size)
        val tiny = disk(bytes = 10)
        assertArrayEquals(picture, read(store = tiny))
        assertTrue(files().isEmpty())
    }

    @Test
    fun catalogueRemovalAndUnpairingPurgeOnlyTheirOwnFiles() = runBlocking {
        read()
        read(pair = other)
        val saved = disk()
        saved.keepTitles(peer, NearbyCatalog(items = mapOf(card.id to card)))
        assertEquals(2, files().size)
        saved.keepTitles(peer, NearbyCatalog(items = mapOf(card.id to card.copy(stream = false))))
        assertEquals(1, files().size)
        saved.keepDevices(setOf(other))
        assertEquals(1, files().size)
        saved.keepDevices(emptySet())
        assertTrue(files().isEmpty())
    }

    @Test
    fun aPictureChangePurgesThePreviousVersionAndAnUnavailableCacheDoesNotStopDisplay() = runBlocking {
        read()
        disk().keepTitles(peer, NearbyCatalog(items = mapOf(card.id to card.copy(artworkKey = "e".repeat(64)))))
        assertTrue(files().isEmpty())
        val occupied = cache.newFile("no-directory")
        val unavailable = NearbyArtworkCache(occupied) { true }
        assertArrayEquals(picture, read(store = unavailable))
        assertEquals(0L, occupied.length())
    }
}
