package com.kava.mobile

import android.media.MediaExtractor
import android.media.MediaFormat
import androidx.core.net.toUri
import androidx.room.withTransaction
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject

internal enum class NearbyMode(val label: String) {
    COPY("Fichiers"), LINKS("Liens"), BOTH("Les deux")
}

// Count usable representations separately. A single title with both a link
// and an offline file still appears only once in the selection.
internal data class NearbyOptions(val files: Int, val links: Int, val together: Int) {
    fun count(mode: NearbyMode): Int = when (mode) {
        NearbyMode.COPY -> files
        NearbyMode.LINKS -> links
        NearbyMode.BOTH -> files + links - together
    }

    fun enabled(mode: NearbyMode): Boolean = when (mode) {
        NearbyMode.COPY -> files > 0
        NearbyMode.LINKS -> links > 0
        NearbyMode.BOTH -> files > 0 && links > 0
    }

    fun available(preferred: NearbyMode): NearbyMode = if (enabled(preferred)) preferred
        else if (files > 0) NearbyMode.COPY else NearbyMode.LINKS
}

internal inline fun <T> List<T>.nearbyOptions(file: (T) -> Boolean, link: (T) -> Boolean): NearbyOptions {
    var files = 0
    var links = 0
    var together = 0
    for (item in this) {
        val hasFile = file(item)
        val hasLink = link(item)
        if (hasFile) files++
        if (hasLink) links++
        if (hasFile && hasLink) together++
    }
    return NearbyOptions(files, links, together)
}

internal data class NearbySelection(
    val ids: List<String>,
    val mode: NearbyMode,
    val lists: List<String> = emptyList(),
    val batch: String = "",
    val automatic: Boolean = false,
) {
    // A paused selection may outlive its original playlist or grant. A
    // one-off batch is only usable through the matching receipt workflow.
    fun cardsIn(catalog: NearbyCatalog, groups: List<NearbyList>): List<NearbyItem> {
        val members = if (automatic) groups.flatMapTo(hashSetOf()) { it.ids } else null
        val offered = if (batch.isEmpty()) null
            else catalog.batches.firstOrNull { it.id == batch }?.ids?.toSet() ?: return emptyList()
        return ids.distinct().mapNotNull(catalog.items::get).filter { card ->
            (offered?.contains(card.id) ?: card.shared) && (members == null || card.id in members)
        }
    }

    fun canReplace(paused: String): Boolean =
        paused.isEmpty() || runCatching { decode(paused).copy(automatic = automatic) == this }
            .getOrDefault(false)

    fun encoded(): String = JSONObject().put("ids", JSONArray(ids)).put("mode", mode.name)
        .put("lists", JSONArray(lists)).put("batch", batch).put("automatic", automatic).toString()

    companion object {
        fun decode(data: String): NearbySelection {
            val obj = JSONObject(data)
            return NearbySelection(
                obj.getJSONArray("ids").nearbyStrings(), NearbyMode.valueOf(obj.getString("mode")),
                obj.getJSONArray("lists").nearbyStrings(), obj.optString("batch"), obj.optBoolean("automatic")
            )
        }
    }
}

internal data class NearbyStep(
    val title: String,
    val detail: String = "",
    val done: Long = 0L,
    val total: Long = 0L,
)

internal data class NearbyReview(
    val selection: NearbySelection,
    val selected: List<NearbyItem>,
    val lists: List<NearbyList>,
    val digests: Map<String, String>,
    val existing: Map<Pair<Kind, String>, Media>,
    val budget: NearbyBudget,
    val available: Long,
    val missing: Int,
    val unsupported: Int,
    val links: Int,
    val duplicates: Int,
    val batch: NearbyBatch?,
    val singleTitle: String?,
) {
    val possible: Boolean get() = selected.isNotEmpty() && budget.fits(available)
}

