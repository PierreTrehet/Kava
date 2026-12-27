@file:androidx.annotation.OptIn(androidx.media3.common.util.UnstableApi::class)

package com.kava.mobile

import android.app.Activity
import android.content.pm.ActivityInfo
import android.view.View
import android.view.ViewGroup
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.calculateCentroidSize
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.OpenInNew
import androidx.compose.material.icons.automirrored.outlined.QueueMusic
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import kotlin.math.roundToInt
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.media3.common.C
import androidx.media3.common.Player
import androidx.media3.ui.AspectRatioFrameLayout
import androidx.media3.ui.PlayerView
import kotlinx.coroutines.delay

@Composable
private fun position(player: Player, id: String, revision: Int, interval: Long): Long {
    val position by
        produceState(player.currentPosition.coerceAtLeast(0), player, id, revision) {
            do {
                value = player.currentPosition.coerceAtLeast(0)
                delay(interval)
            } while (player.isPlaying)
        }
    return position
}

@Composable
fun MiniPlayer(model: KavaModel, item: Media) {
    val player = model.player ?: return
    val revision = model.playerVersion
    val playing = player.isPlaying
    val elapsed = position(player, item.id, revision, 750)
    val total = player.duration.takeIf { it > 0 } ?: item.seconds * 1000
    Column(
        Modifier.fillMaxWidth()
            .background(Forest)
            .clickable { model.expanded = true }
            .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Horizontal))
    ) {
        LinearProgressIndicator(
            { if (total > 0) elapsed.toFloat() / total else 0f },
            Modifier.fillMaxWidth().height(3.dp),
            Gold,
            Color.White.copy(.16f),
            drawStopIndicator = {},
        )
        Row(
            Modifier.fillMaxWidth().padding(start = 12.dp, end = 4.dp, top = 9.dp, bottom = 9.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            val wide = labelWidth() >= 390.dp
            if (item.kind == Kind.VIDEO) {
                Box(
                    Modifier.width(if (wide) 82.dp else 68.dp)
                        .height(48.dp)
                        .clip(androidx.compose.foundation.shape.RoundedCornerShape(8.dp))
                        .background(Color.Black)
                        .semantics { contentDescription = "Vidéo en cours · ${item.title}" }
                        .clickable { model.expanded = true }
                ) {
                    if (player.playbackState == Player.STATE_ENDED)
                        Art(item, Modifier.fillMaxSize())
                    else VideoSurface(player, Modifier.fillMaxSize(), false)
                }
            } else Art(item, Modifier.size(48.dp))
            Spacer(Modifier.width(10.dp))
            Column(Modifier.weight(1f)) {
                Text(
                    item.title,
                    style = type(14, 800),
                    color = Cream,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    item.creator.ifBlank { item.source },
                    style = type(12),
                    color = Cream.copy(.8f),
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            if (wide && player.hasPreviousMediaItem())
                ActionIcon(Icons.Outlined.SkipPrevious, "Précédent", Cream) {
                    player.seekToPreviousMediaItem()
                }
            IconButton({ player.togglePlayback() }) {
                Box(
                    Modifier.size(39.dp).background(Gold, CircleShape),
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(
                        if (playing) Icons.Outlined.Pause else Icons.Outlined.PlayArrow,
                        if (playing) "Pause" else "Lecture",
                        tint = Forest,
                    )
                }
            }
            if (player.hasNextMediaItem())
                ActionIcon(Icons.Outlined.SkipNext, "Suivant", Cream) {
                    player.seekToNextMediaItem()
                }
            ActionIcon(Icons.Outlined.Close, "Fermer le lecteur", Cream) {
                player.stop()
                player.clearMediaItems()
            }
        }
    }
}

@Composable
@OptIn(ExperimentalMaterial3Api::class)
fun PlayerScreen(model: KavaModel, item: Media, library: List<Media>) {
    val player = model.player ?: return
    val revision = model.playerVersion
    val context = LocalContext.current
    val video = item.kind == Kind.VIDEO
    val stream = model.app.streams.sessions[item.id]
    val online = stream != null && !item.ready
    val onlyStream = online && stream?.retained == false
    var fullscreen by rememberSaveable { mutableStateOf(false) }
    var queue by rememberSaveable { mutableStateOf(false) }
    var speed by remember { mutableStateOf(false) }
    val playing = player.isPlaying
    val total = player.duration.takeIf { it != C.TIME_UNSET && it > 0 } ?: item.seconds * 1000
    val elapsed = position(player, item.id, revision, 300)
    var seek by remember(item.id) { mutableStateOf<Float?>(null) }
    val current = seek?.toLong() ?: elapsed
    val window = LocalWindowInfo.current.containerSize
    val landscape = window.width > window.height
    val compact = with(LocalDensity.current) { window.height.toDp() < 758.dp }
    // An explicit exit in landscape lasts until the next rotation. Automatic fullscreen
    // follows the window back to portrait without changing the device orientation lock.
    var exited by rememberSaveable { mutableStateOf(false) }
    LaunchedEffect(landscape, video) { if (!landscape || !video) exited = false }
    var fill by rememberSaveable(item.id) { mutableStateOf(false) }
    val full = video && (fullscreen || landscape && !exited)
    val view = LocalView.current
    val activity = context as? Activity
    val closeFull = {
        fullscreen = false
        exited = landscape
        fill = false
        activity?.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
    }
    BackHandler(full) { closeFull() }
    DisposableEffect(full, view, activity) {
        val bars = activity?.window?.let { WindowCompat.getInsetsController(it, view) }
        if (full) {
            bars?.systemBarsBehavior =
                WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            bars?.hide(WindowInsetsCompat.Type.systemBars())
        }
        onDispose {
            if (full) {
                bars?.show(WindowInsetsCompat.Type.systemBars())
                if (activity?.isChangingConfigurations == false) {
                    activity.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
                }
            }
        }
    }
    DisposableEffect(playing, video) {
        view.keepScreenOn = playing && video
        onDispose { view.keepScreenOn = false }
    }
    LaunchedEffect(video, fullscreen) { if (!video && fullscreen) closeFull() }
    if (full) {
        var controlsVisible by remember { mutableStateOf(true) }
        Box(Modifier.fillMaxSize().background(Color.Black).videoPinch { fill = it }) {
            VideoSurface(player, Modifier.fillMaxSize(), true, fill) { controlsVisible = it }
            if (controlsVisible)
                Row(
                    Modifier.align(Alignment.TopStart)
                        .displayCutoutPadding()
                        .padding(12.dp)
                        .background(Color.Black.copy(.62f), CircleShape)
                ) {
                    ActionIcon(Icons.Outlined.FullscreenExit, "Quitter le plein écran", Cream) {
                        closeFull()
                    }
                    ActionIcon(Icons.Outlined.ScreenRotation, "Pivoter", Cream) {
                        fullscreen = true
                        activity?.requestedOrientation =
                            if (!landscape) ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
                            else ActivityInfo.SCREEN_ORIENTATION_SENSOR_PORTRAIT
                    }
                    ActionIcon(
                        if (fill) Icons.Outlined.ZoomOut else Icons.Outlined.ZoomIn,
                        if (fill) "Afficher toute la vidéo" else "Remplir l’écran",
                        Cream,
                    ) { fill = !fill }
                }
        }
        if (queue) QueueSheet(player, library, model, revision) { queue = false }
        return
    }
    PlayingBackground(compact) {
        Row(
            Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            ActionIcon(Icons.Outlined.KeyboardArrowDown, "Réduire le lecteur", Cream) {
                model.expanded = false
            }
            val origin = player.currentMediaItem?.playlistId
            val title =
                if (online) "En streaming"
                else if (origin != null) {
                    val lists by model.playlists.collectAsStateWithLifecycle()
                    lists.firstOrNull { it.id == origin }?.name ?: "En lecture"
                } else "En lecture"
            Column(Modifier.weight(1f), horizontalAlignment = Alignment.CenterHorizontally) {
                Text(
                    title,
                    style = type(15, 750),
                    color = Cream,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                if (!online && (player.mediaItemCount > 1 || origin != null))
                    Text(
                        "Titre ${player.currentMediaItemIndex + 1} sur ${player.mediaItemCount}",
                        style = type(12, 600),
                        color = Cream.copy(.8f),
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
            }
            if (onlyStream)
                ActionIcon(Icons.Outlined.Close, "Fermer le lecteur", Cream) {
                    player.stop()
                    player.clearMediaItems()
                }
            else
                ActionIcon(Icons.Outlined.MoreHoriz, "Options du média", Cream) {
                    model.menu = item
                }
        }
        Spacer(Modifier.height(if (compact) 4.dp else 16.dp))
        if (video) {
            Box(
                Modifier.widthIn(max = 590.dp)
                    .fillMaxWidth()
                    .aspectRatio(16f / 9f)
                    .videoPinch { zoom ->
                        if (zoom) {
                            fullscreen = true
                            fill = true
                        }
                    }
                    .clip(Round)
                    .background(Color.Black)
            ) {
                if (player.playbackState == Player.STATE_ENDED) Art(item, Modifier.fillMaxSize())
                else VideoSurface(player, Modifier.fillMaxSize(), false)
                Box(Modifier.matchParentSize().clickable { player.togglePlayback() })
                IconButton(
                    { fullscreen = true },
                    modifier =
                        Modifier.align(Alignment.BottomEnd)
                            .padding(7.dp)
                            .background(Color.Black.copy(.58f), CircleShape),
                ) {
                    Icon(Icons.Outlined.Fullscreen, "Plein écran", tint = Cream)
                }
            }
        } else {
            val side =
                with(LocalDensity.current) {
                    (window.height * (if (compact) .32f else .38f)).toDp().coerceAtMost(410.dp)
                }
            Art(item, Modifier.widthIn(max = side).fillMaxWidth().aspectRatio(1f).clip(Round))
        }
        Spacer(Modifier.height(if (compact) 10.dp else 20.dp))
        Row(
            Modifier.widthIn(max = 570.dp).fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(Modifier.weight(1f)) {
                Text(
                    item.title,
                    color = Cream,
                    style = type(if (compact) 18 else 21, 800),
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    item.creator.ifBlank { item.source },
                    color = Cream.copy(.72f),
                    style = type(15, 600),
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            if (item.ready)
                ActionIcon(
                    if (item.favorite) Icons.Outlined.Favorite else Icons.Outlined.FavoriteBorder,
                    if (item.favorite) "Retirer des favoris" else "Ajouter aux favoris",
                    if (item.favorite) Gold else Cream,
                ) {
                    model.favorite(item)
                }
        }
        if (model.playbackError.isNotBlank()) {
            Text(
                model.playbackError,
                color = Gold,
                style = type(14, 700),
                textAlign = TextAlign.Center,
                modifier = Modifier.padding(top = 12.dp),
            )
            if (online)
                TextAction("Réessayer", Icons.Outlined.Refresh, Gold) {
                    player.prepare()
                    player.play()
                }
            else
                TextAction("Ouvrir avec…", Icons.AutoMirrored.Outlined.OpenInNew, Gold) {
                    openMedia(context, item, false, model)
                }
        }
        val max = total.coerceAtLeast(1).toFloat()
        val buffered = if (online) player.bufferedPosition.toFloat().coerceIn(0f, max) else 0f
        val sliderColors =
            SliderDefaults.colors(
                thumbColor = Gold,
                activeTrackColor = Gold,
                inactiveTrackColor = Cream.copy(.26f),
            )
        Slider(
            value = current.toFloat().coerceIn(0f, max),
            onValueChange = { seek = it },
            onValueChangeFinished = {
                seek?.let { player.seekTo(it.toLong()) }
                seek = null
            },
            enabled = total > 0,
            valueRange = 0f..max,
            modifier =
                Modifier.widthIn(max = 570.dp)
                    .fillMaxWidth()
                    .padding(top = if (compact) 2.dp else 12.dp),
            colors = sliderColors,
            track = { state ->
                if (!online) SliderDefaults.Track(sliderState = state, colors = sliderColors)
                else
                    Box(
                        Modifier.fillMaxWidth()
                            .height(10.dp)
                            .clip(Pill)
                            .background(Cream.copy(.26f))
                    ) {
                        Box(
                            Modifier.fillMaxHeight()
                                .fillMaxWidth(buffered / max)
                                .background(Color(0xffafe3af))
                        )
                        Box(
                            Modifier.fillMaxHeight()
                                .fillMaxWidth(state.value / max)
                                .background(Gold)
                        )
                    }
            },
        )
        Row(
            Modifier.widthIn(max = 570.dp).fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            Text(duration(current / 1000), style = type(12, 650), color = Cream)
            Text(duration(total / 1000), style = type(12, 650), color = Cream)
        }
        Row(
            Modifier.widthIn(max = 465.dp)
                .fillMaxWidth()
                .padding(vertical = if (compact) 5.dp else 14.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            ActionIcon(Icons.Outlined.SkipPrevious, "Précédent", Cream) {
                if (player.hasPreviousMediaItem()) player.seekToPreviousMediaItem()
                else player.seekToPrevious()
            }
            ActionIcon(Icons.Outlined.Replay10, "Reculer de 10 secondes", Cream) {
                player.seekBack()
            }
            FilledIconButton(
                { player.togglePlayback() },
                Modifier.size(if (compact) 56.dp else 66.dp),
                colors =
                    IconButtonDefaults.filledIconButtonColors(
                        containerColor = Gold,
                        contentColor = Forest,
                    ),
            ) {
                if (player.playbackState == Player.STATE_BUFFERING)
                    CircularProgressIndicator(Modifier.size(30.dp), color = Green)
                else
                    Icon(
                        if (playing) Icons.Outlined.Pause else Icons.Outlined.PlayArrow,
                        if (playing) "Pause" else "Lecture",
                        Modifier.size(36.dp),
                    )
            }
            ActionIcon(Icons.Outlined.Forward10, "Avancer de 10 secondes", Cream) {
                player.seekForward()
            }
            ActionIcon(Icons.Outlined.SkipNext, "Suivant", Cream, player.hasNextMediaItem()) {
                player.seekToNextMediaItem()
            }
        }
        Row(
            Modifier.widthIn(max = 465.dp).fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceEvenly,
        ) {
            ActionIcon(
                Icons.Outlined.Shuffle,
                "Lecture aléatoire",
                if (player.shuffleModeEnabled) Gold else Cream,
            ) {
                player.shuffleModeEnabled = !player.shuffleModeEnabled
            }
            TextAction(
                "${player.playbackParameters.speed.toString().removeSuffix(".0")}×",
                color = Cream,
            ) {
                speed = true
            }
            ActionIcon(
                if (player.repeatMode == Player.REPEAT_MODE_ONE) Icons.Outlined.RepeatOne
                else Icons.Outlined.Repeat,
                "Répétition",
                if (player.repeatMode == Player.REPEAT_MODE_OFF) Cream else Gold,
            ) {
                player.repeatMode =
                    when (player.repeatMode) {
                        Player.REPEAT_MODE_OFF -> Player.REPEAT_MODE_ALL
                        Player.REPEAT_MODE_ALL -> Player.REPEAT_MODE_ONE
                        else -> Player.REPEAT_MODE_OFF
                    }
            }
            ActionIcon(Icons.AutoMirrored.Outlined.QueueMusic, "File de lecture", Cream) {
                queue = true
            }
        }
        if (online) StreamStatus(model, item, onlyStream)
        if (video)
            Box(Modifier.background(Forest.copy(alpha = .72f), Pill).padding(horizontal = 6.dp)) {
                TextAction("Plein écran", Icons.Outlined.Fullscreen, Gold) { fullscreen = true }
            }
    }
    if (queue) QueueSheet(player, library, model, revision) { queue = false }
    if (speed)
        KavaSheet({ speed = false }) {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                SectionTitle("Vitesse de lecture")
                listOf(.5f, .75f, 1f, 1.25f, 1.5f, 1.75f, 2f).forEach { rate ->
                    SheetAction(
                        if (player.playbackParameters.speed == rate) Icons.Outlined.CheckCircle
                        else Icons.Outlined.Speed,
                        if (rate == 1f) "Normale" else "${rate.toString().replace('.', ',')}×",
                    ) {
                        player.setPlaybackSpeed(rate)
                        speed = false
                    }
                }
            }
        }
}

@Composable
private fun StreamStatus(model: KavaModel, item: Media, onlyStream: Boolean) {
    val requestNotifications = rememberNotificationRequest()
    val active by model.transfers.progress.collectAsStateWithLifecycle()
    val progress = active?.takeIf { it.id == item.id }?.progress
    val percent = progress?.percent ?: item.progress
    val finishing = item.phase == Phase.SAVING || item.active && percent == 100
    val label =
        when {
            onlyStream -> if (model.saving) "Préparation…" else "Conserver hors connexion"
            finishing -> "Finalisation…"
            item.phase == Phase.ERROR -> "Échec · Réessayer"
            item.phase == Phase.PAUSED -> "En pause · Reprendre"
            item.phase == Phase.QUEUED -> "En attente"
            else ->
                if (percent < 0 && progress != null && progress.speed > 0)
                    "Téléchargement · ${fileSize(progress.speed)}/s"
                else "Téléchargement"
        }
    Column(
        Modifier.widthIn(max = 440.dp)
            .padding(bottom = 6.dp)
            .clip(Round)
            .background(Forest.copy(.85f))
            .clickable(enabled = !model.saving && !finishing) {
                if (onlyStream) {
                    requestNotifications()
                    model.keepOffline(item.id)
                } else if (item.phase == Phase.ERROR || item.phase == Phase.PAUSED)
                    model.action { model.transfers.resume(listOf(item.id)) }
                else model.menu = item
            }
            .padding(horizontal = 14.dp, vertical = 10.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Row(Modifier.heightIn(min = 28.dp), verticalAlignment = Alignment.CenterVertically) {
            Icon(
                if (onlyStream) Icons.Outlined.FileDownload else Icons.Outlined.Downloading,
                null,
                Modifier.size(20.dp),
                Gold,
            )
            Spacer(Modifier.width(8.dp))
            val showPercent = !onlyStream && !finishing && percent >= 0
            Text(
                label,
                style = type(13, 750),
                color = if (onlyStream) Gold else Cream,
                modifier = Modifier.weight(1f, fill = showPercent),
            )
            if (showPercent) {
                Spacer(Modifier.width(6.dp))
                Text("$percent %", style = type(14, 800), color = Gold)
            }
        }
        if (!onlyStream && !finishing && percent >= 0) {
            LinearProgressIndicator(
                { percent / 100f },
                Modifier.fillMaxWidth().height(4.dp).clip(Pill),
                Gold,
                Cream.copy(.25f),
                drawStopIndicator = {},
            )
            if (item.phase == Phase.RUNNING && progress != null)
                Row(
                    Modifier.fillMaxWidth().padding(top = 5.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    val size =
                        fileSize(progress.received) +
                            if (progress.total > 0) " / " + fileSize(progress.total) else ""
                    Text(size, style = type(12, 600), color = Cream.copy(.85f))
                    if (progress.speed > 0)
                        Text(
                            "${fileSize(progress.speed)}/s",
                            style = type(12, 600),
                            color = Cream.copy(.85f),
                        )
                }
        }
    }
}

/**
 * Anchor the original Kava hibiscus below the controls. A shorter screen reveals less of the flower
 * without pushing playback controls off screen.
 */
@Composable
private fun PlayingBackground(compact: Boolean, content: @Composable ColumnScope.() -> Unit) {
    val hibiscus = painterResource(R.drawable.hibiscus)
    var controlsHeight by remember { mutableIntStateOf(0) }
    Box(Modifier.fillMaxSize().background(Forest)) {
        Box(
            Modifier.matchParentSize().clipToBounds().drawWithCache {
                val width = minOf(size.width, 580.dp.toPx())
                val height = width * hibiscus.intrinsicSize.height / hibiscus.intrinsicSize.width
                val free = (size.height - controlsHeight).coerceAtLeast(0f)
                val rise = (free + height * .37f).coerceIn(height * .54f, height * .725f)
                val top = size.height - rise
                val shade = (1f - free / (height * .38f)).coerceIn(0f, 1f)
                val veil =
                    Brush.verticalGradient(
                        0f to Forest,
                        .16f to Forest.copy(alpha = .88f),
                        .43f to Forest.copy(alpha = .26f + .62f * shade),
                        .69f to Forest.copy(alpha = .08f + .60f * shade),
                        .88f to Forest.copy(alpha = .15f + .42f * shade),
                        1f to Forest.copy(alpha = .57f),
                        startY = top,
                        endY = size.height,
                    )
                onDrawBehind {
                    translate(left = (size.width - width) / 2, top = top) {
                        with(hibiscus) { draw(Size(width, height)) }
                    }
                    drawRect(veil, topLeft = Offset(0f, top), size = Size(size.width, rise))
                }
            }
        )
        Column(
            Modifier.fillMaxWidth()
                .onSizeChanged { controlsHeight = it.height }
                .safeDrawingPadding()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 20.dp, vertical = if (compact) 4.dp else 10.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            content = content,
        )
    }
}

// Watch before PlayerView handles taps. Leave single-finger seeking and controls alone.
private fun Modifier.videoPinch(onZoom: (Boolean) -> Unit) = pointerInput(Unit) {
    awaitEachGesture {
        awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
        var start = 0f
        var zoomed = false
        var multi = false
        do {
            val event = awaitPointerEvent(PointerEventPass.Initial)
            if (event.changes.count { it.pressed } >= 2) {
                multi = true
                val radius = event.calculateCentroidSize()
                if (start == 0f) start = radius
                if (!zoomed && radius > 0f && kotlin.math.abs(radius - start) > viewConfiguration.touchSlop) {
                    onZoom(radius > start)
                    zoomed = true
                }
            }
            if (multi) event.changes.forEach { it.consume() }
        } while (event.changes.any { it.pressed })
    }
}

@Composable
private fun VideoSurface(
    player: Player,
    modifier: Modifier,
    controls: Boolean,
    fill: Boolean = false,
    onControls: (Boolean) -> Unit = {},
) {
    AndroidView(
        factory = { context ->
            PlayerView(context).apply {
                layoutParams =
                    ViewGroup.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        ViewGroup.LayoutParams.MATCH_PARENT,
                    )
                useController = controls
                if (controls)
                    setControllerVisibilityListener(
                        PlayerView.ControllerVisibilityListener { onControls(it == View.VISIBLE) }
                    )
                setShowSubtitleButton(true)
                setShowNextButton(true)
                setShowPreviousButton(true)
                setShowBuffering(PlayerView.SHOW_BUFFERING_WHEN_PLAYING)
            }
        },
        update = {
            it.resizeMode =
                if (fill) AspectRatioFrameLayout.RESIZE_MODE_ZOOM
                else AspectRatioFrameLayout.RESIZE_MODE_FIT
            it.player = player
        },
        onRelease = { it.player = null },
        modifier = modifier,
    )
}

@Composable
private fun QueueSheet(
    player: Player,
    library: List<Media>,
    model: KavaModel,
    revision: Int,
    close: () -> Unit,
) {
    val byId = remember(library) { library.associateBy { it.id } }
    val items =
        remember(player, revision) {
            List(player.mediaItemCount) { player.getMediaItemAt(it).mediaId }
        }
    val current = player.currentMediaItemIndex
    val state = rememberLazyListState(initialFirstVisibleItemIndex = (current - 1).coerceAtLeast(0))
    val drag = remember(state) { PlaylistDrag(state) }
    val gestures = Modifier.reorderGestures(drag, items) { from, to ->
        model.moveInQueue(items, from, to)
    }
    val streams = model.app.streams
    KavaSheet(close) {
        SectionTitle("File de lecture · ${items.size}") { TextAction("Fermer", onClick = close) }
        if (items.size > 1)
            Text(
                if (player.shuffleModeEnabled) "Déplacer un titre désactive la lecture aléatoire."
                else "Maintiens un titre et fais-le glisser pour le déplacer.",
                style = type(13),
                color = Muted,
                modifier = Modifier.padding(bottom = 10.dp),
            )
        Box(Modifier.clipToBounds()) {
            LazyColumn(state = state, modifier = if (items.size > 1) gestures else Modifier) {
                itemsIndexed(items, key = { _, id -> id }) { i, id ->
                    val item = byId[id] ?: streams.sessions[id]?.media ?: return@itemsIndexed
                    val row = Modifier.reordering(drag, i)
                        .clickable {
                            if (player.currentMediaItemIndex != i) player.seekTo(i, item.position)
                            player.play()
                            close()
                        }
                        .semantics {
                            customActions = buildList {
                                if (i > 0) add(CustomAccessibilityAction("Monter") {
                                    model.moveInQueue(items, i, i - 1)
                                    true
                                })
                                if (i < items.lastIndex) add(CustomAccessibilityAction("Descendre") {
                                    model.moveInQueue(items, i, i + 1)
                                    true
                                })
                            }
                        }
                    QueueRow(item, current == i, row) {
                        model.removeFromQueue(items, i)
                    }
                }
            }
            if (drag.moving) {
                val id = drag.held
                val item = byId[id] ?: streams.sessions[id]?.media
                if (item != null)
                    Surface(
                        Modifier.fillMaxWidth()
                            .offset { IntOffset(0, drag.top.roundToInt()) }
                            .clearAndSetSemantics {},
                        color = Soft,
                        shape = Round,
                        shadowElevation = 8.dp,
                    ) {
                        QueueRow(item, true, Modifier)
                    }
            }
        }
    }
}

@Composable
private fun QueueRow(item: Media, active: Boolean, modifier: Modifier, onRemove: (() -> Unit)? = null) {
    Row(
        modifier.fillMaxWidth()
            .clip(Round)
            .background(if (active) Soft else Sheet)
            .padding(start = 6.dp, top = 8.dp, bottom = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(Icons.Outlined.DragIndicator, null, Modifier.size(20.dp), tint = Green)
        Spacer(Modifier.width(6.dp))
        ItemText(
            item.title,
            item.creator.ifBlank { item.source },
            Modifier.weight(1f).semantics { contentDescription = item.kind.label },
        )
        if (onRemove != null) ActionIcon(Icons.Outlined.Close, "Retirer de la file", onClick = onRemove)
        else Spacer(Modifier.size(48.dp))
    }
}
