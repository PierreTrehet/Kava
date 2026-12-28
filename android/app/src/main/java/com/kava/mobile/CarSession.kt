@file:androidx.annotation.OptIn(androidx.media3.common.util.UnstableApi::class)

package com.kava.mobile

import android.os.Process
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.Player
import androidx.media3.session.LibraryResult
import androidx.media3.session.MediaLibraryService.LibraryParams
import androidx.media3.session.MediaLibraryService.MediaLibrarySession
import androidx.media3.session.MediaSession
import androidx.media3.session.MediaSession.ConnectionResult
import androidx.media3.session.MediaSession.ControllerInfo
import androidx.media3.session.MediaSession.MediaItemsWithStartPosition
import androidx.media3.session.SessionError
import androidx.room.withTransaction
import com.google.common.collect.ImmutableList
import com.google.common.util.concurrent.Futures
import com.google.common.util.concurrent.ListenableFuture
import com.google.common.util.concurrent.MoreExecutors
import com.google.common.util.concurrent.SettableFuture
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.merge
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

private fun CarRow.browseItem(): MediaItem {
    val type =
        when {
            media != null -> MediaMetadata.MEDIA_TYPE_MUSIC
            id == CarCatalog.PLAYLISTS -> MediaMetadata.MEDIA_TYPE_FOLDER_PLAYLISTS
            else -> MediaMetadata.MEDIA_TYPE_FOLDER_MIXED
        }
    val info =
        MediaMetadata.Builder()
            .setIsBrowsable(media == null)
            .setIsPlayable(media != null)
            .setMediaType(type)
            .setArtist(media?.performer)
            .setTitle(title)
            .build()
    // Lists sent to the car contain only opaque IDs. The playback URI stays in the service.
    return MediaItem.Builder().setMediaId(id).setMediaMetadata(info).build()
}

internal suspend fun Kava.carCatalog(): CarCatalog {
    val rows =
        database.withTransaction {
            Triple(catalog.carAudio(), catalog.allPlaylists(), catalog.allMembers())
        }
    return withContext(Dispatchers.Default) { CarCatalog(rows.first, rows.second, rows.third) }
}

