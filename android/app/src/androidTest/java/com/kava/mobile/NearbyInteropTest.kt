@file:androidx.annotation.OptIn(androidx.media3.common.util.UnstableApi::class)

package com.kava.mobile

import android.content.ContentValues
import android.os.Build
import android.provider.MediaStore
import androidx.core.net.toUri
import androidx.media3.common.MediaItem
import androidx.media3.common.Player
import androidx.media3.exoplayer.ExoPlayer
import androidx.test.platform.app.InstrumentationRegistry
import com.google.zxing.BinaryBitmap
import com.google.zxing.DecodeHintType
import com.google.zxing.RGBLuminanceSource
import com.google.zxing.common.HybridBinarizer
import com.google.zxing.qrcode.QRCodeReader
import java.io.File
import java.io.RandomAccessFile
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test

/** Companion of the ignored Rust nearby::lab::android_interop test.
 * An explicit runner argument, a fresh emulator and a private fixture are all required.
 * No runtime build contains a test endpoint or a bypass for certificate pinning.
 */
class NearbyInteropTest {
    private val app get() = InstrumentationRegistry.getInstrumentation().targetContext.applicationContext as Kava

    private fun scan(qr: JSONObject): String {
        val width = qr.getInt("width")
        val cells = qr.getString("cells")
        check(width in 21..177 && cells.length == width * width)
        val scale = 7
        val side = (width + 8) * scale
        val pixels = IntArray(side * side) { index ->
            val x = index % side / scale - 4
            val y = index / side / scale - 4
            if (x in 0 until width && y in 0 until width && cells[y * width + x] == '1')
                android.graphics.Color.BLACK else android.graphics.Color.WHITE
        }
        val source = RGBLuminanceSource(side, side, pixels)
        val bitmap = BinaryBitmap(HybridBinarizer(source))
        return QRCodeReader().decode(bitmap, mapOf(DecodeHintType.PURE_BARCODE to true)).text
    }

    /** Silent, 16-bit PCM fixture made entirely on the emulator. */
    private suspend fun phoneFile(): Media {
        val bytes = 8_000 * 2 * 3
        val wav = ByteBuffer.allocate(44 + bytes).order(ByteOrder.LITTLE_ENDIAN)
            .put("RIFF".toByteArray()).putInt(36 + bytes).put("WAVEfmt ".toByteArray())
            .putInt(16).putShort(1).putShort(1).putInt(8_000).putInt(16_000)
            .putShort(2).putShort(16).put("data".toByteArray()).putInt(bytes).array()
        val scratch = File.createTempFile("silence", ".wav", app.cacheDir)
        scratch.writeBytes(wav)
        val phone = Media(
            url = "", kind = Kind.AUDIO, title = "Essai Android", seconds = 3,
            phase = Phase.RUNNING, hidden = true,
        )
        app.catalog.insert(listOf(phone))
        try {
            app.files.publish(
                phone, scratch, Candidate("", phone.title, "", seconds = 3),
                expectedDigest = nearbyHash(wav),
            )
        } finally { scratch.delete() }
        return requireNotNull(app.catalog.get(phone.id)).also { check(it.availableLocally) }
    }

    private suspend fun checkPlayer(
        media: Media, remote: Boolean, replay: Boolean = false,
    ) = withContext(Dispatchers.Main) {
        val player = ExoPlayer.Builder(app).build()
        try {
            val item = MediaItem.Builder().setMediaId(media.id).setUri(media.uri).build()
            if (remote) player.setMediaSource(app.nearby.source(item))
            else player.setMediaItem(item)
            player.volume = 0f
            player.prepare()
            suspend fun ready() = withTimeout(20_000) {
                while (player.playbackState != Player.STATE_READY) {
                    player.playerError?.let { throw it }
                    delay(100)
                }
            }
            ready()
            check(player.isCurrentMediaItemSeekable)
            val start = media.position.takeIf { it > 0L } ?: 8_000L
            player.seekTo(start)
            player.play()
            ready()
            withTimeout(8_000) {
                while (player.currentPosition < start + 300) {
                    player.playerError?.let { throw it }
                    delay(100)
                }
            }
            player.pause()
            if (replay) player.seekTo(0L)
            val position = player.currentPosition
            if (remote) {
                // Switch the queue before the service receives the old player's
                // discontinuity, as when the user picks another PC stream.
                app.nearby.replacePlayback(player, emptyList())
                app.nearby.remember(media.id, position, false)
            }
            position
        } finally { player.release() }
    }

