package com.kava.mobile

import android.app.Application
import android.content.ComponentName
import android.database.sqlite.SQLiteConstraintException
import android.net.Uri
import android.os.Bundle
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.core.content.ContextCompat
import androidx.core.net.toUri
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.session.MediaController
import androidx.media3.session.SessionToken
import androidx.room.withTransaction
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.flowOn
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch

enum class Page(val label: String) {
    DOWNLOADS("Transferts"),
    LIBRARY("Bibliothèque"),
    PLAYLISTS("Playlists"),
    SETTINGS("Réglages"),
}

class KavaModel(application: Application) : AndroidViewModel(application), Player.Listener {
    val app = application as Kava
    private val catalog = app.catalog
    private val events = Channel<String>(Channel.BUFFERED)
    val messages = events.receiveAsFlow()
    val media =
        catalog
            .observeMedia()
            .map { rows -> rows.map(Media::withReadableTags) }
            .flowOn(Dispatchers.Default)
            .stateIn(viewModelScope, SharingStarted.Eagerly, emptyList())
    val playlists =
        catalog.observePlaylists().stateIn(viewModelScope, SharingStarted.Eagerly, emptyList())
    val members =
        catalog.observeMembers().stateIn(viewModelScope, SharingStarted.Eagerly, emptyList())
    val waiting =
        catalog.observeWaiting().stateIn(viewModelScope, SharingStarted.Eagerly, emptyList())
    internal val playlistIndex =
        combine(playlists, members, media, waiting) { lists, rows, library, pending ->
                val tracks = library.associateBy { it.id }
                val groups = rows.groupBy { it.playlistId }
                val missing = pending.groupingBy { it.playlistId }.eachCount()
                lists.map { list ->
                    val group = groups[list.id].orEmpty()
                    val entries = playlistEntries(list, group, tracks)
                    PlaylistSummary(
                        list,
                        entries,
                        (missing[list.id] ?: 0) + group.size - entries.size,
                    )
                }
            }
            .flowOn(Dispatchers.Default)
            .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), null)
    val foldersToLink =
        catalog.observeFoldersToLink().stateIn(viewModelScope, SharingStarted.Eagerly, emptyList())
    val transfers = app.transfers

    var page by mutableStateOf(Page.DOWNLOADS)
    var link by mutableStateOf("")
        private set

    var allStories by mutableStateOf(false)
        private set

    fun switchStories() {
        if (saving || !Links.instagramStory(link)) return
        dismissPreview()
        allStories = !allStories
        analyze()
    }

    var analysisError by mutableStateOf("")
    var youTubeVerification by mutableStateOf<String?>(null)
        private set

    private val recent = RecentYouTube { android.os.SystemClock.elapsedRealtime() }
    private var forgetPreview: Job? = null
    var preview by mutableStateOf<Preview?>(null)
        private set

    var analyzing by mutableStateOf(false)
        private set

    var batch by mutableStateOf<String?>(null)
    var saving by mutableStateOf(false)
        private set

    var importing by mutableStateOf(false)
        private set

    var moving by mutableStateOf(false)
        private set

    var selectedPlaylist by mutableStateOf<String?>(null)
    internal var selecting by mutableStateOf(false)
    var expanded by mutableStateOf(false)
    var menu by mutableStateOf<Media?>(null)
    var player by mutableStateOf<MediaController?>(null)
        private set

    var playerVersion by mutableIntStateOf(0)
        private set

    var playbackError by mutableStateOf("")
    private var analysis: Job? = null
    private var nextPage = 1
    private val future =
        MediaController.Builder(
                app,
                SessionToken(app, ComponentName(app, PlaybackService::class.java)),
            )
            .buildAsync()

    init {
        // Refresh previously authorized Kava directories once per app opening, independently
        // of playback, the download queue and the first Room snapshot.
        action {
            app.recovered.await()
            val roots = app.files.kavaFolders().values.toList()
            if (roots.isNotEmpty()) import(roots, tree = true, automatic = true)
        }
        future.addListener(
            {
                runCatching { player = future.get().also { it.addListener(this) } }
                    .onFailure { message("Lecteur indisponible. Rouvre Kava.") }
            },
            ContextCompat.getMainExecutor(app),
        )
    }

    override fun onCleared() {
        player?.removeListener(this)
        MediaController.releaseFuture(future)
        super.onCleared()
    }

    fun message(text: String) {
        events.trySend(text)
    }

    fun action(block: suspend () -> Unit) {
        viewModelScope.launch {
            try {
                block()
            } catch (e: CancellationException) {
                throw e
            } catch (_: SQLiteConstraintException) {
                message("Ce nom est déjà utilisé.")
            } catch (e: Exception) {
                message(e.userMessage())
            }
        }
    }

    fun shared(text: String, refresh: Boolean = false) {
        val links = Links.shared(text)
        if (links.isEmpty()) {
            message("Aucun lien HTTP ou HTTPS trouvé.")
            return
        }
        page = Page.DOWNLOADS
        expanded = false
        menu = null
        if (!refresh && !allStories && links.singleOrNull() == link && (analyzing || preview != null)) return
        if (refresh) recent.clear()
        dismissPreview()
        batch = null
        allStories = false
        if (links.size == 1) {
            link = links.single()
            analyze()
        } else batch = links.joinToString("\n")
    }

    fun updateLink(text: String) {
        dismissPreview()
        allStories = false
        val pasted = text.length - link.length > 5
        link = text.take(8193)
        if (pasted && text.isNotBlank()) {
            val links = Links.shared(text)
            if (links.size > 1) {
                link = ""
                batch = links.joinToString("\n")
            } else if (links.size == 1) {
                link = links.first()
                analyze(300)
            }
        }
    }

    fun dismissPreview() {
        analysis?.cancel()
        youTubeVerification = null
        preview = null
        analyzing = false
        nextPage = 1
        analysisError = ""
    }

    fun analyze(debounce: Long = 0, more: Boolean = false) {
        if (analyzing) return
        val url = if (allStories) Links.storyCollection(link) else Links.normalize(link)
        if (url == null) {
            analysisError = "Utilise une adresse HTTP ou HTTPS valide."
            return
        }
        analysis?.cancel()
        analysisError = ""
        youTubeVerification = null
        val previous = preview.takeIf { more }
        val start = if (more) nextPage else 1
        analyzing = true
        analysis =
            viewModelScope.launch {
                try {
                    if (debounce > 0) delay(debounce)
                    val reused = if (!more) recent.find(url) else null
                    val result = reused ?: app.engine.analyze(url, start)
                    if (reused == null && !more && Links.youTubeId(url) != null) {
                        recent.store(url, result)
                        forgetPreview?.cancel()
                        forgetPreview =
                            viewModelScope.launch {
                                delay(RecentYouTube.LIFETIME)
                                recent.clear()
                            }
                    }
                    preview =
                        if (previous == null) result
                        else
                            previous.copy(
                                items = (previous.items + result.items).distinctBy { it.index },
                                hasMore = result.hasMore,
                                skipped = previous.skipped + result.skipped,
                            )
                    nextPage = start + PAGE
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    if (e is KavaError && e.verificationRequired && !more) {
                        youTubeVerification = Links.youTubeId(url)
                    }
                    analysisError = e.userMessage()
                } finally {
                    if (analysis == coroutineContext[Job]) analyzing = false
                }
            }
    }

    fun confirmBatch(input: String) {
        val lines = input.lineSequence().map(String::trim).filter(String::isNotEmpty).toList()
        val valid = lines.mapNotNull(Links::normalize).distinctBy(Links::key)
        require(valid.size in 1..Links.MAX_BATCH)
        batch = null
        allStories = false
        if (valid.size == 1) {
            shared(valid.single())
            return
        }
        val items =
            valid.mapIndexed { i, url ->
                Candidate(
                    url,
                    url.toUri().lastPathSegment?.takeIf { it.length > 3 } ?: Links.source(url),
                    index = i + 1,
                )
            }
        preview = Preview("Lot de ${items.size} liens", items, skipped = lines.size - valid.size)
    }

    fun enqueue(
        items: List<Candidate>,
        choice: DownloadChoice,
        folder: String,
        playlist: Playlist?,
        create: Boolean,
        stream: StreamPlan? = null,
        keep: Boolean = true,
        automatic: Boolean = false,
    ) {
        if (saving || items.isEmpty()) return
        saving = true
        analysisError = ""
        viewModelScope.launch {
            try {
                if (stream != null) {
                    val controller =
                        player ?: throw KavaError("Le lecteur démarre. Réessaie dans un instant.")
                    if (!transfers.permittedNetwork()) throw KavaError(Transfers.NETWORK_PAUSE)
                    val pending =
                        Media.queued(
                                items.single(),
                                stream.exact(choice),
                                safeName(folder, 80),
                                System.currentTimeMillis(),
                            )
                            .copy(progressive = true)
                    val session = app.streams.prepare(pending, stream, playlist, create)
                    try {
                        if (keep) keepStream(session)
                        playStream(controller, session)
                    } finally {
                        if (!session.attached) app.streams.detached(pending.id)
                    }
                    link = ""
                    allStories = false
                    dismissPreview()
                    return@launch
                }
                val count =
                    transfers.enqueue(
                        items,
                        choice,
                        folder,
                        playlist,
                        create,
                        automatic = automatic,
                    )
                link = ""
                allStories = false
                dismissPreview()
                message(
                    if (automatic && playlist != null) {
                        val detail =
                            when (count) {
                                0 -> "Titres déjà ajoutés"
                                1 -> "Un titre en file"
                                else -> "$count titres en file"
                            }
                        "$detail · ${playlist.name}"
                    } else if (count == 1) "Un titre ajouté à la file."
                    else "$count titres ajoutés à la file."
                )
            } catch (e: CancellationException) {
                throw e
            } catch (_: SQLiteConstraintException) {
                analysisError = "Une playlist porte déjà ce nom."
            } catch (e: Exception) {
                if (stream != null) recent.clear()
                analysisError = e.userMessage()
            } finally {
                saving = false
            }
        }
    }

    private suspend fun keepStream(session: StreamSession) {
        if (session.retained) return
        val item = session.media
        transfers.enqueue(
            listOf(item.candidate()),
            item.choice(),
            item.folder,
            session.playlist,
            session.create,
            item,
        )
    }

    fun keepOffline(id: String) {
        val session = app.streams.sessions[id] ?: return
        if (saving || session.retained) return
        saving = true
        action {
            try {
                keepStream(session)
                message("Téléchargement ajouté à la file.")
            } finally {
                saving = false
            }
        }
    }

    private fun playStream(
        controller: MediaController,
        session: StreamSession,
        position: Long = session.media.position,
    ) {
        val item = session.media
        playbackError = ""
        queueEdited = false
        session.attached = true
        controller.setMediaItem(item.asPlayerItem("$STREAM_SCHEME://media/${item.id}"), position)
        controller.prepare()
        controller.play()
        expanded = true
    }

    fun watchTransfer(item: Media) = action {
        val controller = player ?: return@action
        if (controller.currentMediaItem?.mediaId == item.id) {
            expanded = true
            return@action
        }
        val current = catalog.get(item.id) ?: return@action
        if (current.ready) playFromLibrary(current)
        else if (current.progressive)
            playStream(controller, app.streams.restore(current), current.position)
    }

    fun cancelTransfer(item: Media) = action {
        transfers.cancel(item.id)
        if (item.progressive && catalog.get(item.id) == null) removeFromPlayer(setOf(item.id))
    }

    fun import(
        uris: List<Uri>,
        tree: Boolean = false,
        automatic: Boolean = false,
        result: ((String) -> Unit)? = null,
    ) {
        if (importing || uris.isEmpty()) return
        importing = true
        action {
            try {
                val (added, failed) = app.files.importDocuments(uris, tree)
                val count =
                    when (added) {
                        0 -> "Aucun nouveau média"
                        1 -> "Un média ajouté"
                        else -> "$added médias ajoutés"
                    }
                val summary =
                    when {
                        failed == 0 -> count
                        added == 0 -> "Accès incomplet. Vérifie l’autorisation du dossier."
                        else -> "$count · $failed non accessibles"
                    }
                when {
                    result != null -> result(summary)
                    !automatic || failed > 0 -> message(summary)
                }
            } finally {
                importing = false
            }
        }
    }

    fun favorite(item: Media) = action { catalog.toggleFavorite(item.id) }

    fun remove(item: Media, selected: Uri?) = action {
        removeFromPlayer(app.files.remove(item, selected))
        message("Fichier supprimé.")
    }

    fun detach(folder: LinkedFolder) = action {
        if (importing) return@action
        importing = true
        try {
            removeFromPlayer(app.files.detach(folder))
            message("Dossier dissocié. Tes fichiers restent sur le téléphone.")
        } finally {
            importing = false
        }
    }

    private fun removeFromPlayer(ids: Set<String>) {
        player?.let { p ->
            for (i in p.mediaItemCount - 1 downTo 0) {
                if (p.getMediaItemAt(i).mediaId in ids) p.removeMediaItem(i)
            }
        }
    }

    internal fun moveSelection(items: List<Media>, folder: String, finish: (FolderResult) -> Unit) {
        if (moving || importing) return
        moving = true
        action {
            try {
                val result = app.files.moveSelection(items, folder)
                // MediaStore URIs stay stable. A tree move changes the document URI even
                // though the database ID, playlist memberships and local cover stay valid.
                val relocated = result.done.filter { it.imported }.associateBy { it.id }
                player?.let { p ->
                    for (i in 0 until p.mediaItemCount) {
                        val current = p.getMediaItemAt(i)
                        val item = relocated[current.mediaId] ?: continue
                        if (current.localConfiguration?.uri?.toString() == item.uri) continue
                        val position = p.currentPosition.takeIf { p.currentMediaItemIndex == i }
                        p.replaceMediaItem(i, item.asPlayerItem(playlistId = current.playlistId))
                        position?.let { p.seekTo(i, it) }
                    }
                }
                finish(result)
                val count = result.done.size
                if (count > 0)
                    message(
                        if (count == 1) "Un titre classé dans « $folder »."
                        else "$count titres classés dans « $folder »."
                    )
            } finally {
                moving = false
            }
        }
    }

    fun playlist(
        name: String,
        existing: Playlist? = null,
        items: List<Media> = emptyList(),
        saved: () -> Unit = {},
    ) = action {
        val value = name.playlistName()
        if (value.isEmpty()) return@action
        val list = existing?.copy(name = value) ?: Playlist(name = value)
        app.database.withTransaction {
            if (existing == null) catalog.create(list) else catalog.rename(list.id, value)
            if (items.isNotEmpty()) addItems(list, items)
        }
        message("« $value » enregistrée.")
        saved()
    }

    suspend fun addItems(playlist: Playlist, items: List<Media>) =
        app.database.withTransaction {
            val first = maxOf(System.currentTimeMillis(), catalog.nextRank(playlist.id))
            catalog.addMembers(
                items.mapIndexed { index, m -> Member(playlist.id, m.id, first + index) }
            )
        }

    fun togglePin(list: Playlist) = action { catalog.pin(list.id, !list.pinned) }

    fun toggleMember(list: Playlist, item: Media, present: Boolean) = action {
        if (present) catalog.removeMember(list.id, item.id) else addItems(list, listOf(item))
    }

    fun reorder(playlist: Playlist, items: List<Media>) = action {
        app.database.setPlaylistOrder(playlist.id, items.map { it.id })
    }

    fun byTrackNumber(playlist: Playlist) = action { catalog.setManualOrder(playlist.id, false) }

    override fun onEvents(player: Player, events: Player.Events) {
        playerVersion++
        if (player.mediaItemCount == 0) expanded = false
        if (player.playbackState == Player.STATE_READY) playbackError = ""
    }

    override fun onPlayerError(error: PlaybackException) {
        playbackError =
            if (player?.currentMediaItem?.mediaId in app.streams.sessions.keys) {
                if (!transfers.permittedNetwork()) Transfers.NETWORK_PAUSE
                else "Lecture interrompue. Vérifie ta connexion ou choisis un autre format."
            } else
                when (error.errorCode) {
                    PlaybackException.ERROR_CODE_IO_FILE_NOT_FOUND,
                    PlaybackException.ERROR_CODE_IO_NO_PERMISSION ->
                        "Le fichier a été déplacé ou son accès a été retiré."
                    else -> "Le téléphone ne peut pas lire ce fichier. Essaie un autre lecteur."
                }
        if (!expanded) message(playbackError)
    }

    private fun Media.asPlayerItem(
        location: String = requireNotNull(uri),
        playlistId: String? = null,
    ) =
        MediaItem.Builder()
            .setMediaId(id)
            .setUri(location)
            .setMediaMetadata(
                MediaMetadata.Builder()
                    .setTitle(title)
                    .setExtras(playlistId?.let { Bundle().apply { putString(PLAYLIST_ID, it) } })
                    .setArtist(creator.ifBlank { source })
                    .setMediaType(
                        if (kind == Kind.VIDEO) MediaMetadata.MEDIA_TYPE_VIDEO
                        else MediaMetadata.MEDIA_TYPE_MUSIC
                    )
                    .build()
            )
            .build()

    fun play(
        item: Media,
        from: List<Media> = listOf(item),
        show: Boolean = true,
        playlistId: String? = null,
    ) {
        val p = player ?: return message("Le lecteur démarre. Réessaie dans un instant.")
        val queue = from.filter { it.ready && it.uri != null }.ifEmpty { listOf(item) }
        val index = queue.indexOfFirst { it.id == item.id }
        if (index == -1) return
        playbackError = ""
        val position =
            if (p.currentMediaItem?.mediaId == item.id && p.playbackState != Player.STATE_ENDED)
                p.currentPosition.coerceAtLeast(0)
            else item.position
        queueEdited = false
        p.setMediaItems(queue.map { it.asPlayerItem(playlistId = playlistId) }, index, position)
        p.prepare()
        p.play()
        expanded = show
    }

    internal fun playFromPlaylist(item: Media, tracks: List<Media>, playlistId: String) {
        val p = player ?: return message("Le lecteur démarre. Réessaie dans un instant.")
        if (
            p.currentMediaItem?.mediaId == item.id &&
                p.currentMediaItem?.playlistId == playlistId &&
                tracks.size == p.mediaItemCount &&
                tracks.indices.all { p.getMediaItemAt(it).mediaId == tracks[it].id }
        ) {
            playFromLibrary(item)
        } else play(item, tracks, playlistId = playlistId)
    }

    // Reopening the current item must not reset its position, even while a stream is saved.
    // A deliberately mixed queue takes precedence over a freshly filtered library.
    fun playFromLibrary(item: Media, results: List<Media> = listOf(item)) {
        val p = player ?: return message("Le lecteur démarre. Réessaie dans un instant.")
        if (p.currentMediaItem?.mediaId == item.id) {
            expanded = true
            if (p.playbackState == Player.STATE_ENDED) {
                p.seekToDefaultPosition()
                p.play()
            }
            return
        }
        val type =
            if (item.kind == Kind.VIDEO) MediaMetadata.MEDIA_TYPE_VIDEO
            else MediaMetadata.MEDIA_TYPE_MUSIC
        val indices = 0 until p.mediaItemCount
        val target = indices.firstOrNull { p.getMediaItemAt(it).mediaId == item.id }
        if (
            target != null &&
                (queueEdited || indices.any { p.getMediaItemAt(it).mediaMetadata.mediaType != type })
        ) {
            p.seekTo(target, item.position)
            if (p.playbackState == Player.STATE_IDLE) p.prepare()
            p.play()
            expanded = true
            return
        }
        play(item, results.filter { it.kind == item.kind })
    }

    private var queueEdited = false

    private fun Player.matchesQueue(ids: List<String>) =
        mediaItemCount == ids.size && ids.indices.all { getMediaItemAt(it).mediaId == ids[it] }

    fun moveInQueue(ids: List<String>, from: Int, to: Int) {
        val p = player ?: return
        if (from == to || from !in ids.indices || to !in ids.indices || !p.matchesQueue(ids)) return
        queueEdited = true
        if (p.shuffleModeEnabled) p.shuffleModeEnabled = false
        p.moveMediaItem(from, to)
    }

    fun removeFromQueue(ids: List<String>, index: Int) {
        val p = player ?: return
        if (index !in ids.indices || !p.matchesQueue(ids)) return
        queueEdited = true
        p.removeMediaItem(index)
    }

    fun enqueuePlayback(item: Media, next: Boolean) {
        val p = player ?: return
        if (!item.ready || item.uri == null || p.currentMediaItem?.mediaId == item.id) return
        if (p.mediaItemCount == 0) return play(item, show = false)
        val existing =
            (0 until p.mediaItemCount).firstOrNull { p.getMediaItemAt(it).mediaId == item.id }
        queueEdited = true
        if (p.shuffleModeEnabled) {
            p.shuffleModeEnabled = false
            message("Lecture aléatoire désactivée pour respecter la file.")
        }
        val at = if (next) p.currentMediaItemIndex + 1 else p.mediaItemCount
        if (existing == null) p.addMediaItem(at, item.asPlayerItem())
        else {
            val destination = if (existing < at) at - 1 else at
            if (destination != existing) p.moveMediaItem(existing, destination)
        }
        message(
            if (next) "Ajouté juste après le titre en cours." else "Ajouté à la fin de la file."
        )
    }
}

// Keep the origin on each queue entry, even if Android reconnects to the media session.
private const val PLAYLIST_ID = "com.kava.mobile.playlistId"
internal val MediaItem.playlistId: String?
    get() = mediaMetadata.extras?.getString(PLAYLIST_ID)
