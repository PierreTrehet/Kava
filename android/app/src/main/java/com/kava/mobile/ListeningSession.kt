package com.kava.mobile

import android.content.Context
import androidx.core.content.edit
import androidx.media3.common.Player
import kotlinx.coroutines.flow.MutableStateFlow
import org.json.JSONArray

enum class Landing(val label: String) {
    TRANSFERS("Transferts"),
    LIBRARY("Bibliothèque"),
    RESUME("Reprendre"),
}

internal data class ListeningSession(
    val ids: List<String>,
    val currentId: String,
    val position: Long,
    val shuffle: Boolean,
    val repeat: Int,
) {
    fun without(removed: Set<String>): ListeningSession {
        if (removed.isEmpty() || ids.none { it in removed }) return this
        val remaining = ids.filterNot { it in removed }
        if (currentId in remaining) return copy(ids = remaining)
        // Prefer the first upcoming title when the current one disappears. Its timestamp
        // must never inherit a position that belonged to another recording.
        val next = ids.drop(ids.indexOf(currentId) + 1).firstOrNull { it !in removed }
        return copy(
            ids = remaining,
            currentId = next ?: remaining.lastOrNull().orEmpty(),
            position = 0L,
        )
    }

    fun restore(library: List<Media>): RestoredQueue {
        val items = queueEntries(ids, library)
        val known = items.mapTo(hashSetOf()) { it.id }
        val available = without(ids.filterNotTo(hashSetOf()) { it in known })
        val index = items.indexOfFirst { it.id == available.currentId }.coerceAtLeast(0)
        val duration = items.getOrNull(index)?.seconds ?: 0L
        val time =
            available.position.takeIf { it >= 0 && (duration == 0L || it / 1000 < duration) } ?: 0L
        return RestoredQueue(items, index, time, ids.size - items.size)
    }
}

private val Media.canRestoreInQueue: Boolean
    get() = availableLocally && uri?.startsWith("content://") == true ||
        savedLink && onlineOnly && playable && identity != null

internal fun List<String>.canSavePlaylist(known: Map<String, Media>): Boolean =
    any { known[it]?.canRestoreInQueue == true }

internal fun queueEntries(ids: List<String>, library: List<Media>): List<Media> {
    val known = library.associateBy { it.id }
    return ids.mapNotNull(known::get)
        .distinctBy { it.id }
        .filter { it.canRestoreInQueue }
}

internal data class RestoredQueue(
    val items: List<Media>,
    val current: Int,
    val position: Long,
    val unavailable: Int,
)

/** Pausing or destroying a private player after switching the option off is not a new play. */
internal class PlaybackPrivacy {
    private val hidden = hashSetOf<String>()

    fun hide(ids: Collection<String>) {
        hidden.addAll(ids)
    }

    fun visible(id: String, discreet: Boolean) = !discreet && id !in hidden

    fun started(id: String, discreet: Boolean): Boolean {
        if (!discreet) return hidden.remove(id)
        hidden.add(id)
        return false
    }
}

/** Keep only Room IDs. Never persist a signed URL, a local URI or a remote device ticket. */
internal class SessionMemory(private val app: Kava) {
    // Keep the live queue's intent across Activity recreation, never in the saved session.
    var queueOrigin = QueueOrigin.OTHER
    private val prefs = app.getSharedPreferences("listening-session", Context.MODE_PRIVATE)

    private fun readIds(key: String): List<String> =
        runCatching {
                val ids = JSONArray(prefs.getString(key, "[]"))
                List(ids.length()) { ids.getString(it) }
            }
            .getOrDefault(emptyList())

    val last =
        MutableStateFlow(
            ListeningSession(
                readIds("queue"),
                prefs.getString("current", "").orEmpty(),
                prefs.getLong("position", 0),
                prefs.getBoolean("shuffle", false),
                prefs.getInt("repeat", Player.REPEAT_MODE_OFF).coerceIn(0, 2),
            )
        )
    val history = MutableStateFlow(readIds("history"))
    val historyEnabled = MutableStateFlow(prefs.getBoolean("record", false))