// saveOnline reads a snapshot of the library and returns unique rows. Do this
// once per rendition, then project back by identity (never by array position).
internal suspend fun nearbyRegisterPages(
    items: List<NearbyItem>, save: suspend (Kind, List<Candidate>) -> List<Media>,
): Map<String, Media> {
    val result = linkedMapOf<String, Media>()
    for ((kind, group) in items.groupBy { it.kind }) {
        val pages = linkedMapOf<MediaIdentity, Candidate>()
        val keys = group.map { item ->
            val candidate = item.candidate ?: throw NearbyHttp(409)
            val key = candidate.identity(kind) ?: throw NearbyHttp(409)
            pages.putIfAbsent(key, candidate)
            key
        }
        currentCoroutineContext().ensureActive()
        val stored = save(kind, pages.values.toList()).associateBy { it.identity }
        group.forEachIndexed { index, item ->
            result[item.id] = stored[keys[index]] ?: throw NearbyHttp(409)
        }
    }
    return result
}

internal class NearbyReceive(
    private val app: Kava,
    private val profile: NearbyProfile,
    private val api: NearbyTransport,
    private val catalog: NearbyCatalog,
    private val report: (NearbyStep) -> Unit,
) {
    private val dao get() = app.catalog
    private var availablePages: MutableMap<MediaIdentity, Media?>? = null

    // The lifetime of this index is one reception. Every row is still checked
    // against Room in the reservation transaction immediately before publishing.
    private suspend fun claimPage(item: NearbyItem, source: Candidate?): Media? {
        val key = source?.identity(item.kind) ?: return null
        val pages = availablePages ?: dao.allMedia().asSequence()
            .filter { it.onlineOnly && it.ready && !it.missing }
            .mapNotNull { row -> row.identity?.let { it to row } }
            .groupBy({ it.first }, { it.second })
            .mapValuesTo(mutableMapOf()) { it.value.singleOrNull() }
            .also { availablePages = it }
        return pages.remove(key)?.takeIf { item.matchesDuration(it) }
    }

    // Only candidates with matching kind and size are read. A previous name,
    // title, source URL or saved digest is not proof that bytes still match.
    private suspend fun localCopies(
        files: List<NearbyItem>, digests: Map<String, String>
    ): Map<Pair<Kind, String>, Media> {
        if (files.isEmpty()) return emptyMap()
        val candidates = files.mapTo(hashSetOf()) { it.kind to it.size }
        val wanted = digests.values.toSet()
        val result = mutableMapOf<Pair<Kind, String>, Media>()
        val rows = dao.allMedia().filter {
            it.availableLocally && (it.size <= 0 || (it.kind to it.size) in candidates)
        }
        val verified = app.checkLocations(rows, hash = true) { index, total ->
            report(NearbyStep("Comparaison avec le téléphone", "$index / $total"))
        }
        for (item in verified) {
            if (item.availableLocally && item.fileDigest in wanted)
                result.putIfAbsent(item.kind to item.fileDigest, item)
        }
        return result
    }

    suspend fun review(selection: NearbySelection): NearbyReview {
        app.recovered.await()
        if (!selection.canReplace(profile.local.value.receiving))
            throw NearbyProblem("Reprends ou annule d’abord la réception suspendue.")
        val batch = selection.batch.takeIf { it.isNotEmpty() }?.let { key ->
            catalog.batches.firstOrNull { it.id == key } ?: throw NearbyHttp(410)
        }
        val groups = (batch?.lists ?: catalog.lists).filter { it.id in selection.lists }
        val ids = selection.ids.distinct()
        if (ids.isEmpty()) throw NearbyProblem("Choisis au moins un titre.")
        if (batch != null && !batch.ids.toHashSet().containsAll(ids)) throw NearbyHttp(409)
        val cards = selection.cardsIn(catalog, groups)
        val wantCopy = selection.mode != NearbyMode.LINKS
        val wantLink = selection.mode != NearbyMode.COPY
        val files = cards.filter { wantCopy && it.file }
        val selected = cards.filter { wantCopy && it.file || wantLink && it.candidate != null }
        val selectedKeys = selected.mapTo(hashSetOf()) { it.id }
        val missing = ids.size - cards.size + cards.count { it.size == 0L && it.id !in selectedKeys }
        val unsupported = ids.size - selected.size - missing
        val digests = mutableMapOf<String, String>()
        files.chunked(24).forEach { items ->
            currentCoroutineContext().ensureActive()
            report(NearbyStep("Vérification sur le PC", "${digests.size} / ${files.size}"))
            digests.putAll(api.checkedSizes(items))
        }
        val local = localCopies(files, digests)
        val blobs = files.map { file ->
            val digest = digests.getValue(file.id)
            val scratch = profile.part(digest, file.format)
            if (scratch.length() > file.size) scratch.delete()
            NearbyBlob("${file.kind}|$digest", file.size, scratch.length())
        }
        val present = files.mapNotNull { file ->
            val digest = digests.getValue(file.id)
            "${file.kind}|$digest".takeIf { (file.kind to digest) in local }
        }.toSet()
        val cost = nearbyBudget(blobs, present)
        val singleTitle = selected.singleOrNull()?.let { item ->
            val offer = batch?.ids?.mapNotNull(catalog.items::get) ?: selected
            offer.nearbyTitles().getValue(item.id)
        }
        return NearbyReview(
            selection, selected, groups, digests, local, cost, profile.available(), missing,
            unsupported, selected.count { wantLink && it.candidate != null }, files.size - cost.copies,
            batch, singleTitle,
        )
    }

    private suspend fun obtain(
        item: NearbyItem, digest: String, progress: (Long) -> Unit,
    ): File {
        val scratch = profile.part(digest, item.format)
        var cursor = scratch.length()
        if (cursor > item.size) throw NearbyHttp(412)
        FileOutputStream(scratch, true).use { output ->
            while (cursor < item.size) {
                currentCoroutineContext().ensureActive()
                val end = minOf(cursor + NEARBY_CHUNK, item.size) - 1
                val chunk = api.range(item, cursor, end, false)
                currentCoroutineContext().ensureActive()
                output.write(chunk)
                cursor += chunk.size
                progress(chunk.size.toLong())
            }
            output.fd.sync()
        }
        report(NearbyStep("Contrôle de la copie", item.title))
        if (scratch.length() != item.size || scratch.inputStream().use { it.digestBytes() } != digest) {
            scratch.delete()
            throw NearbyHttp(422)
        }
        val extractor = MediaExtractor()
        try {
            extractor.setDataSource(scratch.absolutePath)
            val prefix = if (item.kind == Kind.AUDIO) "audio/" else "video/"
            if ((0 until extractor.trackCount).none {
                    extractor.getTrackFormat(it).getString(MediaFormat.KEY_MIME)?.startsWith(prefix) == true
                }) throw NearbyHttp(415)
        } catch (_: IOException) {
            throw NearbyHttp(415)
        } finally { extractor.release() }
        return scratch
    }

    private suspend fun publish(
        item: NearbyItem, digest: String, scratch: File, source: Candidate?,
    ): Media {
        currentCoroutineContext().ensureActive()
        report(NearbyStep("Enregistrement dans Kava", item.title))
        if (profile.available() < item.size + 8L * 1024 * 1024)
            throw NearbyProblem("Plus assez de place. Libère de l’espace puis reprends.")
        val previous = profile.local.value.refs[item.id]?.takeIf { it.version == item.version }
        // A file-only request must not import a URL. If this phone already
        // accepted the page of this edition, upgrade that existing row.
        val original = previous?.let { dao.get(it.local) }?.takeIf {
            it.onlineOnly && it.ready && !it.missing && item.matchesDuration(it) &&
                it.identity != null && it.identity == item.candidate?.identity(item.kind)
        } ?: claimPage(item, source)
        if (original != null) original.identity?.let { availablePages?.remove(it) }
        val local = (original ?: Media(
            url = source?.url.orEmpty(), title = item.title, creator = item.creator,
            seconds = item.seconds, kind = item.kind, folder = app.options.value.folder,
            playlistIndex = source?.playlistIndex ?: 0, sourcePart = source?.sourcePart.orEmpty(),
            audioExt = if (item.kind == Kind.AUDIO && item.format == "m4a") "m4a" else "mp3",
            savedLink = source != null, hidden = true,
        )).copy(phase = Phase.RUNNING, error = "", progress = -1)
        // The Room record is only reserved after the complete source was verified.
        // Once MediaStore starts publishing, let that short atomic step finish.
        return withContext(NonCancellable) {
            app.database.withTransaction {
                if (original == null) dao.insert(listOf(local))
                else {
                    if (dao.get(original.id) != original) throw NearbyHttp(409)
                    dao.updateNearby(local)
                }
            }
            try {
                // The public page is metadata. It must never trigger a network cover
                // request, story conversion or re-encoding of the verified bytes.
                app.files.publish(
                    local.copy(url = ""), scratch, Candidate("", item.title, item.creator, seconds = item.seconds),
                    expectedDigest = digest,
                )
                val published = dao.get(local.id)?.takeIf {
                    it.availableLocally && it.size == item.size && it.fileDigest == digest
                } ?: throw NearbyProblem("Enregistrement interrompu. Réessaie depuis Mes appareils.")
                scratch.delete()
                published
            } catch (error: Exception) {
                val current = dao.get(local.id)
                if (current?.phase == Phase.SAVING) app.files.recoverPublication(current)
                app.database.withTransaction {
                    val row = dao.get(local.id)
                    if (row != null && !row.ready && row.phase != Phase.SAVING) {
                        if (original == null) dao.cancelTransfer(local.id)
                        else dao.updateNearby(original)
                    }
                }
                throw error
            }
        }
    }

    private suspend fun priorCopy(item: NearbyItem): Media? {
        val ref = profile.local.value.refs[item.id]?.takeIf {
            it.version == item.version && nearbyDigest.matches(it.digest)
        } ?: return null
        val row = dao.get(ref.local)?.takeIf {
            it.availableLocally && it.fileDigest == ref.digest && it.size == item.size && it.kind == item.kind
        } ?: return null
        report(NearbyStep("Contrôle de la copie existante", row.title))
        return app.checkLocations(listOf(row), hash = true).singleOrNull()
            ?.takeIf { it.availableLocally && it.fileDigest == ref.digest }
    }

    private suspend fun attachPage(candidate: Candidate, existing: Media): Media? {
        val same = candidate.identity(existing.kind) == existing.identity
        if (same && existing.savedLink) return existing
        if (existing.imported || existing.savedLink || existing.url.isNotEmpty() && !same) return null
        return app.database.withTransaction {
            if (dao.get(existing.id) != existing) throw NearbyHttp(409)
            app.database.updateLink(existing.id, candidate)
            dao.get(existing.id) ?: throw NearbyHttp(409)
        }
    }

    suspend fun receive(plan: NearbyReview): Int {
        if (!plan.possible) throw NearbyProblem("Vérifie l’espace libre et les titres disponibles.")
        val selection = plan.selection
        val batch = selection.batch
        profile.update {
            if (!selection.canReplace(it.receiving)) throw NearbyHttp(409)
            it.copy(receiving = selection.encoded())
        }
        if (batch.isNotEmpty()) receipt(batch, "accepted", plan.selected.size)
        // A renamed file can still be reused. A changed or removed one must
        // trigger a fresh comparison, never a false positive or surprise copy.
        val local = mutableMapOf<Pair<Kind, String>, Media>()
        for ((key, item) in plan.existing) {
            currentCoroutineContext().ensureActive()
            report(NearbyStep("Contrôle des copies existantes", item.title))
            val row = dao.get(item.id)?.takeIf { it.kind == key.first && it.availableLocally }
                ?: throw NearbyHttp(409)
            val uri = row.uri?.toUri() ?: throw NearbyHttp(409)
            if (app.contentResolver.openInputStream(uri)?.use { it.digestBytes() } != key.second)
                throw NearbyHttp(409)
            local[key] = row
        }
        val saved = linkedMapOf<String, NearbyRef>()
        val pendingPages = mutableListOf<NearbyItem>()
        var done = 0L
        try {
            for ((index, item) in plan.selected.withIndex()) {
                currentCoroutineContext().ensureActive()
                val digest = plan.digests[item.id].orEmpty()
                val source = item.candidate?.takeIf { selection.mode != NearbyMode.COPY }
                val previous = if (digest.isEmpty() && source != null) priorCopy(item) else null
                var media = previous ?: local[item.kind to digest]
                if (media == null && digest.isNotEmpty()) {
                    val file = obtain(item, digest) { count ->
                        done += count
                        report(NearbyStep(
                            "Réception · ${index + 1} / ${plan.selected.size}", item.title,
                            done, plan.budget.remaining
                        ))
                    }
                    media = publish(item, digest, file, source)
                    local[item.kind to digest] = media
                }
                if (source != null) {
                    val linked = media?.let { attachPage(source, it) }
                    if (linked == null) pendingPages += item
                    else if (digest.isNotEmpty()) local[item.kind to digest] = linked
                }
                if (media != null) saved[item.id] = NearbyRef(
                    media.id, item.version, previous?.fileDigest ?: digest
                )
            }
            val pages = nearbyRegisterPages(pendingPages) { kind, candidates ->
                report(NearbyStep("Enregistrement des liens", nearbyCount(candidates.size, "titre")))
                app.database.saveOnline(candidates, DownloadChoice(kind = kind))
            }
            for (item in pendingPages) saved.putIfAbsent(
                item.id, NearbyRef(pages.getValue(item.id).id, item.version, "")
            )
        } finally {
            if (saved.isNotEmpty()) {
                profile.update { it.copy(refs = it.refs + saved) }
                val localState = profile.local.value
                if (localState.playback.isNotEmpty()) withContext(NonCancellable) {
                    for (item in plan.selected) if (item.id in saved)
                        app.database.adoptNearbyBookmark(item, localState, catalog)
                }
            }
        }
        val listIds = mutableMapOf<String, String>()
        // An automatic selection contains only missing songs, in the order
        // they were downloaded. Never append that partial order to a followed
        // playlist: NearbySync reconciles its full membership after saving.
        for (group in plan.lists.takeUnless { selection.automatic }.orEmpty()) {
            val members = group.ids.mapNotNull { saved[it]?.local }.distinct()
            if (members.isNotEmpty()) {
                val playlist = app.receiveList(group, members, profile.local.value.lists[group.id])
                listIds[group.id] = playlist
            }
        }
        profile.update { previous ->
            previous.copy(
                lists = previous.lists + listIds, receiving = "",
                receipts = if (batch.isNotEmpty()) previous.receipts + (batch to saved.size.toString())
                    else previous.receipts,
            ).logged(nearbyCount(saved.size, "titre reçu", "titres reçus") + " · " +
                nearbyCount(plan.budget.copies, "nouvelle copie", "nouvelles copies"))
        }
        profile.removeParts()
        app.backups.changed()
        if (batch.isNotEmpty()) {
            receipt(batch, "received", saved.size)
            profile.update { it.copy(receipts = it.receipts - batch) }
        }
        return saved.size
    }

    fun receipt(id: String, status: String, count: Int) {
        api.post("receipt", JSONObject().put("id", id).put("status", status).put("count", count))
    }
}