    @Test
    fun pcPhoneLocalExchange() = runBlocking(Dispatchers.IO) {
        val args = InstrumentationRegistry.getArguments()
        val avdName = args.getString("kavaNearbyLab").orEmpty()
        assumeTrue(avdName in setOf("KavaNearbyQA50", "KavaNearbyQA51", "KavaNearbyQA52"))
        assumeTrue(BuildConfig.DEBUG && Build.HARDWARE in setOf("ranchu", "goldfish"))
        val handoff = File(app.filesDir, "nearby-lab.json")
        check(handoff.isFile && handoff.length() in 64..65536)
        val invitation = runCatching { JSONObject(handoff.readText()) }
            .getOrNull() ?: error("Invalid lab data")
        check(handoff.delete())
        app.recovered.await()
        val vault = NearbyVault(app)
        check(vault.load().isEmpty() && app.catalog.allMedia().isEmpty()) {
            "Use an empty dedicated emulator profile"
        }
        val code = scan(invitation)
        val qr = NearbyInvitation.parse(code)
        val manual = NearbyInvitation.manual(
            invitation.getString("endpoint"), invitation.getString("pin"), invitation.getString("manual")
        )
        check(qr.pin.startsWith(manual.pin) && qr.address == manual.address)
        val wrong = NearbyTransport(app, qr.address, "0".repeat(64))
        try {
            val failure = runCatching { wrong.get("hello") }.exceptionOrNull()
            check(failure is javax.net.ssl.SSLException)
        } finally { wrong.close() }
        val nearby = app.nearby
        nearby.open()
        nearby.request(code, avdName, true).join()
        check(nearby.ui.value.pending != null) { nearby.ui.value.error }
        nearby.confirm()
        val paired = withTimeout(20_000) {
            nearby.ui.first { it.pending == null && !it.working }
        }
        check(paired.connected) { paired.error }
        check(paired.catalog.items.isEmpty())
        val device = vault.load().single()
        check(device.id == paired.device?.id && device.pin == qr.pin)
        // A rejected invitation for another PC must leave the active association intact.
        nearby.manual(manual.address.toString(), "0".repeat(24), "00000000", avdName, false).join()
        val rejected = nearby.ui.value
        check(rejected.error.contains("identité du PC") && rejected.pending == null)
        check(rejected.connected && rejected.device === paired.device && vault.load().single().id == device.id)
        nearby.clearMessage()
        val client = NearbyTransport(app, device)
        try {
            val catalog = withTimeout(20_000) {
                while (nearby.ui.value.catalog.batches.isEmpty()) {
                    delay(150)
                    nearby.reconnect().join()
                }
                nearby.ui.value.catalog
            }
            val interfaceChecks = args.getString("kavaNearbyInterface") == "yes"
            assertEquals(if (interfaceChecks) 2 else 1, catalog.items.size)
            assertEquals(2, catalog.lists.size)
            val card = catalog.shared.single()
            check(card.kind == Kind.VIDEO && card.file && card.stream)
            check(card.size > NEARBY_CHUNK)
            val batch = catalog.batches.single()
            check(batch.origin == "chrome" && batch.ids == listOf(card.id))
            val raw = client.get("catalog").toString()
            check(!raw.contains("private.mp3") && !raw.contains("secret-id") && !raw.contains("pc-clip"))
            check(!raw.contains("access_token") && !raw.contains(device.secret) && !raw.contains("clip.mp4"))
            assertEquals("https://example.org/kava-local-test", card.link)
            assertEquals(card, vault.profile(device).readCatalog().shared.single())
            if (interfaceChecks) {
                val audio = catalog.items.values.single { it.streaming }
                check(!audio.shared && audio.stream && audio.file && audio.kind == Kind.AUDIO)
                check(audio.link.isEmpty() && !audio.castableFromPc)
                val copy = runCatching { client.range(audio, 0, 127, false) }.exceptionOrNull()
                check(copy is NearbyHttp && copy.code == 403)
                val checkFile = runCatching { client.checkedSizes(listOf(audio)) }.exceptionOrNull()
                check(checkFile is NearbyHttp && checkFile.code == 403)
                val denied = NearbyReceive(app, vault.profile(device), client, catalog) {}
                    .review(NearbySelection(listOf(audio.id), NearbyMode.COPY))
                check(!denied.possible && denied.selected.isEmpty())
                NearbyInterface(app).library(card, audio, device)
                check(app.catalog.allMedia().isEmpty())
            }
            val digest = client.checkedSizes(listOf(card)).getValue(card.id)
            val playback = card.asMedia(0)
            val uri = requireNotNull(playback.uri).toUri()
            val partial = nearby.openRange(uri, 173, 399)
            assertEquals(227L, partial.length)
            assertEquals(card.size, partial.total)
            val expected = client.range(card, 173, 399, true)
            assertArrayEquals(expected, partial.input.use { it.readBytes() })
            nearby.media.value = listOf(playback)
            val streamed = checkPlayer(playback, true)
            check(streamed in 8_300L..14_499L)
            check(nearby.media.value.isEmpty())
            withTimeout(5_000) {
                nearby.ui.first { it.local.playback[playback.id] == streamed.toString() }
            }
            val profile = vault.profile(device)
            val at = profile.local.value.playback.getValue("${playback.id}|date").toLong()

            val receive = NearbyReceive(app, profile, client, catalog) {}
            val request = NearbySelection(listOf(card.id), NearbyMode.BOTH, batch = batch.id)
            val plan = receive.review(request)
            assertEquals(card.size, plan.budget.remaining)
            val interrupted = NearbyReceive(app, profile, client, catalog) { step ->
                if (step.done > 0) throw java.io.InterruptedIOException()
            }
            assertTrue(runCatching { interrupted.receive(plan) }.exceptionOrNull() is java.io.InterruptedIOException)
            check(app.catalog.allMedia().isEmpty())
            val scratch = profile.part(digest, card.format)
            assertEquals(NEARBY_CHUNK.toLong(), scratch.length())
            val restore = NearbySelection.decode(profile.local.value.receiving)
            assertEquals(request, restore)
            val remainder = receive.review(restore)
            assertEquals(card.size - NEARBY_CHUNK, remainder.budget.remaining)
            RandomAccessFile(scratch, "rw").use { file ->
                val byte = file.read()
                file.seek(0)
                file.write(byte xor 0x01)
            }
            val corrupt = runCatching { receive.receive(remainder) }.exceptionOrNull()
            check(corrupt is NearbyHttp && corrupt.code == 422)
            check(!scratch.exists() && app.catalog.allMedia().isEmpty())

            scratch.writeBytes(client.range(card, 0, NEARBY_CHUNK.toLong()-1, false))
            assertEquals(1, receive.receive(receive.review(restore)))
            val video = app.catalog.allMedia().single()
            check(video.availableLocally && video.savedLink && video.fileDigest == digest)
            assertEquals(streamed, video.position)
            assertEquals(at, video.lastPlayed)
            val savedUri = requireNotNull(video.uri).toUri()
            assertEquals(digest, app.contentResolver.openInputStream(savedUri)!!.use { it.digestBytes() })
            app.contentResolver.query(
                savedUri, arrayOf(MediaStore.MediaColumns.IS_PENDING), null, null, null
            )!!.use { cursor -> check(cursor.moveToFirst() && cursor.getInt(0) == 0) }
            val names = ContentValues().apply { put(MediaStore.MediaColumns.DISPLAY_NAME, "Renommé.mp4") }
            check(app.contentResolver.update(savedUri, names, null, null) == 1)
            val shelf = MediaShelf.from(app.catalog.allMedia())
            // The PC drops the audio grant after observing the batch receipt. Either
            // catalogue can arrive first. Neither can contain a duplicate of the video.
            val snapshot = nearby.ui.value.copy(local = profile.local.value)
            if (interfaceChecks) {
                val before = snapshot.copy(catalog = catalog)
                val audioId = catalog.items.values.single { it.streaming }.playbackId
                assertEquals(listOf(video.id, audioId), before.libraryRows(shelf, LibraryDeviceFilter.ALL).map { it.id })
                assertEquals(audioId, before.libraryRows(shelf, LibraryDeviceFilter.PC).single().id)
            }
            val latest = withTimeout(10_000) {
                var published = client.freshCatalog()
                while (published.items.values.any { it.streaming }) {
                    delay(150)
                    published = client.freshCatalog()
                }
                published
            }
            check(latest.batches.isEmpty() && latest.shared.size == 1)
            val linked = snapshot.copy(catalog = latest)
            assertEquals(video.id, linked.libraryRows(shelf, LibraryDeviceFilter.ALL).single().id)
            assertEquals(video.id, linked.libraryRows(shelf, LibraryDeviceFilter.PHONE).single().id)
            check(linked.libraryRows(shelf, LibraryDeviceFilter.PC).isEmpty())
            val repeated = NearbyReceive(app, profile, client, latest) {}
            val duplicate = repeated.review(
                request.copy(batch = "", lists = listOf(latest.lists.first().id))
            )
            assertEquals(0L, duplicate.budget.remaining)
            assertEquals(1, duplicate.duplicates)
            repeated.receive(duplicate)
            check(app.catalog.allMedia().size == 1 && app.catalog.allPlaylists().size == 1)

            // File tags and PC labels can differ. Only personal overrides and
            // labels are shared. A cleared correction must not reappear.
            val native = requireNotNull(app.catalog.get(video.id)).copy(
                title = "Titre du fichier", artist = "Artiste du fichier", album = "Album du fichier",
                customArtist = "Correction locale",
            )
            app.catalog.updateNearby(native)
            profile.update { it.copy(prefs = NearbyPrefs(
                favorites = true, positions = true, metadata = true, writable = true,
                following = latest.lists.map { it.id }.toSet(),
            )) }
            fun sync(active: String? = null) = NearbySync(
                app, profile, client, NearbyCatalog.parse(client.get("catalog"))
            ) { active }
            val baseline = sync().run()
            assertEquals(0, baseline.pendingLists)
            assertTrue(baseline.issues.none { it.field == "title" || it.field == "album" })
            val artist = baseline.issues.single { it.field == "artist" }
            assertEquals("Correction locale", artist.phone)
            assertEquals("", artist.pc)
            sync().resolve(artist, true)
            val cleared = requireNotNull(app.catalog.get(video.id))
            assertEquals("", cleared.customArtist)
            assertEquals("Artiste du fichier", cleared.artist)
            assertEquals("Album du fichier", cleared.album)
            assertTrue(sync().run().issues.none { it.field == "artist" })
            assertEquals("", NearbyCatalog.parse(client.get("catalog")).shared.single().artist)
            check(app.catalog.allMedia().size == 1 && app.catalog.allPlaylists().size == 2)
            for (list in app.catalog.allPlaylists()) {
                assertEquals(video.id, app.catalog.members(list.id).single().mediaId)
                check(nearbyDigest.matches(list.sourceKey.orEmpty()))
            }
            val position = baseline.issues.single { it.field == "position" }
            assertEquals(streamed.toString(), position.phone)
            assertEquals(at, position.phoneTime)
            for (playing in listOf(video.id, card.playbackId)) {
                val active = runCatching { sync(playing).resolve(position, true) }.exceptionOrNull()
                check(active is NearbyHttp && active.code == 423)
                assertEquals(streamed, app.catalog.get(video.id)?.position)
            }
            app.catalog.finished(video.id, true)
            val completed = sync().run().issues.single { it.field == "position" }
            assertEquals("0", completed.phone)
            val stale = runCatching { sync().resolve(position, true) }.exceptionOrNull()
            check(stale is NearbyHttp && stale.code == 409)
            sync().resolve(completed, true)
            assertEquals(9000L, app.catalog.get(video.id)?.position)
            assertFalse(requireNotNull(app.catalog.get(video.id)).finished)
            // Both sides moved after agreeing on 9 s. A deliberate return to the
            // start of the verified local copy must beat the older stream sample.
            val replayed = checkPlayer(requireNotNull(app.catalog.get(video.id)), false, replay = true)
            assertEquals(0L, replayed)
            app.catalog.remember(video.id, replayed, System.currentTimeMillis())
            val other = client.post("sync", JSONArray().put(position.patch("6000")))
            assertEquals(200, other.getJSONArray("results").getInt(0))
            val conflict = sync().run().issues.single { it.field == "position" }
            assertEquals(NearbyChange.CONFLICT, conflict.direction)
            assertEquals("0", conflict.phone)
            assertTrue(conflict.phoneTime > at)
            sync().resolve(conflict, false)
            assertEquals(0L, NearbyCatalog.parse(client.get("catalog")).shared.single().position)
            app.catalog.remember(video.id, 3000, System.currentTimeMillis())
            app.catalog.toggleFavorite(video.id)
            app.catalog.updateNearby(requireNotNull(app.catalog.get(video.id)).copy(
                customTitle = "Titre corrigé", customArtist = "Studio corrigé", tags = "[\"Concert\",\"Solo\"]",
            ))
            val changes = sync().run()
            check(changes.applied >= 2)
            sync().resolve(changes.issues.single { it.field == "position" }, false)
            val after = NearbyCatalog.parse(client.get("catalog")).shared.single()
            check(after.favorite == true && after.title == "Titre corrigé" && after.position == 3000L)
            assertEquals("Studio corrigé", after.artist)
            assertEquals(listOf("Concert", "Solo"), after.tags)
            app.catalog.updateNearby(requireNotNull(app.catalog.get(video.id)).copy(
                customTitle = "", customArtist = "", tags = "[]",
            ))
            val reset = sync().run()
            check(reset.applied >= 3)
            val reverted = NearbyCatalog.parse(client.get("catalog")).shared.single()
            assertEquals(card.title, reverted.title)
            assertTrue(reverted.artist.isEmpty() && reverted.tags.isEmpty())
            assertTrue(sync().run().issues.isEmpty())
            val original = requireNotNull(app.catalog.get(video.id))
            assertEquals(native.title, original.title)
            assertEquals(native.artist, original.artist)
            assertEquals(native.album, original.album)
            app.catalog.updateNearby(original.copy(customTitle = "Titre corrigé"))
            assertTrue(sync().run().applied >= 1)
            val audio = phoneFile()
            val group = Playlist(name = "Du téléphone", manualOrder = true)
            app.catalog.create(group)
            val ids = listOf(video.id, audio.id)
            app.catalog.addMembers(ids.mapIndexed { i, id -> Member(group.id, id, i.toLong()) })
            val transmitter = NearbySend(app, profile, client) {}
            repeat(2) {
                transmitter.run(NearbySendPlan(ids = ids, playlist = group.id))
                check(profile.local.value.sending.isEmpty())
            }
            transmitter.run(NearbySendPlan(
                ids = listOf(card.playbackId, audio.id), queuePosition = 6_500,
            ))
            check(profile.local.value.sending.isEmpty())
            val (cached, order) = followUp(client, profile, video, vault, device, invitation)
            val revoked = runCatching { nearby.openRange(uri, 0, 11).input.use { it.readBytes() } }.exceptionOrNull()
            check(revoked is NearbyHttp && revoked.code == 401)
            nearby.forget().join()
            check(vault.load().isEmpty())
            checkPlayer(video, false)
            check(app.catalog.allMedia().count { it.availableLocally } == 3)
            if (interfaceChecks)
                NearbyInterface(app).verify(cached, order, video)
        } finally {
            nearby.close()
            client.close()
        }
    }

