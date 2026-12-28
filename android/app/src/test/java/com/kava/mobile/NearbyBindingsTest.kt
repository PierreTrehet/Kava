package com.kava.mobile

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class NearbyBindingsTest {
    private val digest = "d".repeat(64)
    private val phone = Media(
        id = "phone", title = "Entretien", url = "", uri = "content://test/item", fileName = "a.mp4",
        size = 4096, seconds = 675, kind = Kind.VIDEO, fileDigest = digest, phase = Phase.READY,
        customArtist = "Artiste mobile", tags = """["Personnel"]""", position = 43000,
    )
    private val first = NearbyItem.parse(JSONObject()
        .put("id", "a".repeat(32)).put("version", "f".repeat(64)).put("title", "Entretien")
        .put("kind", "video").put("size", phone.size).put("format", "mp4").put("seconds", phone.seconds)
        .put("shared", true)
    ).copy(
        favorite = true, customTitle = "Édition originale", customArtist = "Artiste A",
        position = 17000, sharedTags = listOf("A"),
    )
    private val second = first.copy(
        id = "b".repeat(32), version = "e".repeat(64), favorite = false,
        customTitle = "Édition B", customArtist = "Artiste B", sharedTags = listOf("B"),
    )
    private val catalog = NearbyCatalog(
        items = listOf(first, second).associateBy { it.id },
        policy = NearbyPolicy(favorites = true, positions = true, metadata = true, writable = true),
    )
    private val local = NearbyLocal(
        prefs = NearbyPrefs(favorites = true, positions = true, metadata = true, writable = true),
        refs = catalog.items.mapValues { (_, item) -> NearbyRef(phone.id, item.version, digest) },
        bases = catalog.items.values.associate { it.id + "|" + it.version + "|favorite" to "false" },
    )

    @Test
    fun oneCopyForTwoSharedIdsMustNotPropagateChangesInEitherDirection() {
        for (favorite in listOf(false, true)) {
            val matches = nearbyMatched(listOf(phone.copy(favorite = favorite)), local, catalog)
            assertEquals(setOf(first.id, second.id), matches.keys)
            // Both copies are still usable for playback. Neither is the unique
            // counterpart of the phone row for favorites, metadata or resume.
            assertEquals(emptyList<NearbyDifference>(), catalog.sharedFields(matches, local))
        }
    }

    @Test
    fun streamedAndLocalEditionsKeepSeparatePositionsWhenTheCopyHasTwoOwners() {
        val recent = local.withPlayback(first.playbackId, 15000, 7000)
        val screen = NearbyUi(
            catalog = catalog, local = recent,
            matches = nearbyMatched(listOf(phone), recent, catalog),
            ambiguousIds = setOf(first.id, second.id),
        )
        assertNull(first.bookmarkDestination(recent, catalog))
        assertNull(second.bookmarkDestination(recent, catalog))
        assertEquals(15000L, screen.remoteBookmark(first)?.millis)
        assertNull(screen.remoteBookmark(second))
        assertEquals(43000L, screen.localPlayback(first)?.position)
        assertEquals(43000L, screen.localPlayback(second)?.position)
    }

    @Test
    fun oldReferencesOrOfferOnlyIdsCannotBlockTheCurrentOwnersBookmark() {
        val recent = local.withPlayback(first.playbackId, 15000, 7000)
        for (other in listOf(second.copy(version = "c".repeat(64)), second.copy(shared = false))) {
            val updated = catalog.copy(items = catalog.items + (second.id to other))
            val screen = NearbyUi(catalog = updated, local = recent, matches = nearbyMatched(listOf(phone), recent, updated))
            assertEquals(recent.refs[first.id], first.bookmarkDestination(recent, updated))
            assertNull(other.bookmarkDestination(recent, updated))
            assertEquals(15000L, screen.localPlayback(first)?.position)
            assertEquals(15000L, screen.remoteBookmark(first)?.millis)
        }
    }

    @Test
    fun resolvingAnAmbiguityCannotUploadEditsAsIfTheyBelongedToTheRemainingId() {
        val matches = nearbyMatched(listOf(phone), local, catalog)
        val bindings = NearbyBindings(catalog, matches)
        assertEquals(setOf(first.id, second.id), bindings.blocked)
        assertTrue(phone.id in bindings.reverse && bindings.reverse[phone.id] == null)
        val retained = mapOf("playlist||order" to "[]", "other|v|title" to "local")
        val bases = (local.bases + retained).toMutableMap()
        bindings.discardStaleBases(bases)
        assertEquals(retained, bases)
        val remaining = catalog.copy(items = mapOf(first.id to first))
        val diff = remaining.sharedFields(matches, local.copy(bases = bases)).single { it.field == "favorite" }
        assertEquals(NearbyChange.CONFLICT, diff.direction)
        assertTrue(diff.propose)
    }

    @Test
    fun anOfferDoesNotBlockTheOneSharedMatchAndASameNameDoesNotMergeFiles() {
        val waiting = second.copy(shared = false)
        val outgoing = catalog.copy(items = listOf(first, waiting).associateBy { it.id })
        val fields = outgoing.sharedFields(nearbyMatched(listOf(phone), local, outgoing), local)
        assertEquals(setOf(first.id), fields.map { it.id }.toSet())
        assertEquals(setOf("favorite", "position", "title", "artist", "tags"), fields.map { it.field }.toSet())
        assertEquals(NearbyChange.PC, fields.single { it.field == "favorite" }.direction)

        val copy = phone.copy(id = "phone2", fileDigest = "9".repeat(64))
        val separate = local.copy(refs = local.refs + (second.id to NearbyRef(copy.id, second.version, copy.fileDigest)))
        val both = catalog.sharedFields(nearbyMatched(listOf(phone, copy), separate, catalog), separate)
        assertEquals(10, both.size)
        assertTrue(both.all { it.localId == (if (it.id == first.id) phone.id else copy.id) })
    }
}
