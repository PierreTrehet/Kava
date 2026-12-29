package com.kava.mobile

import android.system.Os
import android.system.OsConstants
import androidx.core.net.toUri
import androidx.room.withTransaction
import java.io.FileDescriptor
import java.security.MessageDigest
import java.util.concurrent.atomic.AtomicBoolean
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.conflate
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject

private fun FileDescriptor.phoneStamp(): NearbyPhoneStamp = Os.fstat(this).run {
    require(OsConstants.S_ISREG(st_mode) && st_size in 1..NEARBY_MAX_BYTES)
    NearbyPhoneStamp(
        st_dev, st_ino, st_size,
        st_mtim.tv_sec * 1_000_000_000L + st_mtim.tv_nsec,
        st_ctim.tv_sec * 1_000_000_000L + st_ctim.tv_nsec,
    )
}

private suspend fun FileDescriptor.readPhoneBytes(start: Long, target: ByteArray, count: Int) {
    var done = 0
    while (done < count) {
        currentCoroutineContext().ensureActive()
        val read = Os.pread(this, target, done, count - done, start + done)
        if (read <= 0) throw NearbyHttp(412)
        done += read
    }
}

// Only the foreground service can run a session. Freeze the titles the user
// saw, so later playlist additions cannot silently widen a publication.
internal class NearbyPhoneSession(
    private val app: Kava, private val device: NearbyDevice,
    private val selection: NearbyPhoneSelection, private val rows: List<Media>,
    @Volatile private var previous: NearbyPhoneSession? = null,
) {
    val ticket = nearbyRandom()
    val count get() = rows.size
    private val seed = nearbyRandom()
    private val approved = rows.mapTo(hashSetOf()) { it.id }
    private val client = NearbyTransport(app, device)
    private val cancelled = AtomicBoolean()
    private val publication = NearbyPhonePublication(rows, client::close)
    @Volatile private var publishing: String? = null
    @Volatile private var active: String? = null
    @Volatile private var grants = emptyMap<String, NearbyPhoneFile>()
    @Volatile var frozen = false
        private set
    @Volatile var job: Job? = null

    private fun allowed(): Boolean {
        val screen = app.nearby.ui.value
        val pc = screen.device ?: return false
        return !cancelled.get() && !frozen && screen.hasLiveCatalog && pc.id == device.id &&
            screen.local.streaming == selection && client.forDevice(pc)
    }

    private fun payload(session: String) = JSONObject().put("session", session)

    // Cancel all reads immediately. A replacement may carry over a player,
    // but only after re-checking its edition and receiving a new PC grant.
    fun freeze() {
        frozen = true
        job?.cancel()
        client.close()
    }

    fun cancel() {
        if (!cancelled.compareAndSet(false, true)) return
        freeze()
        previous?.cancel()
        // Stop covers both sides of a publication still in flight.
        listOfNotNull(publishing, active).distinct().forEach(::revoke)
    }

    private fun revoke(session: String) {
        app.scope.launch(Dispatchers.IO) {
            // Independent of the wait/PUT we just cancelled. The PC also
            // expires abandoned sessions if the network is already gone.
            runCatching {
                val revoker = NearbyTransport(app, device)
                try { revoker.phone("stop", payload(session), { true }) } finally { revoker.close() }
            }
        }
    }

    private fun open(media: Media) =
        app.contentResolver.openFileDescriptor(requireNotNull(media.uri).toUri(), "r")
            ?: throw NearbyHttp(410)

    private suspend fun inspect(
        media: Media, buffer: ByteArray, retained: NearbyPhoneFile?,
    ): NearbyPhoneStamp = open(media).use {
        val fd = it.fileDescriptor
        val stamp = fd.phoneStamp()
        require(Os.lseek(fd, 0L, OsConstants.SEEK_SET) == 0L)
        require(media.size <= 0 || stamp.size == media.size)
        if (retained != null && media.sameFileAs(retained.media)) {
            // An altered file cannot keep an old player's ID. Do not hash
            // it ahead of the other retained titles.
            require(retained.unchanged(media, stamp))
        } else if (media.fileDigest.isNotEmpty()) {
            val digest = MessageDigest.getInstance("SHA-256")
            var offset = 0L
            while (offset < stamp.size) {
                if (!publication.includes(media.id)) throw NearbyHttp(410)
                val length = minOf(buffer.size.toLong(), stamp.size - offset).toInt()
                fd.readPhoneBytes(offset, buffer, length)
                digest.update(buffer, 0, length)
                offset += length
            }
            require(digest.digest().nearbyHex() == media.fileDigest && fd.phoneStamp() == stamp)
        }
        stamp
    }

    private suspend fun snapshot(): Map<String, Media> {
        val (media, lists, members) = app.database.withTransaction {
            val catalog = app.catalog
            val lists = if (selection.playlistIds.isEmpty()) emptyList()
                else catalog.allPlaylists().filter { it.id in selection.playlistIds }
            Triple(catalog.allMedia(), lists, if (lists.isEmpty()) emptyList() else catalog.allMembers())
        }
        return selection.resolve(
            media.filter { it.id in approved }, lists, members.filter { it.mediaId in approved },
        ).associateBy { it.id }
    }

    private suspend fun inspectFiles(progress: (Int) -> Unit) {
        val screen = app.nearby.ui.value
        val copies = nearbyPhoneCopies(rows, screen.local, screen.catalog)
        val prior = previous?.takeIf { it.device.id == device.id && it.client.forDevice(device) }
            ?.let { old -> old.grants.values.filter { old.publication.current.files[it.id] === it } }
            .orEmpty().associateBy { it.media.id }
        val buffer = ByteArray(256 * 1024)
        var lastUpdate = 0L
        publication.inspect(
            prior, ::snapshot,
            check = { row, retained ->
                if (!allowed()) throw NearbyHttp(410)
                try {
                    NearbyPhoneFile(row, inspect(row, buffer, retained), seed, copies[row.id], retained)
                } catch (e: CancellationException) { throw e }
                catch (_: Exception) { null }
            },
            progress = { checked ->
                val now = android.os.SystemClock.elapsedRealtime()
                if (checked == 1 || checked == count || now - lastUpdate >= 250) {
                    progress(checked)
                    lastUpdate = now
                }
            },
            noRetainedFiles = { previous?.cancel(); previous = null },
        )
    }

    private suspend fun current(file: NearbyPhoneFile, fd: FileDescriptor): Boolean {
        if (!allowed() || publication.current.files[file.id] !== file) return false
        val id = file.media.id
        val row = app.catalog.get(id) ?: return false
        val lists = if (id in selection.ids) emptyList() else app.catalog.playlistsOf(id)
        val memberships = if (id in selection.ids || lists.any { it in selection.playlistIds }) lists else {
            val members = lists.map { Member(it, id, 0L) }
            lists + app.catalog.allPlaylists().filter { list ->
                list.id in selection.playlistIds && list.rule.isNotEmpty() &&
                    viewTracks(list.rule, listOf(row), members).isNotEmpty()
            }.map { it.id }
        }
        return file.current(row, fd.phoneStamp(), selection, memberships)
    }

    // Room covers playlist edits, replacement and removal in Kava. A
    // bounded round-robin also notices storage or URI access lost externally.
    private suspend fun checkStorage() {
        var queue = emptyList<NearbyPhoneFile>().iterator()
        while (allowed()) {
            delay(5_000)
            if (!queue.hasNext()) queue = publication.current.files.values.iterator()
            var remaining = 16
            while (queue.hasNext() && remaining-- > 0) {
                currentCoroutineContext().ensureActive()
                val file = queue.next()
                if (publication.current.files[file.id] !== file) continue
                val readable = try {
                    open(file.media).use { it.fileDescriptor.phoneStamp() == file.stamp }
                } catch (e: CancellationException) { throw e }
                catch (_: Exception) { false }
                if (!readable) publication.withdraw(file)
            }
        }
    }

    private suspend fun answer(
        session: String, row: JSONObject, files: Map<String, NearbyPhoneFile>, live: () -> Boolean,
    ) {
        val request = row.optString("request")
        require(nearbyId.matches(request))
        val file = files[row.optString("id")]
        val read = file?.let { runCatching { NearbyPhoneRead.parse(row, it) }.getOrNull() }
        if (read == null) {
            client.phone("fail", payload(session).put("request", request), live)
            return
        }
        val bytes = try {
            open(read.file.media).use { handle ->
                val fd = handle.fileDescriptor
                read.checked({ current(read.file, fd) }) {
                    if (read.artwork) app.files.phoneArtwork(fd, read.file.media.kind)
                    else ByteArray(read.length).also { fd.readPhoneBytes(read.start, it, it.size) }
                }
            }
        } catch (e: CancellationException) { throw e }
        catch (_: Exception) {
            currentCoroutineContext().ensureActive()
            // Replacing the feed evicts only this item's pending reads,
            // player and cached artwork on the PC.
            publication.withdraw(read.file)
            return
        }
        currentCoroutineContext().ensureActive()
        if (bytes == null) client.phone("fail", payload(session).put("request", request), live)
        else client.phone("reply", payload(session), live, read, bytes)
    }

    private fun publish(files: Map<String, NearbyPhoneFile>) {
        val items = JSONArray(files.values.map { it.wire() })
        if (publication.current.files !== files) return
        val session = nearbyRandom()
        publishing = session
        client.phone("publish", payload(session).put("items", items), ::allowed)
        active = session
        publishing = null
        grants = files
        previous = null
    }

    private suspend fun serve(published: (Int) -> Unit) {
        while (allowed()) {
            currentCoroutineContext().ensureActive()
            val edition = publication.current
            val files = edition.files
            if (files.isEmpty()) {
                if (edition.complete) {
                    throw NearbyProblem("Aucun fichier accessible. Vérifie la sélection avant de relancer le streaming.")
                }
                active?.let {
                    revoke(it)
                    active = null
                    grants = emptyMap()
                    published(0)
                }
                publication.awaitChange(edition)
                continue
            }
            if (grants !== files) {
                publish(files)
                if (grants !== files) continue
                published(files.size)
            }
            val session = checkNotNull(active)
            publication.serve(files) { current ->
                val live = { current() && allowed() }
                val row = client.phone("wait", payload(session), live)
                if (row.length() != 0 && live()) {
                    try { answer(session, row, files, live) }
                    catch (error: NearbyHttp) {
                        // Seeking can retire one pending read without ending the session.
                        if (error.code != 409) throw error
                    }
                }
            }
        }
    }

    suspend fun run(progress: (Int) -> Unit, published: (Int) -> Unit) = coroutineScope {
        if (!allowed()) throw NearbyHttp(410)
        val hello = client.get("hello")
        if (hello.getString("id") != device.id) throw NearbyHttp(401)
        if (hello.optInt("phoneStreaming") != 1)
            throw NearbyProblem("Mets Kava à jour sur le PC pour lire les fichiers du téléphone.")
        val changes = launch {
            app.database.invalidationTracker.createFlow("media", "members", "playlists").conflate().collect {
                publication.retain(snapshot())
                delay(500)
            }
        }
        val storage = launch { checkStorage() }
        val checking = launch { inspectFiles(progress) }
        try {
            serve(published)
        } finally {
            changes.cancel()
            storage.cancel()
            checking.cancel()
        }
    }
}