    private suspend fun waitForBatch(client: NearbyTransport, count: Int): NearbyCatalog = withTimeout(30_000) {
        var latest = NearbyCatalog.parse(client.get("catalog"))
        while (latest.batches.singleOrNull()?.ids?.size != count) {
            delay(200)
            latest = NearbyCatalog.parse(client.get("catalog"))
        }
        latest
    }

    private suspend fun followUp(
        client: NearbyTransport, profile: NearbyProfile, video: Media,
        vault: NearbyVault, device: NearbyDevice, invitation: JSONObject,
    ): Pair<NearbyCatalog, NearbyDifference> {
        val copy = waitForBatch(client, 1)
        val offer = copy.batches.single()
        val audio = copy.items.getValue(offer.ids.single())
        check(audio.file && audio.link.isNotEmpty())
        val files = NearbyReceive(app, profile, client, copy) {}
        // If a shared selection went stale while paused, it must not silently
        // be satisfied by a separate pending offer for that same ID.
        check(!audio.shared)
        val expired = files.review(NearbySelection(offer.ids, NearbyMode.COPY))
        check(!expired.possible && expired.missing == 1)
        val plan = files.review(audio.menuSelection(NearbyMode.COPY, offer))
        assertEquals(0, plan.links)
        assertEquals(1, files.receive(plan))
        val audioId = profile.local.value.refs.getValue(audio.id).local
        val standalone = requireNotNull(app.catalog.get(audioId))
        check(standalone.availableLocally && !standalone.savedLink && standalone.url.isEmpty())
        val linkCatalog = waitForBatch(client, 4)
        val links = linkCatalog.batches.single()
        val receiver = NearbyReceive(app, profile, client, linkCatalog) {}
        val pages = receiver.review(NearbySelection(links.ids, NearbyMode.LINKS, batch = links.id))
        assertEquals(0L, pages.budget.remaining)
        assertEquals(0, pages.budget.copies)
        assertEquals(4, pages.links)
        assertEquals(4, receiver.receive(pages))
        // Choosing the page *after* receiving a copy should not add a
        // second card, or lose its verified association and memberships.
        val attached = requireNotNull(app.catalog.get(audioId))
        check(attached.savedLink && attached.url == audio.link && attached.fileDigest == standalone.fileDigest)
        assertEquals(audioId, profile.local.value.refs.getValue(audio.id).local)
        assertEquals(3, app.catalog.allMedia().count { it.onlineOnly })
        assertEquals(3, app.catalog.allMedia().count { it.availableLocally })
        val list = linkCatalog.lists.single { it.name == "Atelier hors ligne" }
        profile.update { it.copy(prefs = NearbyPrefs(
            favorites = true, writable = true, following = setOf(list.id),
        )) }
        fun merger(api: NearbyTransport) = NearbySync(
            app, profile, api, NearbyCatalog.parse(api.get("catalog"))
        ) { null }
        val initial = merger(client).run()
        check(initial.issues.isEmpty() && initial.pendingLists == 0)
        val group = profile.local.value.lists.getValue(list.id)
        val ids = list.ids.map { profile.local.value.refs.getValue(it).local }
        fun order(a: Int, b: Int, c: Int) = listOf(ids[a], ids[b], ids[c])
        suspend fun members(id: String) = app.catalog.members(id).map { it.mediaId }
        assertEquals(ids, members(group))
        for (mode in listOf(NearbyMode.LINKS, NearbyMode.BOTH)) {
            NearbySend(app, profile, client) {}.run(NearbySendPlan(listOf(video.id), mode = mode))
            check(profile.local.value.sending.isEmpty())
        }
        val move = waitForBatch(client, 1).batches.single()
        val clip = copy.shared.single { it.kind == Kind.VIDEO }
        checkBufferedRevocation(clip, device, vault) {
            receiver.receipt(move.id, "accepted", 1)
            withTimeout(10_000) {
                while (runCatching { client.get("hello") }.isSuccess) delay(150)
            }
        }
        app.catalog.toggleFavorite(ids[0])
        app.database.setPlaylistOrder(group, order(0, 2, 1))
        assertEquals(order(0, 2, 1), members(group))
        val decoy = NearbyAddress.parse(invitation.getString("decoy"))
        val changed = NearbyAddress.parse(invitation.getString("moved"))
        val nearby = app.nearby
        nearby.reconnect(decoy.toString()).join()
        val old = vault.load().single()
        check(!nearby.ui.value.connected && old.address == device.address && old.pin == device.pin)
        val relocated = nearbyReconnect(device, null, { listOf(decoy, changed) }) { candidate ->
            val api = NearbyTransport(app, candidate)
            try {
                check(api.get("hello").getString("id") == device.id)
                candidate
            } finally { api.close() }
        }
        check(relocated.address == changed)
        nearby.reconnect(changed.toString()).join()
        check(nearby.ui.value.connected) { nearby.ui.value.error }
        val saved = vault.load().single()
        check(saved.address == changed && saved.secret == device.secret && saved.pin == device.pin)
        val moved = NearbyTransport(app, saved)
        try {
            val merged = merger(moved).run()
            val conflict = merged.issues.single()
            assertEquals("order", conflict.field)
            check(conflict.writable && conflict.direction == NearbyChange.CONFLICT)
            for (key in ids.take(2)) check(app.catalog.get(key)?.favorite == true)
            val after = NearbyCatalog.parse(moved.get("catalog"))
            for (key in list.ids.take(2)) check(after.items.getValue(key).favorite == true)
            merger(moved).resolve(conflict, true)
            assertEquals(order(1, 0, 2), members(group))
            val alternate = app.catalog.allPlaylists().single { it.name.contains("Ordre Android conservé") }
            assertEquals(order(0, 2, 1), members(alternate.id))
            val resumed = NearbyReceive(app, profile, moved, after) {}
            assertEquals(1, resumed.receive(resumed.review(
                NearbySelection(move.ids, NearbyMode.LINKS, batch = move.id)
            )))
            withTimeout(10_000) {
                while (NearbyCatalog.parse(moved.get("catalog")).lists.first { it.id == list.id }.ids != list.ids)
                    delay(125)
            }
            app.database.setPlaylistOrder(group, order(2, 0, 1))
            val other = merger(moved).run().issues.single { it.field == "order" }
            merger(moved).resolve(other, false)
            // A withdrawal only removes the membership, never a local row.
            val withdrawn = waitForBatch(moved, 2)
            val withdrawal = merger(moved).run()
            check(withdrawal.pendingLists == 0 && withdrawal.issues.isEmpty()) {
                "Unresolved withdrawal: ${withdrawal.pendingLists} pending, ${withdrawal.issues.size} issues"
            }
            assertEquals(listOf(ids[2], ids[1]), members(group))
            check(app.catalog.get(ids[0])?.favorite == true)
            assertEquals(order(0, 2, 1), members(alternate.id))
            val partialBatch = withdrawn.batches.single()
            val partial = NearbyReceive(app, profile, moved, withdrawn) {}
            val picked = withdrawn.items.getValue(partialBatch.ids.last())
            val review = partial.review(picked.menuSelection(NearbyMode.LINKS, partialBatch))
            assertEquals("Recevoir 1 sur 2", review.batch.confirmReceipt(review.selected.size))
            assertEquals(listOf(picked), review.selected)
            assertEquals(1, partial.receive(review))
            val incoming = waitForBatch(moved, 1)
            val signal = incoming.batches.single()
            val added = signal.ids.single()
            val auto = NearbyReceive(app, profile, moved, incoming) {}
            auto.receipt(signal.id, "accepted", 1)
            assertEquals(1, auto.receive(auto.review(NearbySelection(
                signal.ids, NearbyMode.LINKS, lists = listOf(list.id), automatic = true,
            ))))
            val additions = merger(moved).run()
            check(additions.pendingLists == 0 && additions.issues.isEmpty()) {
                "Unresolved insertion: ${additions.pendingLists} pending, ${additions.issues.size} issues"
            }
            val delta = profile.local.value.refs.getValue(added).local
            assertEquals(listOf(ids[2], delta, ids[1]), members(group))
            assertEquals(order(0, 2, 1), members(alternate.id))
            auto.receipt(signal.id, "received", 1)
            val lastUpdate = checkLargeCatalog(moved, profile, device)
            moved.post("forget")
            val cached = profile.readCatalog()
            assertEquals(lastUpdate, cached.updated)
            assertEquals(5_000, cached.items.size)
            assertEquals("Archive 4995", cached.shared.single { it.title == "Archive 4995" }.title)
            assertEquals(3, app.catalog.allMedia().count { it.availableLocally })
            return cached to conflict
        } finally { moved.close() }
    }

