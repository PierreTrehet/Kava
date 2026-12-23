package com.kava.mobile

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp

/** When the keyboard takes most of a small window, leave room for the matches. */
@Composable
@OptIn(ExperimentalLayoutApi::class)
internal fun compactPlaylistSearch(): Boolean =
    WindowInsets.isImeVisible &&
        with(LocalDensity.current) {
            LocalWindowInfo.current.containerSize.height.toDp() / fontScale.coerceAtLeast(1f) <
                780.dp
        }

@Composable
internal fun PlaylistSearch(query: String, hint: String, update: (String) -> Unit) {
    val focus = LocalFocusManager.current
    var active by remember { mutableStateOf(false) }
    BasicTextField(
        value = query,
        onValueChange = update,
        modifier =
            Modifier.fillMaxWidth()
                .onFocusChanged { active = it.isFocused }
                .semantics { contentDescription = hint },
        singleLine = true,
        textStyle = type(14, 600).copy(color = Ink),
        cursorBrush = SolidColor(Green),
        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
        keyboardActions = KeyboardActions(onSearch = { focus.clearFocus() }),
        decorationBox = { edit ->
            Row(
                Modifier.fillMaxWidth()
                    .heightIn(min = 49.dp)
                    .background(Sheet, Round)
                    .border(
                        if (active) 2.dp else 1.dp,
                        if (active) Green else Color(0xffb6beac),
                        Round,
                    )
                    .padding(start = 13.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Icon(Icons.Outlined.Search, null, Modifier.size(22.dp), Muted)
                Spacer(Modifier.width(11.dp))
                Box(Modifier.weight(1f).padding(vertical = 10.dp)) {
                    if (query.isEmpty())
                        Text(
                            hint,
                            style = type(14),
                            color = Muted,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.clearAndSetSemantics {},
                        )
                    edit()
                }
                if (query.isNotEmpty())
                    ActionIcon(Icons.Outlined.Close, "Effacer la recherche") { update("") }
                else Spacer(Modifier.width(10.dp))
            }
        },
    )
}

@Composable
internal fun PlaylistSearchAndChoices(
    query: String,
    hint: String,
    update: (String) -> Unit,
    choices: (@Composable () -> Unit)?,
) {
    BoxWithConstraints(Modifier.fillMaxWidth()) {
        if (choices != null && maxWidth >= 530.dp) {
            Row(
                Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(12.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Box(Modifier.weight(0.40f)) { PlaylistSearch(query, hint, update) }
                Box(Modifier.weight(0.60f)) { choices() }
            }
        } else
            Column(Modifier.fillMaxWidth()) {
                PlaylistSearch(query, hint, update)
                Spacer(Modifier.height(5.dp))
                choices?.invoke()
            }
    }
}

@Composable
internal fun PlaylistChoices(labels: List<String>, selected: Int, choose: (Int) -> Unit) {
    val focus = LocalFocusManager.current
    val measure = rememberTextMeasurer()
    val style = type(13, 750)
    val gap = 7.dp
    // Measure the user's actual font. At large scales the last option must still be visible.
    BoxWithConstraints(Modifier.fillMaxWidth().selectableGroup()) {
        val perCell = (maxWidth - gap * (labels.size - 1)) / labels.size - 6.dp
        val room = with(LocalDensity.current) { perCell.roundToPx() }
        fun fits(label: String) =
            measure.measure(label, style, maxLines = 1, softWrap = false).size.width <= room
        val split = labels.size == 4 && labels.any { !fits(it) }
        val stackCounts = !split && labels.any { it.contains(" · ") && !fits(it) }
        val width = if (split) 2 else labels.size
        Column {
            labels.chunked(width).forEachIndexed { row, group ->
                Row(
                    Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(gap),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    group.forEachIndexed { column, label ->
                        val i = row * width + column
                        val on = selected == i
                        Box(
                            Modifier.weight(1f).heightIn(min = 48.dp).clip(Pill).selectable(
                                on,
                                role = Role.RadioButton,
                            ) {
                                focus.clearFocus()
                                choose(i)
                            },
                            contentAlignment = Alignment.Center,
                        ) {
                            Box(
                                Modifier.fillMaxWidth()
                                    .heightIn(min = 38.dp)
                                    .background(if (on) Green else Sheet, Pill)
                                    .border(1.dp, if (on) Green else Color(0xffc3cdbb), Pill)
                                    .padding(horizontal = 3.dp, vertical = 6.dp),
                                contentAlignment = Alignment.Center,
                            ) {
                                Text(
                                    if (stackCounts) label.replace(" · ", "\n") else label,
                                    color = if (on) Cream else Ink,
                                    style = style,
                                    textAlign = TextAlign.Center,
                                    modifier =
                                        if (stackCounts)
                                            Modifier.clearAndSetSemantics {
                                                contentDescription = label
                                            }
                                        else Modifier,
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
internal fun PlaylistTrackFilters(
    filter: TrackFilter,
    counts: TrackResults?,
    update: (TrackFilter) -> Unit,
) {
    val kinds = listOf(null, Kind.AUDIO, Kind.VIDEO)
    val labels =
        if (counts == null) listOf("Tout", "Audio", "Vidéos")
        else listOf("Tout · ${counts.total}", "Audio · ${counts.audio}", "Vidéos · ${counts.video}")
    PlaylistChoices(labels, kinds.indexOf(filter.kind)) { update(filter.copy(kind = kinds[it])) }
}

@Composable
internal fun PlaylistNoResults(label: String = "Aucun titre trouvé", reset: () -> Unit) {
    Column(
        Modifier.fillMaxWidth().padding(horizontal = 18.dp, vertical = 22.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Text(label, style = type(16, 750))
        TextAction("Effacer les filtres", Icons.Outlined.FilterAltOff, onClick = reset)
    }
}

@Composable
internal fun CompactPlaylistBar(
    title: String,
    back: (() -> Unit)? = null,
    toTop: () -> Unit,
    actions: @Composable RowScope.() -> Unit,
) {
    Row(
        Modifier.fillMaxWidth().background(Forest).padding(horizontal = 6.dp).heightIn(min = 52.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (back != null)
            ActionIcon(Icons.AutoMirrored.Outlined.ArrowBack, "Retour", Cream, onClick = back)
        Text(
            title,
            style = type(16, 800),
            color = Cream,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier =
                Modifier.weight(1f)
                    .clickable(onClickLabel = "Revenir en haut", onClick = toTop)
                    .padding(start = if (back == null) 12.dp else 0.dp, top = 12.dp, bottom = 12.dp),
        )
        ActionIcon(Icons.Outlined.Search, "Recherche et filtres", Cream, onClick = toTop)
        actions()
    }
}
