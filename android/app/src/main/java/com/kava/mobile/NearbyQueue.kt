package com.kava.mobile

import androidx.media3.common.C
import androidx.media3.common.Player
import androidx.media3.common.Timeline

/**
 * Take a finite snapshot of the rest of this pass. Media3 keeps storage indices stable in shuffle
 * mode, including after sending a timeline to the controller.
 */
internal fun nearbyQueueIds(player: Player?): List<String> {
    if (player == null || !player.isCommandAvailable(Player.COMMAND_GET_TIMELINE))
        return emptyList()
    val timeline = player.currentTimeline
    val count = timeline.windowCount
    var index = player.currentMediaItemIndex
    if (count != player.mediaItemCount || index !in 0 until count) return emptyList()
    val shuffle = player.shuffleModeEnabled
    val window = Timeline.Window()
    val ids = linkedSetOf<String>()
    while (index != C.INDEX_UNSET) {
        if (index !in 0 until count || ids.size >= NEARBY_MAX_ITEMS) return emptyList()
        val id = timeline.getWindow(index, window).mediaItem.mediaId
        if (id.isEmpty() || !ids.add(id)) return emptyList()
        // Do not repeat a track or wrap to already-played titles. Never mutate the player's modes.
        index = timeline.getNextWindowIndex(index, Player.REPEAT_MODE_OFF, shuffle)
    }
    return if (ids.first() == player.currentMediaItem?.mediaId) ids.toList() else emptyList()
}