    // Release the online snapshot before reopening the offline one on small API 29 heaps.
    private suspend fun checkLargeCatalog(
        moved: NearbyTransport, profile: NearbyProfile, device: NearbyDevice,
    ): Long {
        val snapshot = withTimeout(60_000) {
            var result = moved.catalog(null, profile)
            while (requireNotNull(result.second).items.size < 5_000) {
                delay(600)
                result = moved.catalog(null, profile)
            }
            result
        }
        val (validator, first) = snapshot
        val large = requireNotNull(first)
        check(!validator.isNullOrEmpty())
        val (unchanged, empty) = moved.catalog(validator)
        assertEquals(validator, unchanged)
        assertNull(empty)
        assertEquals(5_000, large.shared.size)
        assertEquals(4_996, large.shared.count { it.title.startsWith("Archive ") && it.file })
        // Scan the actual wire bytes without constructing a second JSON tree.
        File(app.noBackupFilesDir, "nearby-v1/${device.id}/catalog.json").reader().use { reader ->
            val buffer = CharArray(8192)
            var tail = ""
            while (true) {
                val count = reader.read(buffer)
                if (count < 0) break
                val chunk = tail + String(buffer, 0, count)
                check("access_token" !in chunk)
                tail = chunk.takeLast("access_token".length - 1)
            }
        }
        return large.updated
    }

