package com.kava.mobile

import java.io.IOException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first

internal data class NearbyPhoneEdition(
    val files: Map<String, NearbyPhoneFile> = emptyMap(),
    val complete: Boolean = false,
)

/** A user-approved set can shrink while its files are being checked or read.
 * Removing an entry is final until the next explicit Apply or Refresh.
 */
internal class NearbyPhonePublication(
    private val rows: List<Media>, private val interrupt: () -> Unit,
) {
    private val eligible = rows.associateByTo(linkedMapOf()) { it.id }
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
        if (eligible.entries.removeAll { (id, row) -> visible[id]?.run { phoneStreamable && sameFileAs(row) } != true }) {
            replace(current.files.filterValues { it.media.id in eligible }, current.complete)
        }
    }

    @Synchronized
    fun withdraw(file: NearbyPhoneFile) {
        if (current.files[file.id] !== file) return
        eligible.remove(file.media.id)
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
            previous[row.id]?.let { row.sameFileAs(it.media) } == true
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
