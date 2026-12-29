package com.kava.mobile

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class NearbyPhoneTest {
    private val session = "a".repeat(32)
    private val source = Media(
        id = "phone-video", url = "https://private.example/", title = "Film", kind = Kind.VIDEO,
        seconds = 40, size = 4_194_309L, phase = Phase.READY, uri = "content://private/film",
        fileName = "private.mp4", fileDigest = "c".repeat(64), tags = """["confidentiel"]""",
    )
    private val song = source.copy(
        id = "phone-audio", fileName = "single.WAV", kind = Kind.AUDIO,
        uri = "content://private/song", title = "Single",
    )
    private val playlist = Playlist(id = "songs", name = "Choix")
    private val selection = NearbyPhoneSelection(setOf(source.id), setOf(playlist.id))
    private val stamp = NearbyPhoneStamp(10, 22, source.size, 33, 44)
    private val file = NearbyPhoneFile(source, stamp, session)
    private val requestId = "b".repeat(32)
    private fun request(start: Long = 0, end: Long = 0) =
        JSONObject().put("request", requestId).put("id", file.id)
            .put("version", file.version).put("start", start).put("end", end)

    @Test
    fun onlySelectedLocalTitlesAndCurrentPlaylistMembersArePublishedOnce() {
        val hidden = source.copy(id = "other")
        val bad = listOf(
            song.copy(id = "missing", missing = true),
            song.copy(id = "page", uri = null, savedLink = true),
            song.copy(id = "progress", phase = Phase.SAVING),
            song.copy(id = "remote", uri = "kava-nearby://media/id/version"),
            song.copy(id = "unsupported", fileName = "private.txt"),
            song.copy(id = "temporary", uri = "file:///tmp/secret"),
            song.copy(id = "huge", size = NEARBY_MAX_BYTES + 1L),
        )
        val rows = listOf(source, song, hidden) + bad
        val members = (bad + song + source).mapIndexed { i, row -> Member(playlist.id, row.id, i.toLong()) } +
            Member("other", hidden.id, 0)
        assertTrue(NearbyPhoneSelection().resolve(rows, listOf(playlist), members).isEmpty())
        assertEquals(listOf(source, song), selection.resolve(rows, listOf(playlist), members))
        assertEquals(listOf(source), selection.resolve(rows, listOf(playlist), emptyList()))
        assertEquals(listOf(source), selection.resolve(rows, emptyList(), members))
    }

    @Test
    fun uncheckingOnePlaylistMemberKeepsTheOtherTitlesAndNeverChangesThePlaylist() {
        val first = playlist
        val second = Playlist(id = "another", name = "Favoris", rule = LibraryFilter(Order.NEW, favorites = true).encodeRule(null))
        val rows = listOf(source.copy(favorite = true), song)
        val members = rows.mapIndexed { i, row -> Member(first.id, row.id, i.toLong()) }
        val selection = NearbyPhoneSelection(setOf(source.id), setOf(first.id, second.id))
        val edited = selection.toggleTitle(source.id, inPlaylist = true)
        assertEquals(selection.playlistIds, edited.playlistIds)
        assertEquals(listOf(song), edited.resolve(rows, listOf(first, second), members))
        assertFalse(file.current(source, stamp, edited, listOf(first.id, second.id)))
        val restored = NearbyLocal.parse(NearbyLocal(streaming = edited).toJson()).streaming
        assertEquals(edited, restored)
        val included = restored.toggleTitle(source.id, inPlaylist = true)
        assertEquals(rows, included.resolve(rows, listOf(first, second), members))
        assertTrue(file.current(source, stamp, included, listOf(first.id)))
        assertEquals(listOf(source.id, song.id), members.map { it.mediaId })
    }

    @Test
    fun privateSelectionSurvivesProfileRoundTripWithoutRestartOrCopy() {
        val old = NearbyLocal.parse(JSONObject())
        assertTrue(old.streaming.wholeLibrary)
        assertEquals(NearbyLocal().streaming, old.streaming)
        val chosen = old.copy(streaming = selection)
        val encoded = chosen.toJson()
        assertEquals(chosen, NearbyLocal.parse(encoded))
        assertEquals(old, chosen.copy(streaming = old.streaming))
        assertFalse(encoded.toString().contains(session))
        assertFalse(encoded.toString().contains("private"))
    }

    @Test
    fun oldSelectionNeverExpandsAndTheTwoModesKeepIndependentExclusions() {
        val old = selection.copy(excludedIds = setOf(song.id))
        val legacy = old.toJson().apply { remove("wholeLibrary"); remove("libraryExcludedIds") }
        val migrated = NearbyLocal.parse(JSONObject().put("streaming", legacy)).streaming
        assertEquals(old, migrated)
        assertFalse(migrated.wholeLibrary)
        val all = migrated.copy(wholeLibrary = true).toggleTitle(source.id, inPlaylist = false)
        val future = song.copy(id = "future")
        val rows = listOf(source, song, future, song.copy(id = "incomplete", phase = Phase.SAVING),
            song.copy(id = "inaccessible", missing = true), song.copy(id = "remote", uri = "kava-nearby://media/id/v"))
        assertEquals(listOf(song, future), all.resolve(rows, emptyList(), emptyList()))
        assertFalse(file.current(source, stamp, all, listOf(playlist.id)))
        val saved = NearbyLocal.parse(NearbyLocal(streaming = all).toJson()).streaming
        assertEquals(all, saved)
        assertEquals(old, saved.copy(wholeLibrary = false, libraryExcludedIds = emptySet()))
        assertEquals(listOf(source), saved.copy(wholeLibrary = false).resolve(rows, listOf(playlist),
            listOf(Member(playlist.id, song.id, 0))))
        assertTrue(saved.toggleTitle(source.id, inPlaylist = true).includes(source.id, false))
        assertNull(NearbyUi(local = NearbyLocal(streaming = saved), connected = true, checkedAt = 1).phone)
    }

    @Test
    fun artworkKeyOnlySentAndComputedForCompatiblePcs() {
        val key = "8".repeat(64)
        val legacy = file.wireForPc(false) { error("unexpected cache lookup") }
        assertFalse(legacy.has("artworkKey"))
        assertEquals(key, file.wireForPc(true) { key }.getString("artworkKey"))
    }

    @Test
    fun wholeLibraryFollowsRoomFromEmptyToEmptyWithoutRescanningRetainedFiles() = runBlocking {
        val all = NearbyLocal().streaming.copy(libraryExcludedIds = setOf("private"))
        val publication = NearbyPhonePublication(emptyList(), all) {}
        val checks = mutableListOf<String>()
        suspend fun update(vararg rows: Media) {
            publication.offerLibrary(rows.toList())
            publication.inspectPending { row ->
                checks.add(row.id)
                NearbyPhoneFile(row, stamp, nearbyRandom())
            }
        }
        val hidden = source.copy(id = "private")
        update()
        assertTrue(publication.current.files.isEmpty())
        update(hidden, source)
        val first = publication.current.files.values.single()
        assertEquals(source.id, first.media.id)
        update(hidden, source.copy(position = 456))
        assertSame(first, publication.current.files.values.single())
        update(song, source, hidden)
        assertEquals(2, publication.current.files.size)
        assertSame(first, publication.current.files[first.id])
        assertEquals(listOf(source.id, song.id), checks)
        update(hidden)
        assertTrue(publication.current.files.isEmpty())
        update(source)
        assertNotEquals(first.id, publication.current.files.values.single().id)
    }

    @Test
    fun updatedArtworkRefreshesOnlyThePictureAndNeverReauthorizesARemovedTrack() = runBlocking {
        val publication = NearbyPhonePublication(emptyList(), NearbyLocal().streaming) {}
        publication.offerLibrary(listOf(source, song))
        publication.inspectPending { NearbyPhoneFile(it, stamp, session, artworkKey = "a".repeat(64)) }
        val original = publication.current.files
        val video = original.getValue(file.id)
        val audio = original.values.single { it.media.id == song.id }
        // Progress and a scan of an unchanged file must not restart the connection.
        publication.offerLibrary(listOf(source.copy(position = 1000), song))
        publication.artworkChanged(song.id)
        publication.refreshArtwork { "a".repeat(64) }
        assertSame(original, publication.current.files)
        // A separate cover arrives after the catalogue, with no Room write.
        publication.artworkChanged(song.id)
        publication.refreshArtwork { "b".repeat(64) }
        val fresh = publication.current.files.getValue(audio.id)
        assertSame(video, publication.current.files[file.id])
        assertNotSame(audio, fresh)
        assertEquals(audio.version, fresh.version)
        assertEquals("b".repeat(64), fresh.artworkKey)
        // Changes to the custom document are also noticed by the Room observer.
        publication.offerLibrary(listOf(source, song.copy(customCover = "content://other/cover")))
        publication.refreshArtwork {
            assertEquals("content://other/cover", it.media.customCover)
            "c".repeat(64)
        }
        assertEquals("c".repeat(64), publication.current.files.getValue(audio.id).artworkKey)
        publication.artworkChanged(song.id)
        publication.refreshArtwork {
            publication.offerLibrary(listOf(source))
            "d".repeat(64)
        }
        assertEquals(listOf(video), publication.current.files.values.toList())
    }

    @Test
    fun largeLibraryPublishesInBatchesAndNeverDropsAContinuouslyGrantedPlayer() = runBlocking {
        val rows = List(5_000) { source.copy(id = "track-$it") }
        val all = NearbyLocal().streaming
        val publication = NearbyPhonePublication(emptyList(), all) {}
        publication.offerLibrary(rows)
        var checked = 0
        publication.inspectPending { media ->
            if (checked++ == 100) assertEquals(64, publication.current.files.size)
            NearbyPhoneFile(media, stamp, session)
        }
        assertEquals(5_000, publication.current.files.size)
        val player = publication.current.files.values.last()
        publication.offerLibrary(rows.map { it.copy(position = 42) })
        publication.inspectPending { error("rechecked an identical file") }
        assertSame(player, publication.current.files.getValue(player.id))
        publication.offerLibrary(listOf(song) + rows)
        publication.inspectPending { media ->
            assertEquals(song.id, media.id)
            assertSame(player, publication.current.files.getValue(player.id))
            NearbyPhoneFile(media, stamp, session)
        }
        assertEquals(5_001, publication.current.files.size)
    }

    @Test
    fun reachingTheWireLimitKeepsAnOlderPlayerAndPromotesTheNextFileWhenSpaceOpens() = runBlocking {
        val rows = List(NEARBY_MAX_ITEMS) { source.copy(id = "room-$it") } + source
        val publication = NearbyPhonePublication(listOf(source), NearbyLocal().streaming) {}
        publication.offerLibrary(rows)
        publication.inspectPending(mapOf(source.id to file)) { media ->
            if (media.id == source.id) file else NearbyPhoneFile(media, stamp, session)
        }
        assertEquals(NEARBY_MAX_ITEMS, publication.current.files.size)
        assertSame(file, publication.current.files[file.id])
        val waiting = rows[NEARBY_MAX_ITEMS - 1]
        assertTrue(publication.current.files.values.none { it.media.id == waiting.id })
        publication.offerLibrary(rows.drop(1))
        publication.inspectPending { media ->
            assertEquals(waiting.id, media.id)
            NearbyPhoneFile(media, stamp, session)
        }
        assertEquals(NEARBY_MAX_ITEMS, publication.current.files.size)
        assertSame(file, publication.current.files[file.id])
        assertTrue(publication.current.files.values.any { it.media.id == waiting.id })
    }

    @Test
    fun staleInspectionCannotAuthorizeAFileThatWasRemovedAndReinserted() = runBlocking {
        val publication = NearbyPhonePublication(emptyList(), NearbyLocal().streaming) {}
        publication.offerLibrary(listOf(source))
        publication.inspectPending {
            publication.offerLibrary(emptyList())
            publication.offerLibrary(listOf(source))
            file
        }
        assertTrue(publication.current.files.isEmpty())
        publication.inspectPending { NearbyPhoneFile(it, stamp, nearbyRandom()) }
        assertNotEquals(file.id, publication.current.files.values.single().id)
        publication.offerLibrary(listOf(source.copy(uri = "content://private/replacement")))
        assertTrue(publication.current.files.isEmpty())
        val manual = NearbyPhonePublication(emptyList()) {}
        manual.offerLibrary(listOf(song))
        manual.inspectPending { error("manual selection expanded") }
        assertTrue(manual.current.files.isEmpty())
    }

    @Test
    fun wireOnlyContainsPublicMetadataAndSessionScopedKeys() {
        val unsafe = source.copy(title = source.url, creator = "content://private/identity")
        val card = NearbyPhoneFile(unsafe, stamp, session).wire()
        assertEquals(setOf("id", "version", "title", "creator", "kind", "format", "size", "seconds"),
            card.keys().asSequence().toSet())
        assertTrue(nearbyId.matches(card.getString("id")))
        assertTrue(nearbyDigest.matches(card.getString("version")))
        assertFalse(card.toString().contains("private"))
        assertEquals("Sans titre", card.getString("title"))
        assertEquals("video", card.getString("kind"))
        assertEquals("mp4", card.getString("format"))
        val next = NearbyPhoneFile(source, stamp, "d".repeat(32))
        assertNotEquals(file.id, next.id)
        assertNotEquals(file.version, next.version)
    }

    @Test
    fun verifiedOneTimeCopyCanIdentifyItsPcOriginalAfterTheOfferIsGone() {
        val id = "6".repeat(32)
        val other = "8".repeat(32)
        val ref = NearbyRef(source.id, "e".repeat(64), source.fileDigest)
        fun offer(vararg entries: Pair<String, NearbyRef>): JSONObject {
            val state = NearbyLocal(refs = mapOf(*entries))
            val copies = nearbyPhoneCopies(listOf(source), state, NearbyCatalog())
            return NearbyPhoneFile(source, stamp, session, copies[source.id]).wire()
        }
        val wire = offer(id to ref)
        assertEquals(id, wire.optString("pcId"))
        assertEquals(ref.version, wire.optString("pcVersion"))
        assertFalse(wire.toString().contains(ref.digest))
        assertFalse(offer(id to ref.copy(digest = "0".repeat(64))).has("pcId"))
        assertFalse(offer(id to ref.copy(version = "bad")).has("pcId"))
        assertFalse(offer("private-name" to ref).has("pcId"))
        assertFalse(offer(id to ref, other to ref).has("pcId"))
        assertFalse(offer(id to ref.copy(local = song.id)).has("pcId"))
    }

    @Test
    fun pcReferencesRequireVerifiedCurrentUnambiguousCopies() {
        val pc = NearbyItem.parse(JSONObject().put("id", "9".repeat(32)).put("version", "e".repeat(64))
            .put("title", "Film").put("kind", "video").put("format", "mp4")
            .put("seconds", source.seconds).put("size", source.size))
        val ref = NearbyRef(source.id, pc.version, source.fileDigest)
        fun edition(local: NearbyRef, vararg cards: NearbyItem): JSONObject {
            val catalog = NearbyCatalog(items = cards.associateBy { it.id })
            val state = NearbyLocal(refs = cards.associate { it.id to local })
            val refs = nearbyPhoneCopies(listOf(source), state, catalog)
            return NearbyPhoneFile(source, stamp, session, refs[source.id]).wire()
        }
        assertFalse(edition(ref).has("pcId"))
        assertFalse(edition(ref.copy(digest = ""), pc).has("pcId"))
        assertFalse(edition(ref.copy(digest = "0".repeat(64)), pc).has("pcId"))
        assertFalse(edition(ref.copy(version = "0".repeat(64)), pc).has("pcId"))
        assertFalse(edition(ref, pc, pc.copy(id = "8".repeat(32))).has("pcId"))
        val valid = edition(ref, pc)
        assertEquals(pc.id, valid.getString("pcId"))
        assertEquals(pc.version, valid.getString("pcVersion"))
    }

    @Test
    fun sameSizeSubstitutionChangedDigestAndWithdrawnMembershipFailClosed() {
        val all = listOf(playlist.id)
        assertTrue(file.current(source.copy(position = 30), stamp, selection, emptyList()))
        assertFalse(file.current(source.copy(fileDigest = ""), stamp, selection, all))
        assertFalse(file.current(source.copy(uri = "content://other"), stamp, selection, all))
        assertFalse(file.current(source.copy(missing = true), stamp, selection, all))
        assertFalse(file.current(source, stamp.copy(inode = 99), selection, all))
        assertFalse(file.current(source, stamp.copy(modified = 99), selection, all))
        assertFalse(file.current(source, stamp.copy(changed = 99), selection, all))
        val onlyList = selection.copy(ids = emptySet())
        assertTrue(file.current(source, stamp, onlyList, all))
        assertFalse(file.current(source, stamp, onlyList, emptyList()))
        assertFalse(file.current(null, stamp, selection, all))
    }

    @Test
    fun rangesAreInclusiveBoundedAndNeverAdaptedToAnotherCard() {
        val tail = NearbyPhoneRead.parse(request(source.size - 1L, source.size - 1L), file)
        assertEquals(1, tail.length)
        assertEquals(NEARBY_CHUNK, NearbyPhoneRead.parse(request(1, NEARBY_CHUNK.toLong()), file).length)
        for (bad in listOf(
            request(-1, 0), request(1, 0), request(0, NEARBY_CHUNK.toLong()),
            request(source.size - 1, source.size), request(0, Long.MAX_VALUE),
            request().put("id", nearbyRandom()), request().put("version", "0".repeat(64)),
            request().put("request", "../private"), request().put("start", 0.5),
            request().put("end", "0"),
        )) assertThrows(IllegalArgumentException::class.java) { NearbyPhoneRead.parse(bad, file) }
    }

    @Test
    fun replacementKeepsThePlayersOnlyForStillGrantedIdenticalFiles() {
        val next = "d".repeat(32)
        val kept = NearbyPhoneFile(source.copy(position = 2000), stamp, next, previous = file)
        assertEquals(file.id, kept.id)
        assertEquals(file.version, kept.version)
        val others = listOf(
            NearbyPhoneFile(source, stamp, next),
            NearbyPhoneFile(source.copy(uri = "content://other/item"), stamp, next, previous = file),
            NearbyPhoneFile(source, stamp.copy(inode = 99), next, previous = file),
            NearbyPhoneFile(source, stamp.copy(modified = 77), next, previous = file),
            NearbyPhoneFile(source.copy(fileDigest = nearbyHash("different")), stamp, next, previous = file),
            NearbyPhoneFile(source.copy(id = "another-file"), stamp, next, previous = file),
        )
        for (changed in others) {
            assertNotEquals(file.id, changed.id)
            assertNotEquals(file.version, changed.version)
        }
    }

    @Test
    fun posterRequestsMustIdentifyThePublishedEditionAndCannotMixWithFileRanges() = runBlocking {
        fun artwork() = JSONObject().put("request", requestId).put("id", file.id)
            .put("version", file.version).put("artwork", true)
        val poster = NearbyPhoneRead.parse(artwork(), file)
        assertTrue(poster.artwork)
        assertFalse(NearbyPhoneRead.parse(request(), file).artwork)
        for (bad in listOf(
            artwork().put("id", nearbyRandom()), artwork().put("version", nearbyHash("other")),
            artwork().put("start", 0), artwork().put("end", 5), artwork().put("artwork", "true"),
        )) assertThrows(IllegalArgumentException::class.java) { NearbyPhoneRead.parse(bad, file) }
        val jpeg = byteArrayOf(-1, -40, -1, -32, -1, -39)
        assertArrayEquals(jpeg, poster.checked({ true }) { jpeg })
        assertNull(poster.checked({ true }) { null })
        assertTrue(runCatching { poster.checked({ true }) { byteArrayOf(1, 2) } }.isFailure)
        assertTrue(runCatching { poster.checked({ true }) {
            jpeg + ByteArray(512 * 1024) + jpeg
        } }.isFailure)
        var allowed = true
        assertTrue(runCatching { poster.checked({ allowed }) { allowed = false; jpeg } }.isFailure)
    }

    @Test
    fun losingOnePcGrantKeepsOtherPlayersCopyRightsAndTheReverseShare() {
        val pc = NearbyItem.parse(JSONObject().put("id", "9".repeat(32)).put("version", "e".repeat(64))
            .put("title", "Film").put("kind", "video").put("format", "mp4").put("shared", true)
            .put("stream", true).put("seconds", source.seconds).put("size", source.size))
        val second = pc.copy(id = "8".repeat(32))
        val screen = NearbyUi(
            connected = true, checkedAt = 1, phone = NearbyPhoneStatus(2, published = 2),
            catalog = NearbyCatalog(items = listOf(pc, second).associateBy { it.id }),
        )
        for (code in listOf(403, 404, 409, 410, 412)) {
            val result = screen.playbackFailed(pc.playbackId, NearbyHttp(code))
            assertTrue(result.hasLiveCatalog)
            assertFalse(result.canPlayPc(pc.playbackId))
            assertTrue(result.canPlayPc(second.playbackId))
            assertTrue(result.catalog.items.getValue(pc.id).shared)
            assertEquals(screen.phone, result.phone)
            assertFalse(result.notice.contains("liaison"))
            val stale = pc.copy(version = nearbyHash("old")).playbackId
            assertEquals(screen, screen.playbackFailed(stale, NearbyHttp(code)))
        }
        assertFalse(screen.playbackFailed(pc.playbackId, java.io.IOException()).connected)
        assertFalse(screen.playbackFailed(pc.playbackId, NearbyHttp(401)).connected)
    }

    @Test
    fun editingAPlaylistWithdrawsOnlyItsLostFilesAndNeverAdmitsLaterAdditions() = runBlocking {
        val unknown = source.copy(id = "another")
        val rows = listOf(source, song, unknown)
        fun snapshot(vararg members: Media) = selection.resolve(
            rows, listOf(playlist), members.mapIndexed { i, row -> Member(playlist.id, row.id, i.toLong()) }
        ).associateBy { it.id }
        val visible = snapshot(source, song)
        var woken = 0
        val publication = NearbyPhonePublication(visible.values.toList()) { woken++ }
        publication.inspect(emptyMap(), { visible }, { media, _ -> NearbyPhoneFile(media, stamp, session) })
        val full = publication.current.files
        assertEquals(2, full.size)
        val direct = full.getValue(file.id)
        publication.serve(full) { valid ->
            assertTrue(valid())
            publication.retain(snapshot(unknown))
            assertFalse(valid())
            throw java.io.IOException("cancelled long poll")
        }
        assertEquals(1, woken)
        assertSame(direct, publication.current.files.values.single())
        publication.retain(snapshot(song, unknown))
        assertSame(direct, publication.current.files.values.single())
        publication.retain(mapOf(source.id to source.copy(missing = true)))
        assertTrue(publication.current.files.isEmpty())
        assertTrue(publication.current.complete)
    }

    @Test
    fun failedFileReadAndChangedIdentityRemoveJustThoseGrants() = runBlocking {
        val another = source.copy(id = "second-video")
        val rows = listOf(source, song, another)
        val visible = rows.associateBy { it.id }
        val publication = NearbyPhonePublication(rows) {}
        publication.inspect(emptyMap(), { visible }, { media, _ -> NearbyPhoneFile(media, stamp, session) })
        val granted = publication.current.files.values.associateBy { it.media.id }
        publication.withdraw(granted.getValue(song.id))
        assertEquals(2, publication.current.files.size)
        publication.retain(visible + (another.id to another.copy(uri = "content://other/file")))
        assertSame(granted.getValue(source.id), publication.current.files.values.single())
        assertTrue(runCatching {
            publication.serve(publication.current.files) { throw java.io.IOException("real connection loss") }
        }.isFailure)
    }

    @Test
    fun slowNewFileDoesNotBlockRetainedPlaybackOrAllowRemovedTitlesDuringTheChange() = runBlocking {
        val removed = source.copy(id = "retired")
        val rows = listOf(song, source)
        val old = listOf(source, removed).associate { it.id to NearbyPhoneFile(it, stamp, session) }
        val visible = rows.associateBy { it.id }
        val entered = CompletableDeferred<Unit>()
        val release = CompletableDeferred<Unit>()
        val publication = NearbyPhonePublication(rows) {}
        val checking = launch {
            publication.inspect(old, { visible }, { media, previous ->
                if (media.id == song.id) {
                    entered.complete(Unit)
                    release.await()
                }
                NearbyPhoneFile(media, stamp, "f".repeat(32), previous = previous)
            })
        }
        withTimeout(2_000) {
            entered.await()
            val first = publication.current
            assertFalse(first.complete)
            assertEquals(setOf(file.id), first.files.keys)
            val kept = first.files.getValue(file.id)
            assertEquals(file.version, kept.version)
            publication.serve(first.files) { valid ->
                assertTrue(valid())
                assertArrayEquals(byteArrayOf(7), NearbyPhoneRead.parse(request(), kept).checked(valid) { byteArrayOf(7) })
                release.complete(Unit)
                checking.join()
                assertFalse(valid())
            }
            assertTrue(publication.current.complete)
            assertEquals(2, publication.current.files.size)
            assertSame(kept, publication.current.files.getValue(file.id))
            assertFalse(publication.current.files.containsKey(old.getValue(removed.id).id))
        }
    }

    @Test
    fun removalDuringVerificationCannotBeUndoneByTheFinalSnapshot() = runBlocking {
        val rows = listOf(song, source)
        val visible = rows.associateBy { it.id }
        val publication = NearbyPhonePublication(rows) {}
        publication.inspect(mapOf(source.id to file), { visible }, { media, previous ->
            if (media.id == song.id) publication.retain(visible - source.id)
            NearbyPhoneFile(media, stamp, session, previous = previous)
        })
        assertEquals(song.id, publication.current.files.values.single().media.id)
    }

    @Test
    fun revocationDuringReadDiscardsTheWholeBuffer() = runBlocking {
        val read = NearbyPhoneRead.parse(request(3, 5), file)
        var allowed = true
        val bytes = byteArrayOf(1, 2, 3)
        assertArrayEquals(bytes, read.checked({ allowed }) { bytes })
        assertTrue(runCatching { read.checked({ allowed }) { byteArrayOf(1) } }.isFailure)
        assertTrue(runCatching { read.checked({ allowed }) { allowed = false; bytes } }.isFailure)
        var readAgain = false
        assertTrue(runCatching { read.checked({ allowed }) { readAgain = true; bytes } }.isFailure)
        assertFalse(readAgain)
    }
}
