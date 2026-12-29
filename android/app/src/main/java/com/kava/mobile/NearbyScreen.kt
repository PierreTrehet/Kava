@file:OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)

package com.kava.mobile

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Computer
import androidx.compose.material.icons.outlined.Refresh
import androidx.compose.material3.HorizontalDivider
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.window.SecureFlagPolicy
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive

@Composable
private fun NearbyTabs(nearby: Nearby, ui: NearbyUi) {
    val tabs = rememberLazyListState()
    LaunchedEffect(ui.page) {
        val position = ui.page.ordinal
        if (tabs.layoutInfo.visibleItemsInfo.none {
                it.index == position && it.offset >= 0 &&
                    it.offset + it.size <= tabs.layoutInfo.viewportEndOffset
            }) tabs.animateScrollToItem((position - 1).coerceAtLeast(0))
    }
    LazyRow(
        state = tabs,
        modifier = Modifier.fillMaxWidth().background(Sheet),
        contentPadding = PaddingValues(horizontal = 14.dp, vertical = 3.dp),
        horizontalArrangement = Arrangement.spacedBy(7.dp),
    ) {
        items(NearbyPage.entries, key = { it.name }) { page ->
            val count = when (page) {
                NearbyPage.STREAMING -> ui.phone?.published ?: 0
                NearbyPage.RECEIVE -> ui.catalog.batches.size
                NearbyPage.SYNC -> ui.issues.size
                else -> 0
            }
            NearbyChoice(
                if (count > 0) "${page.label} · $count" else page.label,
                page == ui.page,
            ) { nearby.select(page) }
        }
    }
    HorizontalDivider(color = Rule)
}

/**
 * Mounted once with the activity. A remembered PC can notify us of new offers
 * only while the activity is visible. A transfer the user already approved
 * owns a foreground service and survives closing this dialog.
 */
@Composable
internal fun NearbyHost(model: KavaModel, nearby: Nearby) {
    val ui by nearby.ui.collectAsStateWithLifecycle()
    val owner = LocalLifecycleOwner.current
    LaunchedEffect(owner, ui.device?.id, ui.local.prefs.reconnect) {
        owner.lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            var pass = 0
            while (isActive) {
                // Refresh the live library promptly. Automatic transfers and
                // offline reconnection keep their slower, opt-in cadence.
                nearby.foreground(follow = pass++ % 4 == 0)
                delay(5_000)
            }
        }
    }
    LaunchedEffect(model.player, model.playerVersion) {
        nearby.active(model.player?.currentMediaItem?.mediaId)
    }
    LaunchedEffect(ui.notice, ui.visible) {
        if (ui.notice.isNotBlank()) {
            if (!ui.visible) model.message(ui.notice)
            nearby.clearNotice()
        }
    }
    LaunchedEffect(ui.queueRequest) { if (ui.queueRequest) nearby.queue(model) }
    if (!ui.visible) return
    Dialog(
        onDismissRequest = nearby::close,
        properties = DialogProperties(
            usePlatformDefaultWidth = false, decorFitsSystemWindows = false,
            securePolicy = if (ui.page == NearbyPage.DEVICE) SecureFlagPolicy.SecureOn
                else SecureFlagPolicy.Inherit,
        )
    ) {
        Column(
            Modifier.fillMaxSize().background(Forest)
                .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Top))
                .background(Paper)
                .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Horizontal + WindowInsetsSides.Bottom))
                .imePadding()
        ) {
            Header("Mes appareils", back = nearby::close, actions = {
                if (ui.device != null && ui.page != NearbyPage.DEVICE && !ui.working) {
                    HeaderAction(
                        if (ui.connected) Icons.Outlined.Refresh else Icons.Outlined.Computer,
                        if (ui.connected) "Actualiser" else "Reconnecter le PC"
                    ) { nearby.reconnect() }
                }
            })
            if (ui.device != null) NearbyTabs(nearby, ui)
            if (ui.error.isNotBlank()) NearbyNotice(ui.error, true, nearby::clearMessage)
            else if (ui.info.isNotBlank()) NearbyNotice(ui.info, false, nearby::clearMessage)
            NearbyProgress(nearby, ui)
            Box(Modifier.weight(1f).fillMaxWidth()) {
                key(ui.device?.id) {
                    when (if (ui.device == null) NearbyPage.DEVICE else ui.page) {
                        NearbyPage.DEVICE -> NearbyDevices(nearby, ui)
                        NearbyPage.PC -> NearbyBrowse(nearby, model, ui)
                        NearbyPage.STREAMING -> NearbyPhoneScreen(nearby, model, ui)
                        NearbyPage.RECEIVE -> NearbyInbox(nearby, model, ui)
                        NearbyPage.SEND -> NearbyOutgoing(nearby, model, ui)
                        NearbyPage.SYNC -> NearbyFollow(nearby, ui)
                        NearbyPage.LOG -> NearbyJournal(nearby, ui)
                    }
                }
            }
        }
        ui.review?.let { NearbySummary(nearby, it) }
        ui.pending?.let { NearbyCompareCode(nearby, it, ui.working) }
    }
}
