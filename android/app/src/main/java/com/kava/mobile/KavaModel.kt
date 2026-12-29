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
import kotlinx.coroutines.flow.runningFold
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
    internal val shelf = catalog.observeMedia()
        .runningFold(MediaShelf()) { previous, rows -> MediaShelf.from(rows, previous) }
        .flowOn(Dispatchers.Default)
        .stateIn(viewModelScope, SharingStarted.Eagerly, MediaShelf())
    val media = shelf.map { it.all }.flowOn(Dispatchers.Default)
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
                    val entries = if (list.rule.isBlank()) playlistEntries(list, group, tracks)
                        else viewTracks(list.rule, library, rows)
                    PlaylistSummary(
                        list,
                        entries,
                        (missing[list.id] ?: 0) + (group.size - entries.size).coerceAtLeast(0),
                    )
                }
            }
            .flowOn(Dispatchers.Default)
            .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), null)
    val foldersToLink =
        catalog.observeFoldersToLink().stateIn(viewModelScope, SharingStarted.Eagerly, emptyList())
    val transfers = app.transfers

    var page by mutableStateOf(if (app.options.value.landing == Landing.TRANSFERS) Page.DOWNLOADS else Page.LIBRARY)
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
    var retryItem by mutableStateOf<Media?>(null)
        private set
    var batchRemainder by mutableStateOf<String?>(null)
        private set
    var saving by mutableStateOf(false)
        private set

    var importing by mutableStateOf(false)
        private set

    var moving by mutableStateOf(false)
        private set

    var selectedPlaylist by mutableStateOf<String?>(null)
    var playlistMatch by mutableStateOf<String?>(null)
    var globalSearch by mutableStateOf(false)
    var searchEverywhere by mutableStateOf("")
    var libraryFolder by mutableStateOf<String?>(null)
    var browsing by mutableStateOf(false)
    internal var undoEdits by mutableStateOf<Map<String, Overrides>>(emptyMap())
    var resumeHome by mutableStateOf(app.options.value.landing == Landing.RESUME)
    var showPlaylistChoices by mutableStateOf(false)
    internal var selecting by mutableStateOf(false)
    var expanded by mutableStateOf(false)
    var inPicture by mutableStateOf(false)
    var widgetSettings by mutableStateOf(false)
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

    internal fun resumeFromWidget() {
        future.addListener({
            action {
                val live = player ?: return@action message("Lecteur indisponible. Rouvre Kava.")
                if (live.mediaItemCount > 0) {
                    expanded = true
                    if (!live.isPlaying && !live.playWhenReady) live.togglePlayback()
                    return@action
                }
                val session = app.memory.last.value
                val available = session.restore(catalog.allMedia().map { it.withReadableTags() })
                if (available.items.isEmpty()) {
                    expanded = false
                    page = Page.LIBRARY
                    resumeHome = true
                } else {
                    restoreSession(session, available)
                    if (live.playbackState == Player.STATE_IDLE) live.prepare()
                    live.play()
                    if (available.unavailable > 0) message("Certains titres de la session sont indisponibles.")
                }
            }
        }, ContextCompat.getMainExecutor(app))
    }

    internal fun openPinnedList() = action {
        expanded = false
        val selected = app.home.selected.value
        val target = catalog.allPlaylists().firstOrNull { it.pinned && it.id == selected }
        if (target == null) {
            page = Page.SETTINGS
            widgetSettings = true
        } else {
            page = Page.PLAYLISTS
            playlistMatch = null
            selectedPlaylist = target.id
        }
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
        resumeHome = false
        menu = null
        val review = Links.batchText(text)
        if (review == null && !refresh && !allStories && links.singleOrNull() == link && (analyzing || preview != null)) return
        if (refresh) recent.clear()
        dismissPreview()
        batch = null
        allStories = false
        if (review == null && links.size == 1) {
            link = links.single()
            analyze()
        } else batch = review ?: links.joinToString("\n")
    }

    fun updateLink(text: String) {
        dismissPreview()
        allStories = false
        val pasted = text.length - link.length > 5
        link = text.take(8193)
        if (pasted && text.isNotBlank()) {
            val links = Links.shared(text)
            val review = Links.batchText(text)
            if (review != null || links.size > 1 || text.lines().count { it.isNotBlank() } > 1 && links.isNotEmpty()) {
                link = ""
                batch = review ?: text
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
        retryItem = null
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

    fun retryWithQuality(item: Media) {
        if (item.phase !in setOf(Phase.ERROR, Phase.PAUSED)) return
        dismissPreview()
        menu = null
        expanded = false
        page = Page.DOWNLOADS
        retryItem = item
        link = item.url
        allStories = false
        recent.clear()
        analyzing = true
        analysis = viewModelScope.launch {
            try {
                val result = app.engine.analyzeItem(item.candidate())
                if (result.playlist || result.items.size != 1) throw KavaError("Le titre n’est plus disponible à cette adresse.")
                preview = result
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                analysisError = e.userMessage()
            } finally {
                if (analysis == coroutineContext[Job]) analyzing = false
            }
        }
    }

    fun saveOnline(items: List<Candidate>, choice: DownloadChoice, folder: String, playlist: Playlist?,
        create: Boolean, automatic: Boolean) {
        if (saving || items.isEmpty()) return
        saving = true
        analysisError = ""
        action {
            try {
                val rows = app.database.saveOnline(items, choice, folder, playlist, create, automatic)
                link = ""
                allStories = false
                dismissPreview()
                app.backups.changed()
                message(countLabel(rows.size, "titre") + " dans la bibliothèque · Aucun fichier téléchargé.")
                showFollowingBatch()
            } catch (e: SQLiteConstraintException) {
                analysisError = "Ce nom de playlist est déjà utilisé."
            } catch (e: Exception) {
                if (e is CancellationException) throw e
                analysisError = e.userMessage()
            } finally {
                saving = false
            }
        }
    }

    fun forgetCard(item: Media) = action {
        app.database.withTransaction {
            val latest = catalog.get(item.id) ?: return@withTransaction
            if (!latest.ready || latest.uri != item.uri) throw KavaError("Le média a changé.")
            catalog.forget(item.id)
        }
        removeFromPlayer(setOf(item.id))
        app.backups.changed()
        message("Fiche retirée de Kava.")
    }

    fun removeOfflineCopy(item: Media) = action {
        removeFromPlayer(app.files.remove(item, keepLink = true), fromLibrary = false)
        app.backups.changed()
        message("La fiche et le lien sont conservés.")
    }

    fun replaceLink(item: Media, source: Candidate?) = action {
        if (item.savedLink && item.phase == Phase.ERROR && source != null) transfers.cancel(item.id, item)
        val updated = app.database.updateLink(item.id, source, expected = item)
        val wasAttached = app.streams.sessions[item.id]?.attached == true
        app.streams.discard(item.id)
        refreshLocations(listOf(updated), sourceChanged = true, attached = wasAttached)
        app.backups.changed()
        message(if (source == null) "Lien oublié." else "Lien mis à jour.")
    }

    fun showFollowingBatch() {
        val remainder = batchRemainder ?: return
        batchRemainder = null
        batch = remainder
    }

    fun confirmBatch(input: String, remainder: String? = null, analyzed: Map<String, Candidate> = emptyMap()) {
        batchRemainder = remainder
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
                analyzed[url]?.copy(index = i + 1) ?: Candidate(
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
        newEdition: Boolean = false,
    ) {
        if (saving || items.isEmpty()) return
        saving = true
        analysisError = ""
        viewModelScope.launch {
            try {
                val retry = retryItem
                if (retry != null && keep) {
                    transfers.retry(retry, items.single(), choice, folder, playlist, create)
                    link = ""
                    dismissPreview()
                    message("Reprise avec la nouvelle qualité.")
                    return@launch
                }
                if (stream != null) {
                    val controller =
                        player ?: throw KavaError("Le lecteur démarre. Réessaie dans un instant.")
                    if (!transfers.permittedNetwork()) throw KavaError(Transfers.NETWORK_PAUSE)
                    val previous = items.single().identity(choice.kind)?.let { identity ->
                        media.value.firstOrNull { !newEdition && it.savedLink && it.onlineOnly && it.identity == identity }
                    }
                    if (previous != null && (!previous.ready || previous.id in app.streams.sessions.keys)) {
                        if (keep && previous.ready) keepStream(requireNotNull(app.streams.sessions[previous.id]))
                        playFromLibrary(previous)
                        dismissPreview()
                        return@launch
                    }
                    val request =
                        Media.queued(
                                items.single(),
                                stream.exact(choice),
                                safeName(folder, 80),
                                System.currentTimeMillis(),
                            )
                            .copy(progressive = !stream.adaptive)
                    val pending = previous?.forDownload(request) ?: request
                    val session = app.streams.prepare(pending, stream, playlist, create)
                    session.newEdition = newEdition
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
                        newEdition = newEdition,
                    )
                link = ""
                allStories = false
                dismissPreview()
                showFollowingBatch()
                message(
                    if (automatic && playlist != null) {
                        val detail =
                            when (count) {
                                0 -> "Titres déjà ajoutés"
                                1 -> "Un titre en file"
                                else -> "$count titres en file"
                            }
                        "$detail · ${playlist.name}"
                    } else if (count == 0) "Les copies présentes ont été classées."
                    else if (count == 1) "Un titre ajouté à la file."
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
        val exact = session.plan.exact(item.choice())
        val candidate = item.candidate().withPlan(session.plan, exact)
        val request = Media.queued(candidate, exact, item.folder, System.currentTimeMillis())
            .copy(id = item.id, progressive = !session.plan.adaptive)
        transfers.enqueue(
            listOf(candidate), exact, item.folder, session.playlist, session.create,
            request, newEdition = session.newEdition,
        )
    }

    internal fun keepSelection(rows: List<Media>) {
        if (saving) return
        saving = true
        action {
            try {
                val estimated = estimateTransfer(rows.map { it.candidate() })
                if (estimated.insufficient(app.filesDir.freeForWork))
                    throw KavaError("Espace insuffisant. Réduis la sélection.")
                val fresh = rows.mapNotNull { catalog.get(it.id) }.filter { it.onlineOnly && it.ready }
                val (playing, other) = fresh.partition { app.streams.sessions[it.id] != null }
                var count = 0
                for (row in playing) {
                    val session = app.streams.sessions[row.id] ?: continue
                    if (!session.retained) {
                        keepStream(session)
                        count++
                    }
                }
                for ((settings, items) in other.groupBy { it.folder to it.choice() }) {
                    count += transfers.enqueue(items.map { it.candidate() }, settings.second,
                        settings.first, null, false)
                }
                message(countLabel(count, "titre ajouté", "titres ajoutés") + " à la file.")
            } finally { saving = false }
        }
    }

    fun keepOffline(id: String) {
        if (id.startsWith("pc-")) return
        val session = app.streams.sessions[id]
        if (saving || session?.retained == true) return
        saving = true
        action {
            try {
                if (session != null) keepStream(session)
                else {
                    val row = catalog.get(id) ?: return@action
                    if (!row.ready || !row.onlineOnly) return@action
                    transfers.enqueue(listOf(row.candidate()), row.choice(), row.folder, null, false)
                }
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
        app.memory.queueOrigin = QueueOrigin.OTHER
        app.nearby.replacePlayback(controller, emptyList())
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
                var restored = 0
                var conflicts = 0
                val (added, failed) = app.files.importDocuments(uris, tree, verifyKnown = !automatic) { recovered, ambiguous ->
                    restored = recovered
                    conflicts = ambiguous
                }
                val count =
                    when (added) {
                        0 -> "Aucun nouveau média"
                        1 -> "Un média ajouté"
                        else -> "$added médias ajoutés"
                    }
                val summary = buildList {
                    if (added > 0 || restored + conflicts == 0 || failed > 0) add(when {
                        failed == 0 -> count
                        added == 0 -> "Accès incomplet. Vérifie l’autorisation du dossier."
                        else -> "$count · $failed non accessibles"
                    })
                    if (restored > 0) add(countLabel(restored, "fichier retrouvé", "fichiers retrouvés"))
                    if (conflicts > 0) add(countLabel(conflicts, "fichier à comparer", "fichiers à comparer") + " dans l’état de l’index")
                }.joinToString(" · ")
                when {
                    result != null -> result(summary)
                    !automatic || failed + conflicts > 0 -> message(summary)
                }
            } finally {
                importing = false
            }
        }
    }

    fun favorite(item: Media) = action { catalog.toggleFavorite(item.id); app.backups.changed() }

    fun finish(item: Media, done: Boolean) = action {
        val controller = player
        if (controller?.currentMediaItem?.mediaId == item.id) {
            if (done) controller.pause()
            controller.seekTo(0)
        }
        catalog.finished(item.id, done)
        app.memory.resetPosition(item.id)
        app.backups.changed()
        if (!done) message("La prochaine lecture commencera au début.")
    }

    fun hideResume(item: Media) = action {
        catalog.hideResume(item.id, !item.resumeHidden)
        app.backups.changed()
    }

    internal fun restoreSession(snapshot: ListeningSession, queue: RestoredQueue) {
        val controller = player ?: return message("Le lecteur démarre.")
        if (queue.items.isEmpty()) return message("Aucun titre de cette session n’est disponible.")
        controller.pause()
        app.memory.queueOrigin = QueueOrigin.EDITED
        app.nearby.replacePlayback(controller, emptyList())
        controller.setMediaItems(queue.items.map { it.asPlayerItem() }, queue.current, queue.position)
        controller.repeatMode = snapshot.repeat
        controller.shuffleModeEnabled = snapshot.shuffle
        if (queue.items[queue.current].availableLocally) controller.prepare()
        expanded = true
    }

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

    private fun removeFromPlayer(ids: Set<String>, fromLibrary: Boolean = true) {
        app.memory.removed(ids, fromLibrary)
        player?.let { p ->
            for (i in p.mediaItemCount - 1 downTo 0) {
                if (p.getMediaItemAt(i).mediaId in ids) p.removeMediaItem(i)
            }
        }
    }

    internal fun refreshLocations(
        rows: List<Media>, sourceChanged: Boolean = false, attached: Boolean = false,
    ) {
        if (rows.isEmpty()) return
        val p = player ?: return
        val relocated = rows.associateBy { it.id }
        for (i in 0 until p.mediaItemCount) {
            val current = p.getMediaItemAt(i)
            val row = relocated[current.mediaId] ?: continue
            val location = row.replacementUri(current.localConfiguration?.uri?.toString(), sourceChanged, attached)
                ?: continue
            val position = p.currentPosition.coerceAtLeast(0L).takeIf { p.currentMediaItemIndex == i }
            p.replaceMediaItem(i, row.withReadableTags().asPlayerItem(location, current.playlistId))
            if (position != null) {
                playbackError = ""
                p.seekTo(i, position)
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
                refreshLocations(result.done.filter { it.imported })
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
        if (events.size() == 1 && events.contains(Player.EVENT_VOLUME_CHANGED)) return
        playerVersion++
        if (player.mediaItemCount == 0) expanded = false
        if (player.playbackState == Player.STATE_READY) playbackError = ""
    }

    override fun onPlayerError(error: PlaybackException) {
        val id = player?.currentMediaItem?.mediaId
        playbackError =
            if (id != null && app.nearby.ui.value.webMedia(id) != null)
                if (!transfers.permittedNetwork()) Transfers.NETWORK_PAUSE
                else "Lecture en ligne impossible. Vérifie ta connexion Internet ou l’accès à la page."
            else if (player?.currentMediaItem?.localConfiguration?.uri?.scheme == NEARBY_SCHEME ||
                app.nearby.media.value.any { it.id == player?.currentMediaItem?.mediaId })
                "Vérifie le partage sur ton PC, puis réessaie."
            else if (player?.currentMediaItem?.mediaId in app.streams.sessions.keys ||
                media.value.any { it.id == player?.currentMediaItem?.mediaId && it.onlineOnly }) {
                if (!transfers.permittedNetwork()) Transfers.NETWORK_PAUSE
                else "Lecture interrompue. Vérifie ta connexion ou choisis un autre format."
            } else
                when (error.errorCode) {
                    PlaybackException.ERROR_CODE_IO_FILE_NOT_FOUND,
                    PlaybackException.ERROR_CODE_IO_NO_PERMISSION ->
                        "Le fichier a été déplacé ou son accès a été retiré."
                    else -> "Le téléphone ne peut pas lire ce fichier. Essaie un autre lecteur."
                }
        if (error.errorCode == PlaybackException.ERROR_CODE_IO_FILE_NOT_FOUND ||
            error.errorCode == PlaybackException.ERROR_CODE_IO_NO_PERMISSION) {
            val row = media.value.firstOrNull { it.id == player?.currentMediaItem?.mediaId }
            if (row?.uri != null && row.availableLocally) action { catalog.markMissing(row.id, row.uri, true) }
        }
        if (!expanded) message(playbackError)
    }

    fun play(
        item: Media,
        from: List<Media> = listOf(item),
        show: Boolean = true,
        playlistId: String? = null,
    ) {
        val p = player ?: return message("Le lecteur démarre. Réessaie dans un instant.")
        if (!item.playable) return message("Ce média n’est pas disponible. Vérifie son accès.")
        val screen = app.nearby.ui.value
        if (item.fromPc && !screen.canPlayPc(item.id)) return message("Ce titre n’est plus disponible sur le PC.")
        val queue = from.playableQueue(screen).ifEmpty { listOf(item) }
        startQueue(p, item, queue, QueueOrigin.OTHER, show, playlistId)
    }

    private fun startQueue(
        p: Player, item: Media, queue: List<Media>, origin: QueueOrigin,
        show: Boolean = true, playlistId: String? = null,
    ) {
        val index = queue.indexOfFirst { it.id == item.id }
        if (index == -1) return
        playbackError = ""
        val position =
            if (p.currentMediaItem?.mediaId == item.id && p.playbackState != Player.STATE_ENDED)
                p.currentPosition.coerceAtLeast(0)
            else item.position
        app.memory.queueOrigin = origin
        app.nearby.replacePlayback(p, queue)
        p.setMediaItems(queue.map { it.asPlayerItem(playlistId = playlistId) }, index, position)
        p.prepare()
        p.play()
        expanded = show
    }

    internal fun playAt(item: Media, millis: Long) {
        val p = player ?: return message("Le lecteur démarre. Réessaie dans un instant.")
        if (item.fromPc && !app.nearby.ui.value.canPlayPc(item.id))
            return message("Ce titre n’est plus disponible sur le PC.")
        if (!item.playable) return message("Fichier indisponible. Relie son dossier avant de lire ce repère.")
        app.listening.loop.value = null
        app.listening.startPoint.value = null
        val target = millis.coerceAtLeast(0)
        if (p.currentMediaItem?.mediaId == item.id) {
            p.seekTo(target)
            if (p.playbackState == Player.STATE_IDLE) p.prepare()
            p.play()
            expanded = true
        } else play(item.copy(position = target))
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
        val screen = app.nearby.ui.value
        if (item.fromPc && !screen.canPlayPc(item.id))
            return message("Ce titre n’est plus disponible sur le PC.")
        if (p.currentMediaItem?.mediaId == item.id) {
            expanded = true
            if (p.playbackState == Player.STATE_ENDED) {
                p.seekToDefaultPosition()
                p.play()
            }
            return
        }
        val indices = 0 until p.mediaItemCount
        val target = indices.firstOrNull { p.getMediaItemAt(it).mediaId == item.id } ?: -1
        val visible = results.libraryQueueFor(item, screen)
        val reuse = target >= 0 && app.memory.queueOrigin.reuse(
            visible, p.mediaItemCount, { p.getMediaItemAt(it).mediaId },
        ) {
            val type = if (item.kind == Kind.VIDEO) MediaMetadata.MEDIA_TYPE_VIDEO else MediaMetadata.MEDIA_TYPE_MUSIC
            indices.any { p.getMediaItemAt(it).mediaMetadata.mediaType != type }
        }
        if (reuse) {
            p.seekTo(target, item.position)
            if (p.playbackState == Player.STATE_IDLE) p.prepare()
            p.play()
            expanded = true
            return
        }
        if (!item.playable) return message("Ce média n’est pas disponible. Vérifie son accès.")
        val origin = if (visible.any { it.fromPc }) QueueOrigin.PC_LIBRARY else QueueOrigin.OTHER
        startQueue(p, item, visible.ifEmpty { listOf(item) }, origin)
    }

    private fun Player.matchesQueue(ids: List<String>) =
        mediaItemCount == ids.size && ids.indices.all { getMediaItemAt(it).mediaId == ids[it] }

    fun moveInQueue(ids: List<String>, from: Int, to: Int) {
        val p = player ?: return
        if (from == to || from !in ids.indices || to !in ids.indices || !p.matchesQueue(ids)) return
        app.memory.queueOrigin = QueueOrigin.EDITED
        if (p.shuffleModeEnabled) p.shuffleModeEnabled = false
        p.moveMediaItem(from, to)
    }

    fun removeFromQueue(ids: List<String>, index: Int) {
        val p = player ?: return
        if (index !in ids.indices || !p.matchesQueue(ids)) return
        app.memory.queueOrigin = QueueOrigin.EDITED
        val nearby = app.nearby
        if (nearby.media.value.any { it.id == ids[index] })
            nearby.replacePlayback(p, nearby.media.value.filterNot { it.id == ids[index] })
        app.memory.removed(setOf(ids[index]), fromLibrary = false)
        p.removeMediaItem(index)
    }

    fun enqueuePlayback(item: Media, next: Boolean) {
        val p = player ?: return
        if (!item.playable || p.currentMediaItem?.mediaId == item.id) return
        if (item.fromPc && !app.nearby.ui.value.canPlayPc(item.id))
            return message("Ce titre n’est plus disponible sur le PC.")
        if (p.mediaItemCount == 0) return play(item, show = false)
        val existing =
            (0 until p.mediaItemCount).firstOrNull { p.getMediaItemAt(it).mediaId == item.id }
        app.memory.queueOrigin = QueueOrigin.EDITED
        if (p.shuffleModeEnabled) {
            p.shuffleModeEnabled = false
            message("Lecture aléatoire désactivée pour respecter la file.")
        }
        val at = if (next) p.currentMediaItemIndex + 1 else p.mediaItemCount
        if (existing == null) {
            if (item.fromPc) app.nearby.replacePlayback(p, app.nearby.media.value.filterNot { it.id == item.id } + item)
            p.addMediaItem(at, item.asPlayerItem())
        }
        else {
            val destination = if (existing < at) at - 1 else at
            if (destination != existing) p.moveMediaItem(existing, destination)
        }
        message(
            if (next) "Ajouté juste après le titre en cours." else "Ajouté à la fin de la file."
        )
    }
}

internal fun Media.asPlayerItem(
    location: String = when {
        uri?.startsWith("$NEARBY_SCHEME:") == true -> uri
        onlineOnly || savedLink && !availableLocally -> "$STREAM_SCHEME://media/$id"
        else -> requireNotNull(uri)
    },
    playlistId: String? = null,
) =
    MediaItem.Builder()
        .setMediaId(id)
        .setUri(location)
        .setMediaMetadata(
            MediaMetadata.Builder()
                .setTitle(title)
                .setExtras(Bundle().apply {
                    if (playlistId != null) putString(PLAYLIST_ID, playlistId)
                    putInt(CATEGORY_KEY, playbackCategory.ordinal)
                    putString(SERIES_KEY, series)
                })
                .setAlbumTitle(album.ifBlank { null })
                .setArtist(performer.ifBlank { source })
                .setMediaType(
                    if (kind == Kind.VIDEO) MediaMetadata.MEDIA_TYPE_VIDEO
                    else MediaMetadata.MEDIA_TYPE_MUSIC
                )
                .build()
        )
        .build()

// Keep the origin on each queue entry, even if Android reconnects to the media session.
private const val PLAYLIST_ID = "com.kava.mobile.playlistId"
internal val MediaItem.playlistId: String?
    get() = mediaMetadata.extras?.getString(PLAYLIST_ID)
