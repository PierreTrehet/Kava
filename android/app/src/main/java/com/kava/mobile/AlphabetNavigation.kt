package com.kava.mobile

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.focusable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.ExpandMore
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.key.*
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.drawText
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import kotlin.math.roundToInt
import kotlinx.coroutines.delay

internal val RailWidth = 48.dp

@Composable
internal fun LibraryTabs(order: Order, choose: (Order) -> Unit) {
    val short = labelWidth() < 304.dp
    Row(
        Modifier.fillMaxWidth().background(Forest).selectableGroup().padding(horizontal = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        listOf(Order.NEW, Order.TITLE, Order.ARTIST).forEach { mode ->
            val active = mode == order || (mode == Order.NEW && !order.alphabetical)
            val label =
                when (mode) {
                    Order.TITLE -> if (short) "Titres" else "Titres A–Z"
                    Order.ARTIST -> if (short) "Artistes" else "Artistes A–Z"
                    else ->
                        when (order) {
                            Order.LAST -> "Lectures"
                            Order.SIZE -> "Taille"
                            else -> "Récents"
                        }
                }
            Box(
                Modifier.weight(1f).heightIn(min = 48.dp).selectable(active, role = Role.Tab) {
                    choose(mode)
                },
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    label,
                    Modifier.padding(vertical = 9.dp),
                    color = if (active) Gold else Cream,
                    style = type(if (short) 13 else 14, if (active) 800 else 650),
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                if (active)
                    Box(
                        Modifier.align(Alignment.BottomCenter)
                            .fillMaxWidth(.76f)
                            .height(3.dp)
                            .background(Gold, Pill)
                    )
            }
        }
    }
}

@Composable
internal fun LetterPicker(
    sections: List<LetterSection>,
    current: State<LetterSection>,
    select: (LetterSection) -> Unit,
) {
    var open by remember { mutableStateOf(false) }
    Row(
        Modifier.heightIn(min = 48.dp)
            .clip(Pill)
            .clickable { open = true }
            .clearAndSetSemantics {
                contentDescription = "Choisir une lettre"
                role = Role.Button
                onClick {
                    open = true
                    true
                }
            }
            .background(Soft, Pill)
            .padding(horizontal = 13.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text("A–Z", style = type(15, 800), color = Green)
        Icon(Icons.Outlined.ExpandMore, null, modifier = Modifier.size(18.dp), tint = Green)
    }
    if (open)
        KavaSheet({ open = false }) {
            SectionTitle("Choisir une lettre")
            val diameter =
                with(LocalDensity.current) { type(18).lineHeight.toDp() + 14.dp }
                    .coerceAtLeast(42.dp)
            LazyVerticalGrid(columns = GridCells.Adaptive((diameter + 6.dp).coerceAtLeast(50.dp))) {
                items(sections, key = { it.letter.toString() }) { section ->
                    Box(
                        Modifier.heightIn(min = (diameter + 8.dp).coerceAtLeast(54.dp))
                            .clip(Round)
                            .selectable(current.value == section, role = Role.Button) {
                                open = false
                                select(section)
                            },
                        contentAlignment = Alignment.Center,
                    ) {
                        Box(
                            Modifier.size(diameter)
                                .background(
                                    if (current.value == section) Green else Soft,
                                    CircleShape,
                                ),
                            contentAlignment = Alignment.Center,
                        ) {
                            Text(
                                section.letter.toString(),
                                color = if (current.value == section) Cream else Green,
                                style = type(18, 800),
                            )
                        }
                    }
                }
            }
        }
}

/** A single continuous target keeps the finger captured when it strays over the cards. */
@Composable
internal fun BoxScope.AlphabetRail(
    sections: List<LetterSection>,
    current: State<LetterSection>,
    artist: Boolean,
    label: String = if (artist) "Artistes A–Z" else "Titres A–Z",
    onHold: (Boolean) -> Unit = {},
    select: (LetterSection) -> Unit,
) {
    if (sections.size < 2) return
    val haptic = LocalHapticFeedback.current
    var held by remember(sections) { mutableStateOf(false) }
    var preview by remember(sections) { mutableStateOf<LetterSection?>(null) }
    val active = if (held) preview ?: current.value else current.value
    val latestSelect by rememberUpdatedState(select)
    val latestHold by rememberUpdatedState(onHold)
    LaunchedEffect(preview, held) {
        if (!held && preview != null) {
            delay(560)
            preview = null
        }
    }
    val jump: (Int) -> Boolean = { i ->
        val section = sections[i.coerceIn(sections.indices)]
        preview = section
        latestSelect(section)
        true
    }
    val index = sections.indexOf(active).coerceAtLeast(0)
    BoxWithConstraints(
        Modifier.align(Alignment.CenterEnd).fillMaxHeight().padding(vertical = 6.dp)
    ) {
        val height = minOf(maxHeight, (sections.size * 44).dp)
        if (height < 56.dp) return@BoxWithConstraints
        val slot = height / sections.size
        val measurer = rememberTextMeasurer()
        val density = LocalDensity.current
        val font = with(density) { (slot * .71f).coerceIn(11.dp, 14.dp).toSp() }
        // On a short screen, show fewer landmarks, keeping every letter touchable.
        val step = if (slot >= 12.dp) 1 else kotlin.math.ceil(17.dp / slot).toInt()
        val labels =
            remember(sections, font, measurer) {
                sections.map {
                    measurer.measure(
                        it.letter.toString(),
                        type(12, 800).copy(fontSize = font, lineHeight = font * 1.2f),
                    )
                }
            }
        Box(Modifier.align(Alignment.CenterEnd).height(height).width(RailWidth)) {
            Canvas(
                Modifier.fillMaxSize()
                    .semantics {
                        contentDescription = label
                        stateDescription = "Lettre ${active.letter}"
                        progressBarRangeInfo =
                            ProgressBarRangeInfo(
                                index.toFloat(),
                                0f..sections.lastIndex.toFloat(),
                                sections.size - 2,
                            )
                        setProgress { jump(it.roundToInt()) }
                    }
                    .onKeyEvent {
                        if (it.type != KeyEventType.KeyDown) false
                        else
                            when (it.key) {
                                Key.DirectionUp,
                                Key.DirectionLeft -> jump(index - 1)
                                Key.DirectionDown,
                                Key.DirectionRight -> jump(index + 1)
                                Key.MoveHome -> jump(0)
                                Key.MoveEnd -> jump(sections.lastIndex)
                                else ->
                                    sections
                                        .indexOfFirst { section ->
                                            section.letter ==
                                                it.utf16CodePoint.toChar().uppercaseChar()
                                        }
                                        .takeIf { value -> value >= 0 }
                                        ?.let(jump) ?: false
                            }
                    }
                    .focusable()
                    .pointerInput(sections) {
                        awaitEachGesture {
                            val down = awaitFirstDown()
                            down.consume()
                            held = true
                            latestHold(true)
                            var previous = -1
                            fun visit(y: Float) {
                                val next = letterAt(y, size.height, sections.size)
                                if (next == previous) return
                                if (previous != -1)
                                    haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                                previous = next
                                preview = sections[next]
                                latestSelect(sections[next])
                            }
                            try {
                                visit(down.position.y)
                                while (true) {
                                    val change =
                                        awaitPointerEvent().changes.firstOrNull { it.id == down.id }
                                            ?: break
                                    if (change.isConsumed) break
                                    visit(change.position.y)
                                    change.consume()
                                    if (!change.pressed) break
                                }
                            } finally {
                                held = false
                                latestHold(false)
                            }
                        }
                    }
            ) {
                val x = size.width / 2
                val unit = size.height / sections.size
                val radius = 14.dp.toPx()
                drawRoundRect(
                    Soft,
                    Offset(x - radius, 0f),
                    Size(radius * 2, size.height),
                    CornerRadius(radius),
                )
                labels.forEachIndexed { i, label ->
                    val selected = i == index
                    val edge = if (step == 1) minOf(unit / 2, 9.dp.toPx()) else 9.dp.toPx()
                    val center = Offset(x, ((i + .5f) * unit).coerceIn(edge, size.height - edge))
                    if (selected)
                        drawCircle(
                            if (held) Gold else Green,
                            minOf(12.dp.toPx(), maxOf(7.dp.toPx(), unit * .48f)),
                            center,
                        )
                    if (
                        selected ||
                            step == 1 ||
                            ((i % step == 0 || i == sections.lastIndex) &&
                                kotlin.math.abs(i - index) * unit >= 15.dp.toPx() &&
                                (i == sections.lastIndex ||
                                    (sections.lastIndex - i) * unit >= 15.dp.toPx()))
                    ) {
                        drawText(
                            label,
                            color = if (selected && !held) Cream else Green,
                            topLeft = center - Offset(label.size.width / 2f, label.size.height / 2f),
                        )
                    } else if (
                        unit >= 5.dp.toPx() &&
                            kotlin.math.abs(i - index) * unit > 10.dp.toPx() &&
                            i > 0 &&
                            i < sections.lastIndex
                    ) {
                        drawCircle(Muted.copy(alpha = .6f), 1.dp.toPx(), center)
                    }
                }
            }
            preview?.let { selected ->
                val diameter = minOf(62.dp, height)
                val top =
                    (slot * (sections.indexOf(selected) + .5f) - diameter / 2).coerceIn(
                        0.dp,
                        height - diameter,
                    )
                Box(
                    Modifier.align(Alignment.TopEnd)
                        .offset(x = -52.dp, y = top)
                        .requiredSize(diameter)
                        .shadow(6.dp, CircleShape)
                        .background(Green, CircleShape)
                        .clearAndSetSemantics {},
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        selected.letter.toString(),
                        style =
                            type(31, 800)
                                .copy(
                                    fontSize = with(density) { 32.dp.toSp() },
                                    lineHeight = with(density) { 40.dp.toSp() },
                                ),
                        color = Gold,
                        maxLines = 1,
                    )
                }
            }
        }
    }
}