    private suspend fun checkBufferedRevocation(
        card: NearbyItem, device: NearbyDevice, vault: NearbyVault,
        stopPc: suspend () -> Unit,
    ) = withContext(Dispatchers.Main) {
        val nearby = app.nearby
        val media = card.asMedia(0)
        nearby.media.value = listOf(media)
        val player = ExoPlayer.Builder(app).build()
        try {
            val item = MediaItem.Builder().setMediaId(media.id).setUri(media.uri).build()
            player.volume = 0f
            player.setMediaSource(nearby.source(item))
            player.prepare()
            player.seekTo(4_000)
            player.play()
            withTimeout(15_000) {
                while (player.playbackState != Player.STATE_READY || player.currentPosition < 4_150) {
                    player.playerError?.let { throw it }
                    delay(100)
                }
            }
            withContext(Dispatchers.IO) { stopPc() }
            nearby.checkPlayback(player)
            withTimeout(15_000) {
                while (player.playbackState != Player.STATE_IDLE || player.playWhenReady) delay(80)
            }
            check(!nearby.ui.value.connected)
            withContext(Dispatchers.IO) {
                withTimeout(5_000) {
                    while ((vault.profile(device).local.value.playback[media.id]?.toLongOrNull() ?: 0L) < 4_000L)
                        delay(80)
                }
            }
        } finally {
            player.release()
            nearby.media.value = emptyList()
        }
    }
}
