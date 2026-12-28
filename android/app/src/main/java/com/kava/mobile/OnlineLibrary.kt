package com.kava.mobile

import androidx.room.withTransaction

/** A collection URL is insufficient to identify one video in it. A title is never an identity. */
internal data class MediaIdentity(
    val page: String,
    val part: String,
    val kind: Kind,
    val position: Int = 0,
)

internal fun Candidate.identity(kind: Kind): MediaIdentity? {
    val page = Links.stable(url) ?: return null
    if (Links.instagramStory(page) || Links.highlightItem(page) != null)
        return MediaIdentity(Links.key(page), "", kind)
    // For an embedded player the content locator is the identity. Its DOM position is only a hint.
    if (sourcePart.isHtml5Key) return MediaIdentity(Links.collectionKey(page), sourcePart, kind)
    if (playlistIndex <= 0) return MediaIdentity(Links.key(page), sourcePart, kind)
    if (sourcePart.isEmpty()) return null
    return MediaIdentity(Links.collectionKey(page), sourcePart, kind, playlistIndex)
}

internal val Media.identity: MediaIdentity?
    get() = if (url.isNotEmpty()) candidate().identity(kind) else null

/**
 * A post can repeat the same extractor ID for several videos. Never infer a move from a single ID.
 * A complete permutation of distinct IDs over exactly the same positions is unambiguous.
 */
internal fun MutableMap<MediaIdentity, Media>.matchReorderedParts(
    entries: List<Candidate>,
    kind: Kind,
) {
    if (size < 2 || entries.size < 2) return
    val byPage =
        entries
            .asSequence()
            .filter { it.playlistIndex > 0 }
            .mapNotNull { it.identity(kind) }
            .filter { it.position > 0 }
            .distinct()
            .groupBy { it.page }
    if (byPage.isEmpty()) return
    val old =
        keys.filter { it.kind == kind && it.position > 0 && it.page in byPage }.groupBy { it.page }
    for ((page, incoming) in byPage) {
        val existing = old[page] ?: continue
        if (incoming.size < 2 || existing.size != incoming.size) continue
        val byId = existing.associateBy { it.part }
        if (byId.size != incoming.size || incoming.map { it.part }.toSet() != byId.keys) continue
        val positions = existing.map { it.position }.toSet()
        if (positions.size != incoming.size || incoming.map { it.position }.toSet() != positions)
            continue
        val changes = incoming.filter { it != byId[it.part] }
        val relocated = changes.associateWith { getValue(byId.getValue(it.part)) }
        changes.forEach { remove(byId.getValue(it.part)) }
        putAll(relocated)
    }
}

/**
 * Prefer an immediately playable local edition over a newer bookmark, including after hiding
 * history.
 */
internal fun reusableCopies(items: List<Media>): MutableMap<MediaIdentity, Media> {
    val result = mutableMapOf<MediaIdentity, Media>()
    val priority =
        compareBy<Media> { it.availableLocally }
            .thenBy { it.ready }
            .thenBy { it.completed }
            .thenBy { it.created }
            .thenBy { it.id }
    for (item in items) {
        if (!item.inLibrary || item.missing) continue
        val identity = item.identity ?: continue
        val old = result[identity]
        if (old == null || priority.compare(item, old) > 0) result[identity] = item
    }
    return result
}

/** A selection of one part can offer the same actions as an independent link. */
internal fun Map<Int, Media>.selectedCopy(selected: Set<Int>): Media? =
    selected.singleOrNull()?.let(::get)?.takeIf { it.availableLocally }

internal fun Media.withoutLocalCopy(): Media {
    require(!imported && savedLink && Links.stable(url) != null)
    return copy(
        uri = null,
        phase = Phase.READY,
        hidden = true,
        progressive = false,
        error = "",
        progress = -1,
        fileName = "",
        size = 0,
        queueRank = 0,
        scheduled = false,
        actualHeight = 0,
        actualBitrate = 0,
        actualSound = -1,
        fileDigest = "",
        missing = false,
    )
}