internal class CarSession(private val app: Kava, private val scope: CoroutineScope) :
    MediaLibrarySession.Callback {
    private val lock = Mutex()
    private var generation = 0L
    private var snapshot: CarCatalog? = null
    private val subscriptions = linkedSetOf<String>()

    private fun ControllerInfo.local() = uid == Process.myUid() && packageName == app.packageName

    fun accepts(controller: ControllerInfo) = controller.local() || controller.isTrusted

    private fun ControllerInfo.driver(session: MediaSession) =
        isTrusted &&
            (session.isAutoCompanionController(this) ||
                session.isAutomotiveController(this) ||
                packageName == "com.google.android.projection.gearhead" ||
                packageName == "com.google.android.googlequicksearchbox")

    private fun ControllerInfo.canBrowse(session: MediaSession) =
        !app.discreet.value && (local() || driver(session))

    override fun onConnect(session: MediaSession, controller: ControllerInfo): ConnectionResult {
        if (!accepts(controller)) return ConnectionResult.reject()
        if (controller.local()) return super.onConnect(session, controller)
        // A notification listener can control playback, but cannot browse or supply a file.
        val driver = controller.driver(session)
        val commands =
            Player.Commands.Builder()
                .add(Player.COMMAND_GET_CURRENT_MEDIA_ITEM)
                .add(Player.COMMAND_GET_METADATA)
                .add(Player.COMMAND_PLAY_PAUSE)
                .add(Player.COMMAND_PREPARE)
                .add(Player.COMMAND_STOP)
                .add(Player.COMMAND_SEEK_IN_CURRENT_MEDIA_ITEM)
                .add(Player.COMMAND_SEEK_BACK)
                .add(Player.COMMAND_SEEK_FORWARD)
                .add(Player.COMMAND_SEEK_TO_NEXT)
                .add(Player.COMMAND_SEEK_TO_PREVIOUS)
                .add(Player.COMMAND_SEEK_TO_NEXT_MEDIA_ITEM)
                .add(Player.COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM)
        if (driver)
            commands.add(Player.COMMAND_SET_MEDIA_ITEM).add(Player.COMMAND_CHANGE_MEDIA_ITEMS)
        return ConnectionResult.AcceptedResultBuilder(session)
            .setAvailableSessionCommands(
                if (driver) ConnectionResult.DEFAULT_SESSION_AND_LIBRARY_COMMANDS
                else ConnectionResult.DEFAULT_SESSION_COMMANDS
            )
            .setAvailablePlayerCommands(commands.build())
            .build()
    }

    fun observe(session: MediaLibrarySession) {
        scope.launch {
            merge(
                    app.database.invalidationTracker
                        .createFlow("media", "members", "playlists", emitInitialState = false)
                        .map { Unit },
                    app.discreet.drop(1).map { Unit },
                )
                .collect {
                    generation++
                    val before = snapshot
                    snapshot = null
                    subscriptions.removeAll { session.getSubscribedControllers(it).isEmpty() }
                    if (subscriptions.isEmpty()) return@collect
                    val current =
                        if (app.discreet.value) null else runCatching { catalog() }.getOrNull()
                    subscriptions.toList().forEach { id ->
                        val next = current?.children(id).orEmpty()
                        if (before == null || current == null || before.children(id) != next)
                            session.notifyChildrenChanged(id, next.size, null)
                    }
                }
        }
    }

    private suspend fun catalog(): CarCatalog =
        lock.withLock {
            snapshot?.let {
                return@withLock it
            }
            val version = generation
            val next = app.carCatalog()
            if (generation == version && !app.discreet.value) snapshot = next
            next
        }

    private fun <T> request(block: suspend () -> T): ListenableFuture<T> {
        val result = SettableFuture.create<T>()
        val job =
            scope.launch {
                try {
                    result.set(block())
                } catch (_: CancellationException) {
                    result.cancel(false)
                } catch (failure: Exception) {
                    result.setException(failure)
                }
            }
        job.invokeOnCompletion { if (!result.isDone) result.cancel(false) }
        result.addListener({ if (result.isCancelled) job.cancel() }, MoreExecutors.directExecutor())
        return result
    }

    private fun <T : Any> library(
        session: MediaLibrarySession,
        controller: ControllerInfo,
        block: (CarCatalog) -> LibraryResult<T>,
    ): ListenableFuture<LibraryResult<T>> = request {
        if (!controller.canBrowse(session))
            return@request LibraryResult.ofError<T>(SessionError.ERROR_PERMISSION_DENIED)
        val current = catalog()
        if (!controller.canBrowse(session))
            LibraryResult.ofError(SessionError.ERROR_PERMISSION_DENIED)
        else block(current)
    }

    override fun onGetLibraryRoot(
        session: MediaLibrarySession,
        browser: ControllerInfo,
        params: LibraryParams?,
    ): ListenableFuture<LibraryResult<MediaItem>> =
        Futures.immediateFuture(
            if (browser.canBrowse(session))
                LibraryResult.ofItem(CarRow(CarCatalog.ROOT, "Kava").browseItem(), params)
            else LibraryResult.ofError(SessionError.ERROR_PERMISSION_DENIED)
        )

    override fun onGetItem(session: MediaLibrarySession, browser: ControllerInfo, mediaId: String) =
        library<MediaItem>(session, browser) { catalog ->
            val row = catalog.item(mediaId)
            if (row == null) LibraryResult.ofError(SessionError.ERROR_BAD_VALUE)
            else LibraryResult.ofItem(row.browseItem(), null)
        }

    override fun onSubscribe(
        session: MediaLibrarySession,
        browser: ControllerInfo,
        parentId: String,
        params: LibraryParams?,
    ): ListenableFuture<LibraryResult<Void>> {
        if (
            browser.canBrowse(session) &&
                parentId.length <= 80 &&
                subscriptions.size < CarCatalog.LIMIT + 4
        )
            subscriptions.add(parentId)
        return super.onSubscribe(session, browser, parentId, params)
    }

    override fun onGetChildren(
        session: MediaLibrarySession,
        browser: ControllerInfo,
        parentId: String,
        page: Int,
        pageSize: Int,
        params: LibraryParams?,
    ) =
        library<ImmutableList<MediaItem>>(session, browser) { catalog ->
            val rows = catalog.children(parentId).carPage(page, pageSize)
            LibraryResult.ofItemList(rows.map { it.browseItem() }, params)
        }

    override fun onSearch(
        session: MediaLibrarySession,
        browser: ControllerInfo,
        query: String,
        params: LibraryParams?,
    ) =
        library<Void>(session, browser) { catalog ->
            session.notifySearchResultChanged(browser, query, catalog.search(query).size, params)
            LibraryResult.ofVoid()
        }

    override fun onGetSearchResult(
        session: MediaLibrarySession,
        browser: ControllerInfo,
        query: String,
        page: Int,
        pageSize: Int,
        params: LibraryParams?,
    ) =
        library<ImmutableList<MediaItem>>(session, browser) { catalog ->
            val rows = catalog.search(query).carPage(page, pageSize)
            LibraryResult.ofItemList(rows.map { it.browseItem() }, params)
        }

    private suspend fun resolve(
        session: MediaSession,
        controller: ControllerInfo,
        items: List<MediaItem>,
    ): CarQueue {
        require(controller.canBrowse(session) && items.size == 1)
        val catalog = catalog()
        require(controller.canBrowse(session))
        val request = items.single()
        val query = request.requestMetadata.searchQuery
        val id = if (query == null) request.mediaId else catalog.search(query).firstOrNull()?.id
        // Never forward a controller-provided URI, extras, headers or start position to ExoPlayer.
        return requireNotNull(id?.let(catalog::queue)) { "Titre indisponible dans Android Auto" }
    }

    override fun onSetMediaItems(
        mediaSession: MediaSession,
        controller: ControllerInfo,
        mediaItems: List<MediaItem>,
        startIndex: Int,
        startPositionMs: Long,
    ): ListenableFuture<MediaItemsWithStartPosition> {
        if (controller.local())
            return super.onSetMediaItems(
                mediaSession,
                controller,
                mediaItems,
                startIndex,
                startPositionMs,
            )
        return request {
            val queue = resolve(mediaSession, controller, mediaItems)
            val playable = queue.items.map { it.asPlayerItem(playlistId = queue.playlist) }
            MediaItemsWithStartPosition(playable, queue.index, queue.position)
        }
    }

    override fun onAddMediaItems(
        mediaSession: MediaSession,
        controller: ControllerInfo,
        mediaItems: List<MediaItem>,
    ): ListenableFuture<List<MediaItem>> {
        if (controller.local()) return super.onAddMediaItems(mediaSession, controller, mediaItems)
        return request {
            val queue = resolve(mediaSession, controller, mediaItems)
            listOf(queue.items[queue.index].asPlayerItem(playlistId = queue.playlist))
        }
    }
}
