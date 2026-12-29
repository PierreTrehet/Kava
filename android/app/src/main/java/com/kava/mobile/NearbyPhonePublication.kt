package com.kava.mobile

import java.io.IOException
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first

internal data class NearbyPhoneEdition(
    val files: Map<String, NearbyPhoneFile> = emptyMap(),
    val complete: Boolean = false,
)

/** A manual grant may only shrink. A full-library grant follows Room while
 * its explicitly started service is active, with the same checks on every file. */
internal class NearbyPhonePublication(
    initial: List<Media>,
    private val selection: NearbyPhoneSelection = NearbyPhoneSelection(),
    private val interrupt: () -> Unit,
) {
    // Two admissions of the same Room ID are distinct even if the file was
    // removed and re-added while a previous digest was being computed.
    private class Candidate(@Volatile var media: Media)
    private val rows = if (selection.wholeLibrary) emptyList() else initial
    // In whole-library mode the previous grant only sets priorities. Every
    // candidate must still come from the current, filtered Room snapshot.
    private var preferred = if (selection.wholeLibrary) initial.map { it.id } else emptyList()
    private val eligible: LinkedHashMap<String, Candidate> = if (selection.wholeLibrary) linkedMapOf()
        else rows.associateByTo(linkedMapOf(), { it.id }, ::Candidate)
    private val pending = linkedMapOf<String, Candidate>()
    private val libraryChanged = Channel<Unit>(Channel.CONFLATED)
    private val pictures = mutableSetOf<String>()
    private val changed = Channel<Unit>(Channel.CONFLATED)
    private var initialized = false
    private val editions = MutableStateFlow(NearbyPhoneEdition())
    private var serving = false
    val current get() = editions.value

    suspend fun awaitChange(before: NearbyPhoneEdition) {
        editions.first { it !== before }
    }

    @Synchronized
    fun includes(id: String) = id in eligible

    @Synchronized
    fun retain(visible: Map<String, Media>) {
        if (eligible.entries.removeAll { (id, candidate) ->
                val row = visible[id]
                val old = candidate.media
                if (row == null || !row.samePhoneSourceAs(old)) true
                else {
                    if (row.customCover != old.customCover || row.thumbnail != old.thumbnail) {
                        candidate.media = row
                        artworkChanged(id)
                    }
                    false
                }
            }) {
            pending.keys.retainAll(eligible.keys)
            replace(current.files.filterValues { it.media.id in eligible }, current.complete)
        }
    }

    // An embedded picture can be available immediately, but local covers
    // and user-selected artwork can finish rendering after publication.
    @Synchronized
    fun artworkChanged(id: String) {
        if (id in eligible && pictures.add(id)) changed.trySend(Unit)
    }

    suspend fun awaitArtwork() { changed.receive() }

    fun refreshArtwork(key: (NearbyPhoneFile) -> String) {
        val batch = synchronized(this) {
            if (pictures.isEmpty()) return
            val dirty = pictures.associateWith { eligible[it]?.media }
            pictures.clear()
            current.files.values.mapNotNull { file ->
                dirty[file.media.id]?.let { row -> file to row }
            }
        }
        // File access is deliberately outside the publication lock. Do not
        // restore a grant that was revoked or replaced during the lookup.
        val updated = batch.mapNotNull { (file, row) ->
            val next = file.withArtwork(row, file.artworkKey)
            val revised = next.withArtwork(row, key(next))
            if (revised === file) null else file to revised
        }
        if (updated.isEmpty()) return
        synchronized(this) {
            val keep = updated.filter { (old, _) -> old === current.files[old.id] }
            if (keep.isNotEmpty()) replace(current.files + keep.associate { (old, next) -> old.id to next }, current.complete)
        }
    }

    fun offerLibrary(rows: List<Media>, webStreaming: Boolean = true) {
        if (!selection.wholeLibrary) return
        val pages = current.files.values.asSequence().filter { it.page != null }.associateBy { it.media.id }
        val visible = selection.resolve(rows, emptyList(), emptyList(), webStreaming, pages).associateBy { it.id }
        synchronized(this) {
            // Prefer the already published files if a library reaches the
            // protocol limit. A newly inserted row cannot evict a player.
            retain(visible)
            val before = eligible.size
            fun enqueue(media: Media) {
                val id = media.id
                if (id in eligible || eligible.size >= NEARBY_MAX_ITEMS) return
                val candidate = Candidate(media)
                eligible[id] = candidate
                pending[id] = candidate
            }
            if (visible.size > NEARBY_MAX_ITEMS) {
                preferred.forEach { id -> visible[id]?.let(::enqueue) }
            }
            preferred = emptyList()
            for (media in visible.values) {
                if (eligible.size >= NEARBY_MAX_ITEMS) break
                enqueue(media)
            }
            if (!initialized || before != eligible.size) {
                initialized = true
                replace(current.files, false)
                libraryChanged.trySend(Unit)
            }
        }
    }

    suspend fun awaitLibrary() { libraryChanged.receive() }

    suspend fun inspectPending(
        previous: Map<String, NearbyPhoneFile> = emptyMap(),
        prepare: (List<Media>) -> Unit = {},
        progress: (Int) -> Unit = {},
        noRetainedFiles: () -> Unit = {},
        check: suspend (Media) -> NearbyPhoneFile?,
    ) {
        val batch = synchronized(this) { pending.values.toList().also { pending.clear() } }
        prepare(batch.map { it.media })
        val (kept, added) = batch.partition { candidate ->
            previous[candidate.media.id]?.let { candidate.media.samePhoneSourceAs(it.media) } == true
        }
        var checked = 0
        var page = 64
        val verified = mutableListOf<Pair<Candidate, NearbyPhoneFile>>()
        suspend fun stage(entries: List<Candidate>, final: Boolean) {
            for (entry in entries) {
                currentCoroutineContext().ensureActive()
                val media = entry.media
                if (synchronized(this) { eligible[media.id] === entry }) {
                    check(media)?.let { verified += entry to it }
                }
                progress(++checked)
                // Make large initial libraries playable progressively. Grow
                // each batch so the whole catalogue is not resent per title.
                if (entries === added && verified.size >= page && checked < batch.size) {
                    admitChecked(verified, false)
                    verified.clear()
                    page *= 4
                }
            }
            admitChecked(verified, final)
            verified.clear()
        }
        if (kept.isNotEmpty()) stage(kept, added.isEmpty())
        if (current.files.isEmpty()) noRetainedFiles()
        if (added.isNotEmpty() || batch.isEmpty()) stage(added, true)
    }

    @Synchronized
    private fun admitChecked(verified: List<Pair<Candidate, NearbyPhoneFile>>, complete: Boolean) {
        val ready = verified.mapNotNull { (entry, file) ->
            file.takeIf { eligible[it.media.id] === entry && it.media.samePhoneSourceAs(entry.media) }
        }
        admit(ready, complete && pending.isEmpty())
    }

    @Synchronized
    fun withdraw(file: NearbyPhoneFile) {
        if (current.files[file.id] !== file) return
        // Avoid immediately retrying an inaccessible URI on an unrelated
        // position update. A fresh library entry receives a new admission.
        if (!selection.wholeLibrary) eligible.remove(file.media.id)
        replace(current.files - file.id, current.complete)
    }

    @Synchronized
    private fun admit(files: List<NearbyPhoneFile>, complete: Boolean) {
        val verified = files.filter { it.media.id in eligible }.associateBy { it.id }
        replace(current.files + verified, complete)
    }

    private fun replace(files: Map<String, NearbyPhoneFile>, complete: Boolean) {
        val changed = files != current.files
        editions.value = NearbyPhoneEdition(if (changed) files else current.files, complete)
        // Wake a long poll immediately. The PC reissues any retained reads
        // under the next session, with fresh request identifiers.
        if (changed && serving) interrupt()
    }

    suspend fun serve(files: Map<String, NearbyPhoneFile>, block: suspend (() -> Boolean) -> Unit) {
        synchronized(this) {
            if (current.files !== files) return
            serving = true
        }
        try {
            block { current.files === files }
        } catch (failure: IOException) {
            if (current.files === files) throw failure
        } finally {
            synchronized(this) { serving = false }
        }
    }

    suspend fun inspect(
        previous: Map<String, NearbyPhoneFile>,
        snapshot: suspend () -> Map<String, Media>,
        check: suspend (Media, NearbyPhoneFile?) -> NearbyPhoneFile?,
        progress: (Int) -> Unit = {},
        noRetainedFiles: () -> Unit = {},
    ) {
        retain(snapshot())
        val (retained, additions) = rows.partition { row ->
            previous[row.id]?.let { row.samePhoneSourceAs(it.media) } == true
        }
        var checked = 0
        suspend fun stage(batch: List<Media>, complete: Boolean) {
            val ready = batch.mapNotNull { row ->
                currentCoroutineContext().ensureActive()
                val file = if (includes(row.id)) check(row, previous[row.id]) else null
                progress(++checked)
                file
            }
            retain(snapshot())
            admit(ready, complete)
        }
        // Publish the retained files before hashing even the first addition.
        if (retained.isNotEmpty()) stage(retained, complete = additions.isEmpty())
        if (current.files.isEmpty()) noRetainedFiles()
        if (additions.isNotEmpty() || rows.isEmpty()) stage(additions, complete = true)
    }
}