internal fun Media.forDownload(newItem: Media): Media {
    require(savedLink && onlineOnly && ready && identity != null && identity == newItem.identity)
    return copy(
        phase = Phase.QUEUED,
        hidden = false,
        error = "",
        progress = -1,
        quality = newItem.quality,
        audioExt = newItem.audioExt,
        audioTrack = newItem.audioTrack,
        videoTrack = newItem.videoTrack,
        playlistIndex = newItem.playlistIndex,
        sourcePart = newItem.sourcePart,
        folder = newItem.folder,
        progressive = newItem.progressive,
        sourceHeight = newItem.sourceHeight,
        sourceBitrate = newItem.sourceBitrate,
        sourceSound = newItem.sourceSound,
        estimatedBytes = newItem.estimatedBytes,
        queueRank = System.currentTimeMillis(),
    )
}

internal const val TEMPORARY_LINK =
    "Cette adresse est temporaire ou ne désigne pas un titre stable. Utilise la page publique du média."

/** No streams, network access, history entries or new files. Memberships share the same row. */
internal suspend fun KavaDatabase.saveOnline(
    items: List<Candidate>,
    choice: DownloadChoice,
    folder: String = "",
    playlist: Playlist? = null,
    create: Boolean = false,
    automatic: Boolean = false,
): List<Media> = withTransaction {
    val dao = catalog()
    val rows = dao.allMedia()
    val known = reusableCopies(rows).apply { matchReorderedParts(items, choice.kind) }
    val currentTransfers =
        rows
            .asSequence()
            .filterNot { it.ready }
            .mapNotNull { row -> row.identity?.let { it to row } }
            .toMap()
    val lists = dao.allPlaylists()
    val target = if (automatic) requireNotNull(playlist).destination(lists) else playlist
    if (target != null) {
        if (create || automatic && lists.none { it.id == target.id }) dao.create(target)
        else if (automatic && target.sourceUrl.isNotBlank())
            dao.linkPlaylist(target.id, target.sourceUrl)
    }
    val now = System.currentTimeMillis()
    val first = target?.let { maxOf(now, dao.nextRank(it.id)) } ?: now
    val additions = mutableListOf<Member>()
    val result =
        items.mapIndexed { i, candidate ->
            val key = candidate.identity(choice.kind) ?: throw KavaError(TEMPORARY_LINK)
            val matched =
                known[key]?.let { row ->
                    if (
                        row.ready &&
                            candidate.sourcePart.isNotEmpty() &&
                            candidate.playlistIndex > 0 &&
                            row.playlistIndex != candidate.playlistIndex
                    ) {
                        row.copy(playlistIndex = candidate.playlistIndex).also {
                            dao.update(it)
                            known[key] = it
                        }
                    } else row
                }
            val media =
                matched
                    ?: currentTransfers[key]?.let { active ->
                        val saved = active.copy(savedLink = true)
                        dao.update(saved)
                        known[key] = saved
                        saved
                    }
                    ?: run {
                        val item = candidate.copy(url = requireNotNull(Links.stable(candidate.url)))
                        val saved =
                            Media.queued(item, choice, safeName(folder, 80), now)
                                .copy(
                                    phase = Phase.READY,
                                    hidden = true,
                                    savedLink = true,
                                    completed = now,
                                )
                        dao.insert(listOf(saved))
                        known[key] = saved
                        saved
                    }
            if (target != null) {
                val rank =
                    if (automatic && !target.manualOrder && candidate.index > 0)
                        candidate.index.toLong()
                    else first + i
                val fingerprint =
                    if (automatic) media.queueKey().encodeToByteArray().sha256() else ""
                additions += Member(target.id, media.id, rank, fingerprint)
            }
            media
        }
    if (additions.isNotEmpty()) dao.addMembers(additions)
    result.distinctBy { it.id }
}