internal suspend fun Kava.receiveList(group: NearbyList, ids: List<String>, localId: String?): String =
    database.withTransaction {
        val previous = "nearby:${group.id}"
        val source = previous.encodeToByteArray().sha256()
        fun Playlist.matchesGroup() = sourceKey == source || sourceKey == previous
        val lists = catalog.allPlaylists()
        val list = lists.firstOrNull { it.id == localId && it.matchesGroup() }
            ?: lists.firstOrNull { it.matchesGroup() }
            ?: Playlist(
                id = UUID.randomUUID().toString(), name = nearbyListName(group.name, lists),
                sourceKey = source, manualOrder = true,
            ).also { catalog.create(it) }
        val from = catalog.nextRank(list.id)
        catalog.addMembers(ids.distinct().mapIndexed { rank, id -> Member(list.id, id, from + rank) })
        list.id
    }

internal fun nearbyListName(input: String, existing: List<Playlist>): String {
    val names = existing.mapTo(hashSetOf()) { it.name.lowercase() }
    val base = input.playlistName(80).ifEmpty { "Playlist du PC" }
    if (base.lowercase() !in names) return base
    var suffix = 1
    while (true) {
        val extra = if (suffix == 1) " (PC)" else " (PC $suffix)"
        val name = base.playlistName(80 - extra.length) + extra
        if (name.lowercase() !in names) return name
        suffix++
    }
}