    fun record(value: Boolean) {
        historyEnabled.value = value
        prefs.edit { putBoolean("record", value) }
    }

    fun clearHistory() {
        history.value = emptyList()
        prefs.edit { remove("history") }
    }

    private val privacy = PlaybackPrivacy()
    val pausedPosition = PausedPosition()

    fun position(player: Player, seek: Boolean = false) =
        pausedPosition.sample(
            player.currentMediaItem?.mediaId,
            player.currentPosition,
            !app.cast.active.value &&
                !player.playWhenReady &&
                player.playbackState == Player.STATE_READY,
            seek,
        )

    fun visible(id: String) = privacy.visible(id, app.discreet.value)

    fun protect(player: Player) {
        privacy.hide(List(player.mediaItemCount) { player.getMediaItemAt(it).mediaId })
    }

    fun heard(player: Player, id: String) {
        if (privacy.started(id, app.discreet.value)) save(player, timelineChanged = true)
        if (
            !visible(id) ||
                id !in last.value.ids ||
                !historyEnabled.value ||
                history.value.firstOrNull() == id
        )
            return
        history.value = (listOf(id) + history.value.filterNot { it == id }).take(300)
        prefs.edit { putString("history", JSONArray(history.value).toString()) }
    }

    fun clear() {
        last.value = ListeningSession(emptyList(), "", 0L, false, 0)
        prefs.edit {
            remove("queue")
            remove("current")
            remove("position")
            remove("shuffle")
            remove("repeat")
        }
    }

    private var ignoredUntilChange = false

    fun forgetCurrent() {
        ignoredUntilChange = true
        clear()
    }

    // The widget and the session card can reopen the queue after Media3 has stopped.
    fun resetPosition(id: String) {
        val previous = last.value
        if (previous.currentId == id) persist(previous.copy(position = 0L))
    }

    fun removed(ids: Set<String>, fromLibrary: Boolean) {
        if (fromLibrary) {
            val recent = history.value.filterNot { it in ids }
            if (recent != history.value) {
                history.value = recent
                prefs.edit { putString("history", JSONArray(recent).toString()) }
            }
        }
        if (!fromLibrary && app.discreet.value) return
        persist(last.value.without(ids))
    }

    fun save(player: Player, timelineChanged: Boolean = false, edited: Boolean = false) {
        if (app.discreet.value) {
            if (timelineChanged) protect(player)
            return
        }
        if (edited) ignoredUntilChange = false
        if (ignoredUntilChange || player.mediaItemCount == 0) return
        val original = last.value
        val current = player.currentMediaItem ?: return
        if (!visible(current.mediaId)) return
        val ids =
            if (timelineChanged || current.mediaId !in original.ids) {
                (0 until player.mediaItemCount).mapNotNull { i ->
                    val item = player.getMediaItemAt(i)
                    val location = item.localConfiguration?.uri
                    val memory = app.streams.sessions[item.mediaId]
                    val temporary = memory != null && !memory.retained && !memory.media.savedLink
                    item.mediaId.takeIf {
                        !temporary &&
                            visible(it) &&
                            location?.scheme in setOf("content", STREAM_SCHEME)
                    }
                }
            } else original.ids
        if (ids.isEmpty()) return
        val target = current.mediaId.takeIf { it in ids } ?: ids.first()
        val time =
            if (target != current.mediaId || player.playbackState == Player.STATE_ENDED) 0
            else position(player).coerceAtLeast(0)
        persist(ListeningSession(ids, target, time, player.shuffleModeEnabled, player.repeatMode))
    }

    private fun persist(updated: ListeningSession) {
        val original = last.value
        if (updated == original) return
        val ids = updated.ids
        last.value = updated
        prefs.edit {
            if (original.ids != ids) putString("queue", JSONArray(ids).toString())
            putString("current", updated.currentId)
            putLong("position", updated.position)
            putBoolean("shuffle", updated.shuffle)
            putInt("repeat", updated.repeat)
        }
    }
}