/** A changed post can be repaired only when the same member occurs exactly once. */
internal fun Media.confirmedPart(candidates: List<Candidate>): Candidate {
    val previous = identity ?: throw KavaError(TEMPORARY_LINK)
    return candidates.singleOrNull { candidate ->
        val next = candidate.identity(kind)
        previous.part.isNotEmpty() && next?.part == previous.part && next.page == previous.page
    } ?: throw KavaError("La collection a changé. Indique la page du titre à conserver.")
}

internal fun Media.withNewLink(source: Candidate?, expected: Media?): Media {
    if (
        !ready ||
            expected != null &&
                (expected.id != id ||
                    expected.kind != kind ||
                    expected.uri != uri ||
                    expected.url != url ||
                    expected.playlistIndex != playlistIndex ||
                    expected.sourcePart != sourcePart)
    )
        throw KavaError("Cette fiche a changé. Rouvre ses options avant de modifier le lien.")
    if (source == null) {
        if (!availableLocally)
            throw KavaError("Garde le lien tant qu’aucune copie locale n’est accessible.")
        return copy(
            url = "",
            sourcePart = "",
            playlistIndex = 0,
            savedLink = false,
            thumbnail = "",
            audioTrack = "",
            videoTrack = "",
        )
    }
    if (imported) throw KavaError("La source d’un fichier importé reste son fichier local.")
    if (source.identity(kind) == null) throw KavaError(TEMPORARY_LINK)
    return copy(
        url = requireNotNull(Links.stable(source.url)),
        savedLink = true,
        sourcePart = source.sourcePart,
        playlistIndex = source.playlistIndex,
        estimatedBytes = source.estimatedBytes,
        audioTrack = "",
        videoTrack = "",
        sourceHeight = 0,
        sourceBitrate = 0,
        sourceSound = -1,
    )
}

internal suspend fun KavaDatabase.updateLink(
    id: String,
    source: Candidate?,
    expected: Media? = null,
): Media = withTransaction {
    val dao = catalog()
    val item = dao.get(id) ?: throw KavaError("Ce média n’est plus disponible.")
    item.withNewLink(source, expected).also { updated ->
        dao.update(updated)
        dao.refreshDownloadKey(
            updated.id,
            if (source == null) "" else updated.queueKey().encodeToByteArray().sha256(),
        )
    }
}

/**
 * The player may still have an old decoder for the same stable ID. Invalidate its source with an
 * opaque local revision. A relinked document keeps its content URI and an unchanged file keeps
 * playing.
 */
internal fun Media.replacementUri(
    current: String?,
    sourceChanged: Boolean,
    attached: Boolean,
): String? {
    if (!ready || !playable) return null
    if (availableLocally) {
        if (sourceChanged && !attached && current?.startsWith("$STREAM_SCHEME:") != true)
            return null
        return uri?.takeUnless { it == current }
    }
    if (!sourceChanged || !savedLink || !onlineOnly) return null
    return "$STREAM_SCHEME://media/$id?revision=" + System.nanoTime()
}

internal fun DownloadChoice.targetLabel(): String =
    if (kind == Kind.VIDEO) if (quality.height == 0) "max." else quality.height.toString() + "p"
    else quality.bitrate.toString() + " kb/s"

internal fun Candidate.withPlan(plan: StreamPlan?, choice: DownloadChoice? = null): Candidate {
    if (plan == null) return this
    val weights =
        plan.tracks.map { track ->
            when {
                track.bytes > 0 -> track.bytes
                seconds in 1..31_536_000 && track.totalBitrate in 1..10_000_000 ->
                    seconds * track.totalBitrate * 125
                else -> 0L
            }
        }
    val source =
        if (weights.all { it > 0 }) weights.sumOf { it.coerceAtMost(1L shl 48) } else estimatedBytes
    val encoded =
        if (choice?.kind == Kind.AUDIO && seconds in 1..31_536_000)
            seconds * choice.quality.bitrate * 125L
        else 0L
    val bytes = maxOf(source, encoded)
    return copy(
        estimatedBytes = bytes,
        sourceHeight = plan.primary.height,
        sourceBitrate = (plan.sound ?: plan.primary).bitrate,
        sourceSound = if (plan.tracks.any { it.audio }) 1 else 0,
    )
}

