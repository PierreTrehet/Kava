package com.kava.mobile

/** A PC row lives only in the browser or Media3 queue, never in the Room shelf. */
internal val Media.fromPc: Boolean get() = uri?.startsWith("$NEARBY_SCHEME:") == true ||
    savedLink && uri == null && id.startsWith("pc-")

internal enum class LibraryDeviceFilter(val label: String) {
    ALL("Tout"), PHONE("Sur ce téléphone"), PC("PC uniquement"),
}

// The paired device can have a cached catalogue while offline or still be exchanging hello.
internal val NearbyUi.hasLiveCatalog: Boolean get() = connected && checkedAt > 0

private fun NearbyUi.pcCard(playbackId: String): NearbyItem? {
    if (!hasLiveCatalog) return null
    return catalog.items[playbackId.removePrefix("pc-").substringBefore('-')]
        ?.takeIf { it.playbackId == playbackId }
}

internal fun NearbyUi.canPlayPc(playbackId: String): Boolean =
    pcCard(playbackId)?.playableFromPc == true

internal fun NearbyUi.webMedia(playbackId: String): Media? =
    pcCard(playbackId)?.takeIf { it.webCandidate != null }?.asMedia(0L)

internal inline fun NearbyItem.canShowPoster(forPlayback: Boolean, offered: () -> Boolean) =
    artwork && (playableFromPc || !forPlayback && (shared || offered()))

internal fun NearbyUi.posterCard(playbackId: String, forPlayback: Boolean = true): NearbyItem? =
    pcCard(playbackId)?.takeIf { item ->
        item.canShowPoster(forPlayback) { catalog.batches.any { item.id in it.ids } }
    }

internal fun NearbyUi.currentPoster(item: NearbyItem, forPlayback: Boolean): Boolean =
    item.artwork && posterCard(item.playbackId, forPlayback)?.let { it.artworkKey == item.artworkKey } == true

internal fun NearbyUi.streamMedia(card: NearbyItem, resume: NearbyBookmark? = remoteBookmark(card)): Media {
    val bookmark = resume?.takeIf { it.updatedAt > 0 || it.millis > 0 }
    val includePosition = card.shared && catalog.policy.positions && local.prefs.positions
    val position = bookmark?.millis ?: if (includePosition) card.position else 0L
    return card.asMedia(position, bookmark?.updatedAt ?: 0L)
}

internal fun NearbyUi.libraryRows(shelf: MediaShelf, location: LibraryDeviceFilter): List<Media> {
    if (!hasLiveCatalog) return shelf.library
    if (location == LibraryDeviceFilter.PHONE) return shelf.library.filter { it.availableLocally }
    // Recheck the current Room snapshot. A previously matched copy may have been removed,
    // relinked or replaced between two PC updates.
    // Only web cards may be matched by their public player identity. Files
    // still need an independently verified copy. Build the index at most once.
    val bookmarks by lazy(LazyThreadSafetyMode.NONE) { reusableCopies(shelf.library.filter { it.playable && !it.fromPc }) }
    val remote = catalog.browsable.mapNotNull { card ->
        if (!card.playableFromPc) return@mapNotNull null
        val identity = card.webCandidate?.identity(card.kind)
        if (identity != null && bookmarks[identity]?.let(card::matchesDuration) == true) return@mapNotNull null
        val ref = local.refs[card.id]
        if (ref != null && shelf.byId[ref.local]?.let { card.verifiedCopy(ref, it) } == true)
            return@mapNotNull null
        streamMedia(card, card.phoneBookmark(local, null))
    }
    return when {
        location == LibraryDeviceFilter.PC -> remote
        remote.isEmpty() -> shelf.library
        else -> shelf.library + remote
    }
}

internal fun List<Media>.playableQueue(screen: NearbyUi): List<Media> =
    filter { it.playable && (!it.fromPc || screen.canPlayPc(it.id)) }.distinctBy { it.id }

/** Preserve the usual same-kind queue when browsing the standalone phone library. */
internal fun List<Media>.libraryQueueFor(target: Media, screen: NearbyUi): List<Media> {
    val available = playableQueue(screen)
    return if (available.any { it.fromPc }) available else available.filter { it.kind == target.kind }
}

internal enum class QueueOrigin {
    OTHER, PC_LIBRARY, EDITED;

    inline fun reuse(
        visible: List<Media>, count: Int, idAt: (Int) -> String, mixed: () -> Boolean,
    ): Boolean = when (this) {
        EDITED -> true
        OTHER -> mixed()
        PC_LIBRARY -> count == visible.size && visible.indices.all { idAt(it) == visible[it].id }
    }
}
