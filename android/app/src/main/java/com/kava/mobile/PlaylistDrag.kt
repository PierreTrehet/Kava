package com.kava.mobile

import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.awaitLongPressOrCancellation
import androidx.compose.foundation.gestures.scrollBy
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.material3.Surface
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import kotlin.math.abs
import kotlin.math.roundToInt

/** Reorder in the viewport, commit once on release. Rows can have different heights. */
@Stable
internal class PlaylistDrag(private val state: LazyListState) {
    var held by mutableStateOf<String?>(null)
        private set

    var moving by mutableStateOf(false)
        private set

    var from by mutableIntStateOf(-1)
        private set

    var to by mutableIntStateOf(-1)
        private set

    private var startY = 0f
    private var pointer by mutableFloatStateOf(0f)
    private var grab = 0f
    private var height = 0
    private var order = emptyMap<String, Int>()
    val top
        get() = pointer - grab

    fun start(y: Float, ids: Map<String, Int>): String? {
        val row =
            state.layoutInfo.visibleItemsInfo.firstOrNull {
                y >= it.offset && y < it.offset + it.size
            } ?: return null
        val id = row.key as? String ?: return null
        from = ids[id] ?: return null
        order = ids
        to = from
        startY = y
        pointer = y
        grab = y - row.offset
        height = row.size
        held = id
        return id
    }

    fun move(y: Float, threshold: Float) {
        if (held == null || !moving && abs(y - startY) < threshold) return
        moving = true
        pointer = y
        target()
    }

    private fun target() {
        val center = top + height / 2f
        val nearest =
            state.layoutInfo.visibleItemsInfo
                .filter { it.key in order }
                .minByOrNull { abs(it.offset + it.size / 2f - center) }
        val key = nearest?.key as? String ?: return
        to = order[key] ?: to
    }

    suspend fun scroll(edge: Float) {
        var previous = withFrameNanos { it }
        while (moving) {
            val now = withFrameNanos { it }
            val elapsed = ((now - previous) / 1_000_000f).coerceAtMost(36f)
            previous = now
            val end = state.layoutInfo.viewportEndOffset
            val distance =
                when {
                    pointer < edge -> pointer - edge
                    pointer > end - edge -> pointer + edge - end
                    else -> 0f
                }
            if (distance != 0f) {
                state.scrollBy(distance.coerceIn(-edge, edge) * elapsed / 85f)
                target()
            }
        }
    }

    fun translation(index: Int): Float =
        when {
            !moving -> 0f
            index in (from + 1)..to -> -height.toFloat()
            index in to until from -> height.toFloat()
            else -> 0f
        }

    fun reset() {
        held = null
        moving = false
        order = emptyMap()
    }
}

@Composable
internal fun PlaylistTracks(
    model: KavaModel,
    playlist: Playlist,
    entries: List<Media>,
    edit: Boolean,
    canReorder: Boolean,
    state: LazyListState,
    showCurrent: Boolean,
    onCurrent: () -> Unit,
    content: LazyListScope.(TrackSelection, PlaylistDrag) -> Unit,
) {
    val selection = rememberTrackSelection(playlist.id, entries)
    val drag = remember(playlist.id) { PlaylistDrag(state) }
    val current by rememberUpdatedState(entries)
    LaunchedEffect(edit, entries.isEmpty()) { if (edit || entries.isEmpty()) selection.clear() }
    val gestures =
        if (edit || !canReorder) Modifier
        else
            Modifier.reorderGestures(
                drag,
                remember(entries) { entries.map { it.id } },
                onHold = { id -> if (id !in selection.ids) selection.toggle(id) },
            ) { from, to ->
                val update = current.toMutableList()
                update.add(to, update.removeAt(from))
                model.reorder(playlist, update)
            }
    Column(Modifier.fillMaxSize()) {
        Box(Modifier.weight(1f).clipToBounds()) {
            LazyColumn(modifier = Modifier.fillMaxSize().then(gestures), state = state) {
                content(selection, drag)
            }
            if (drag.moving)
                entries.getOrNull(drag.from)?.let { item ->
                    Surface(
                        modifier =
                            Modifier.fillMaxWidth()
                                .offset { IntOffset(0, drag.top.roundToInt()) }
                                .clearAndSetSemantics {},
                        color = Soft,
                        shape = Round,
                        shadowElevation = 8.dp,
                    ) {
                        Column { MediaRow(item, {}, {}, selection = selection, drag = true) }
                    }
                }
        }
        if (showCurrent && !edit && !selection.active) {
            Box(Modifier.fillMaxWidth(), contentAlignment = androidx.compose.ui.Alignment.Center) {
                TextAction("Revenir au titre en cours", onClick = onCurrent)
            }
        }
        SelectionBar(model, selection, entries)
    }
}

/** Keep the same gesture through progress updates. A changed order cancels an active drag. */
@Composable
internal fun Modifier.reorderGestures(
    drag: PlaylistDrag,
    ids: List<String>,
    onHold: (String) -> Unit = {},
    onMove: (Int, Int) -> Unit,
): Modifier {
    val order = remember(ids) { ids.withIndex().associate { it.value to it.index } }
    val edge = with(LocalDensity.current) { 64.dp.toPx() }
    val haptics = LocalHapticFeedback.current
    val hold by rememberUpdatedState(onHold)
    val commit by rememberUpdatedState(onMove)
    LaunchedEffect(drag, drag.moving) { if (drag.moving) drag.scroll(edge) }
    return pointerInput(drag, order) {
        awaitEachGesture {
            val down = awaitFirstDown(requireUnconsumed = false)
            val press = awaitLongPressOrCancellation(down.id) ?: return@awaitEachGesture
            val id = drag.start(press.position.y, order) ?: return@awaitEachGesture
            try {
                hold(id)
                haptics.performHapticFeedback(HapticFeedbackType.LongPress)
                // Consume release before a row click can start playback or change the selection.
                while (true) {
                    val event = awaitPointerEvent(PointerEventPass.Initial)
                    val change = event.changes.firstOrNull { it.id == press.id } ?: break
                    if (change.isConsumed || event.changes.size > 1) break
                    change.consume()
                    // The last move event may predate the row where the finger actually lifts.
                    drag.move(change.position.y, viewConfiguration.touchSlop)
                    if (change.pressed) continue
                    if (drag.moving && drag.from != drag.to && drag.to in ids.indices)
                        commit(drag.from, drag.to)
                    break
                }
            } finally {
                drag.reset()
            }
        }
    }
}

internal fun Modifier.reordering(drag: PlaylistDrag, index: Int) = graphicsLayer {
    alpha = if (drag.moving && drag.from == index) 0f else 1f
    translationY = drag.translation(index)
}