internal fun qualityDescription(
    choice: DownloadChoice,
    item: Candidate,
    file: Media? = null,
): String {
    fun label(height: Int, bitrate: Int, sound: Int): String {
        val quality =
            when {
                choice.kind == Kind.VIDEO && height > 0 -> height.toString() + "p"
                choice.kind == Kind.AUDIO && bitrate > 0 -> "$bitrate kb/s"
                else -> "à vérifier"
            }
        return if (sound == 0) "$quality sans son" else quality
    }
    val track =
        listOf(choice.videoTrack, choice.audioTrack).filter(String::isNotBlank).joinToString(" + ")
    return listOfNotNull(
            if (track.isEmpty() || choice.kind == Kind.AUDIO) "Cible " + choice.targetLabel()
            else null,
            if (track.isNotEmpty()) "Piste $track" else null,
            "source " + label(item.sourceHeight, item.sourceBitrate, item.sourceSound),
            file
                ?.takeIf { it.availableLocally }
                ?.let { "fichier " + label(it.actualHeight, it.actualBitrate, it.actualSound) },
        )
        .joinToString(" · ")
}

internal data class QualityExceptions(
    val files: Int,
    val higher: Int,
    val lower: Int,
    val muted: Int,
    val unknown: Int,
) {
    val summary
        get() =
            listOfNotNull(
                    if (higher > 0) "au-dessus de la cible · $higher" else null,
                    if (lower > 0) "sous la cible · $lower" else null,
                    if (muted > 0) "sans son · $muted" else null,
                    if (unknown > 0) "à vérifier · $unknown" else null,
                )
                .joinToString("   ")
}

internal fun qualityExceptions(rows: List<Media>): QualityExceptions {
    var count = 0
    var higher = 0
    var lower = 0
    var muted = 0
    var unknown = 0
    for (row in rows) {
        if (!row.availableLocally) continue
        count++
        val video = row.kind == Kind.VIDEO
        val actual = if (video) row.actualHeight else row.actualBitrate
        val target = if (video) row.quality.height else row.quality.bitrate
        if (row.actualSound == 0) muted++
        if (actual == 0 || row.actualSound < 0) unknown++
        if (actual <= 0 || target <= 0 || row.videoTrack.isNotBlank()) continue
        // Encoders can miss a nominal audio rate by a few kb/s.
        val tolerance = if (video) 0 else maxOf(4, target / 20)
        if (actual > target + tolerance) higher++
        if (actual < target - tolerance) lower++
    }
    return QualityExceptions(count, higher, lower, muted, unknown)
}

internal data class TransferEstimate(val known: Long, val unknown: Int, val peak: Long) {
    fun insufficient(free: Long) = free >= 0 && peak > free

    fun summary(free: Long): String =
        listOfNotNull(
                if (known > 0L) "Environ " + fileSize(known) else "Taille inconnue",
                if (unknown > 0 && known > 0) "$unknown à vérifier" else null,
                if (peak > 0) fileSize(peak) + " avec fichiers temporaires" else null,
                if (free >= 0) fileSize(free) + " libres" else null,
            )
            .joinToString(" · ")
}

internal fun estimateTransfer(items: List<Candidate>): TransferEstimate {
    val known = items.sumOf { it.estimatedBytes.coerceIn(0, 1L shl 48) }
    val largest = items.maxOfOrNull { it.estimatedBytes.coerceIn(0, 1L shl 48) } ?: 0L
    // One worker can hold the original tracks, assembled file and MediaStore copy.
    return TransferEstimate(known, items.count { it.estimatedBytes <= 0 }, known + 2L * largest)
}
