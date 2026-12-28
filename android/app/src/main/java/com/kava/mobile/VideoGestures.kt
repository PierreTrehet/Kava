@file:OptIn(androidx.compose.ui.ExperimentalComposeUiApi::class)

package com.kava.mobile

import android.graphics.Bitmap
import android.media.MediaMetadataRetriever
import android.util.LruCache
import android.view.MotionEvent
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.*
import androidx.compose.foundation.layout.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.input.pointer.*
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.core.net.toUri
import androidx.media3.common.Player
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext

internal fun tapJump(
    x: Float,
    y: Float,
    profile: PlaybackProfile,
    enabled: Boolean = true,
    multi: Boolean = false,
): Int =
    when {
        !enabled || multi || y !in 0.18f..0.78f -> 0
        x in 0f..0.32f -> -profile.back
        x in 0.68f..1f -> profile.forward
        else -> 0
    }

private fun Player.skip(seconds: Int) {
    if (seconds != 0 && isCurrentMediaItemSeekable)
        seekTo(boundedSeek(currentPosition, duration, seconds))
}

@Composable
internal fun SeekButton(player: Player, seconds: Int) {
    val icon =
        when (seconds) {
            -5 -> Icons.Outlined.Replay5
            -10 -> Icons.Outlined.Replay10
            -30 -> Icons.Outlined.Replay30
            5 -> Icons.Outlined.Forward5
            10 -> Icons.Outlined.Forward10
            30 -> Icons.Outlined.Forward30
            else -> if (seconds < 0) Icons.Outlined.FastRewind else Icons.Outlined.FastForward
        }
    val label = if (seconds < 0) "Reculer de " + -seconds else "Avancer de $seconds"
    ActionIcon(icon, "$label secondes", Cream, player.isCurrentMediaItemSeekable) {
        player.skip(seconds)
    }
}

internal fun Modifier.videoTaps(enabled: Boolean, player: Player, profile: PlaybackProfile) =
    pointerInput(enabled, player, profile) {
        detectTapGestures(
            onDoubleTap =
                if (!enabled) null
                else
                    { offset ->
                        player.skip(tapJump(offset.x / size.width, offset.y / size.height, profile))
                    },
            onTap = { player.togglePlayback() },
        )
    }

/** Observe before PlayerView. A cancelled pinch can never count as either tap of a jump. */
internal fun Modifier.videoPinch(
    enabled: Boolean,
    player: Player? = null,
    profile: PlaybackProfile = PlaybackProfile(),
    onZoom: (Boolean) -> Unit,
): Modifier =
    if (!enabled) this
    else
        pointerInput(player, profile) {
            var previous = 0L
            var lastSide = 0
            awaitEachGesture {
                val first =
                    awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
                var start = 0f
                var zoomed = false
                var multi = false
                var moved = false
                do {
                    val event = awaitPointerEvent(PointerEventPass.Initial)
                    if (event.changes.count { it.pressed } >= 2) {
                        multi = true
                        lastSide = 0
                        val radius = event.calculateCentroidSize()
                        if (start == 0f) start = radius
                        if (
                            !zoomed &&
                                radius > 0f &&
                                kotlin.math.abs(radius - start) > viewConfiguration.touchSlop
                        ) {
                            onZoom(radius > start)
                            zoomed = true
                        }
                    }
                    val point = event.changes.firstOrNull { it.id == first.id }
                    if (
                        point == null ||
                            (point.position - first.position).getDistance() >
                                viewConfiguration.touchSlop
                    )
                        moved = true
                    if (multi) event.changes.forEach { it.consume() }
                    else if (player != null && point?.changedToUpIgnoreConsumed() == true) {
                        val short =
                            point.uptimeMillis - first.uptimeMillis <=
                                viewConfiguration.longPressTimeoutMillis / 2
                        val side =
                            if (moved || !short) 0
                            else
                                tapJump(
                                    point.position.x / size.width,
                                    point.position.y / size.height,
                                    profile,
                                )
                        if (
                            side != 0 &&
                                side == lastSide &&
                                point.uptimeMillis - previous in
                                    viewConfiguration.doubleTapMinTimeMillis..viewConfiguration
                                            .doubleTapTimeoutMillis
                        ) {
                            player.skip(side)
                            lastSide = 0
                        } else lastSide = side
                        previous = point.uptimeMillis
                    }
                } while (event.changes.any { it.pressed })
            }
        }

internal fun Modifier.observeScrub(cancelled: (Boolean) -> Unit): Modifier =
    motionEventSpy { event ->
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> cancelled(false)
            MotionEvent.ACTION_CANCEL,
            MotionEvent.ACTION_POINTER_DOWN -> cancelled(true)
        }
    }

internal object SeekFrames {
    private val cache =
        object : LruCache<String, Bitmap>(8 * 1024 * 1024) {
            override fun sizeOf(key: String, value: Bitmap) = value.allocationByteCount
        }
    private val decoder = Dispatchers.IO.limitedParallelism(1)

    fun clear() = cache.evictAll()

    suspend fun frame(app: Kava, item: Media, second: Long): Bitmap? =
        withContext(decoder) {
            if (!item.availableLocally || item.kind != Kind.VIDEO) return@withContext null
            val key = item.id + "|" + item.uri + "|" + item.size + "|" + second
            cache.get(key)?.let {
                return@withContext it
            }
            val reader = MediaMetadataRetriever()
            try {
                reader.setDataSource(app, requireNotNull(item.uri).toUri())
                reader
                    .getScaledFrameAtTime(
                        second * 1_000_000L,
                        MediaMetadataRetriever.OPTION_CLOSEST_SYNC,
                        240,
                        135,
                    )
                    ?.also { cache.put(key, it) }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                null
            } finally {
                runCatching { reader.release() }
            }
        }
}

@Composable
internal fun BoxScope.SeekPreview(item: Media, millis: Long, chapter: Chapter?) {
    val app = LocalContext.current.applicationContext as Kava
    val second = millis / 1000L
    val frame by
        produceState<Bitmap?>(null, item.id, second) {
            value = null
            if (item.kind == Kind.VIDEO && item.availableLocally) {
                delay(120)
                value = SeekFrames.frame(app, item, second)
            }
        }
    Box(Modifier.matchParentSize(), contentAlignment = Alignment.BottomCenter) {
        Column(
            Modifier.wrapContentHeight(unbounded = true, align = Alignment.Bottom)
                .offset(y = (-44).dp)
                .widthIn(max = 255.dp)
                .background(Color.Black.copy(.9f), Round)
                .padding(9.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            frame?.let {
                Image(
                    it.asImageBitmap(),
                    null,
                    Modifier.size(144.dp, 81.dp),
                    contentScale = ContentScale.Fit,
                )
            }
            Text(duration(second), color = Gold, style = type(15, 800))
            if (chapter != null)
                Text(
                    chapter.title,
                    color = Cream,
                    style = type(13, 600),
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
        }
    }
}
