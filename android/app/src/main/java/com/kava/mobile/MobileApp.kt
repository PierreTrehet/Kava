@file:OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)

package com.kava.mobile

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.QueueMusic
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.flow.collectLatest

@Composable
fun MobileApp(model: KavaModel) {
    val media by model.media.collectAsStateWithLifecycle()
    val playlists by model.playlists.collectAsStateWithLifecycle()
    val members by model.members.collectAsStateWithLifecycle()
    val options by model.app.options.collectAsStateWithLifecycle()
    val library = remember(media) { media.filter { it.ready }.sortedByDescending { it.completed } }
    val currentId =
        remember(model.player, model.playerVersion) { model.player?.currentMediaItem?.mediaId }
    val stream = currentId?.let { model.app.streams.sessions[it] }
    val current = media.find { it.id == currentId && (it.ready || it.progressive) } ?: stream?.media
    val notices = remember { SnackbarHostState() }
    LaunchedEffect(model) {
        model.messages.collectLatest {
            notices.currentSnackbarData?.dismiss()
            notices.showSnackbar(it)
        }
    }

    val state = rememberSaveableStateHolder()
    val full = model.expanded && current != null
    BackHandler(model.page != Page.DOWNLOADS || full) {
        when {
            full -> model.expanded = false
            model.page == Page.PLAYLISTS && model.selectedPlaylist != null ->
                model.selectedPlaylist = null
            else -> model.page = Page.DOWNLOADS
        }
    }
    Box(Modifier.fillMaxSize().background(Paper)) {
        if (full) {
            PlayerScreen(model, current, library)
        } else {
            Column(
                Modifier.fillMaxSize()
                    .background(Forest)
                    .windowInsetsPadding(
                        WindowInsets.safeDrawing.only(
                            WindowInsetsSides.Top + WindowInsetsSides.Horizontal
                        )
                    )
                    .background(Paper)
                    .imePadding()
            ) {
                Box(Modifier.weight(1f)) {
                    state.SaveableStateProvider(model.page.name) {
                        when (model.page) {
                            Page.DOWNLOADS -> Downloads(model, media.filterNot { it.hidden })
                            Page.LIBRARY -> Library(model, library, options, playlists, members)
                            Page.PLAYLISTS -> Playlists(model, media)
                            Page.SETTINGS -> Settings(model, options, library)
                        }
                    }
                }
                val keyboard = WindowInsets.isImeVisible
                if (!keyboard) {
                    if (current != null) MiniPlayer(model, current)
                    if (model.selecting)
                        Spacer(Modifier.windowInsetsBottomHeight(WindowInsets.navigationBars))
                    else Navigation(model, media.count { it.active || it.phase == Phase.SAVING })
                }
            }
        }
        SnackbarHost(
            notices,
            modifier =
                Modifier.align(Alignment.BottomCenter)
                    .navigationBarsPadding()
                    .padding(bottom = if (full) 16.dp else 78.dp),
        ) {
            Snackbar(it, containerColor = Ink, contentColor = Cream, actionColor = Gold)
        }
    }
    model.menu?.let { item ->
        val latest = media.firstOrNull { it.id == item.id } ?: item
        MediaMenu(model, latest, playlists, members)
    }
    model.batch?.let { BatchDialog(model, it) }
    model.preview?.let { PreviewSheet(model, it, playlists, options, media) }
}

@Composable
private fun Navigation(model: KavaModel, active: Int) {
    val width = labelWidth()
    val icons =
        listOf(
            Icons.Outlined.Downloading,
            Icons.Outlined.LibraryMusic,
            Icons.AutoMirrored.Outlined.QueueMusic,
            Icons.Outlined.Settings,
        )
    HorizontalDivider(color = Rule)
    NavigationBar(containerColor = Sheet, tonalElevation = 0.dp) {
        Page.entries.forEachIndexed { index, page ->
            val selected = page == model.page
            val label =
                when {
                    width < 250.dp -> listOf("File", "Médias", "Listes", "Options")[index]
                    width < 319.dp && page == Page.LIBRARY -> "Médias"
                    else -> page.label
                }
            NavigationBarItem(
                selected,
                onClick = {
                    if (page == Page.PLAYLISTS && selected) model.selectedPlaylist = null
                    model.page = page
                },
                icon = {
                    Box {
                        Icon(icons[index], null, Modifier.size(23.dp))
                        if (index == 0 && active > 0)
                            Box(
                                Modifier.align(Alignment.TopEnd)
                                    .offset(x = 5.dp, y = (-3).dp)
                                    .size(8.dp)
                                    .background(if (selected) Gold else Green, CircleShape)
                            )
                    }
                },
                label = {
                    Text(
                        label,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        style = type(11, if (selected) 800 else 650),
                    )
                },
                colors =
                    NavigationBarItemDefaults.colors(
                        selectedIconColor = Color.White,
                        indicatorColor = Green,
                        selectedTextColor = Green,
                        unselectedIconColor = Muted,
                        unselectedTextColor = Muted,
                    ),
            )
        }
    }
}
