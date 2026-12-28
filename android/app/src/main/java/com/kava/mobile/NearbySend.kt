package com.kava.mobile

import androidx.core.net.toUri
import java.io.IOException
import java.io.InputStream
import java.util.Locale
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import org.json.JSONArray
import org.json.JSONObject

internal data class NearbySendPlan(
    val ids: List<String>,
    val playlist: String? = null,
    val queuePosition: Long? = null,
    val mode: NearbyMode = NearbyMode.COPY,
    val id: String = nearbyRandom(),
) {
    fun encode(): String = JSONObject().put("id", id).put("ids", JSONArray(ids))
        .put("playlist", playlist).put("queue", queuePosition).put("mode", mode.name).toString()

    fun includesCopy(media: Media) = mode != NearbyMode.LINKS && media.availableLocally

    fun page(media: Media): String =
        if (mode == NearbyMode.COPY || media.identity == null) ""
        else Links.stable(media.url).orEmpty()

    companion object {
        fun parse(text: String): NearbySendPlan {
            val row = JSONObject(text)
            return NearbySendPlan(
                row.getJSONArray("ids").nearbyStrings(),
                if (row.isNull("playlist")) null else row.getString("playlist"),
                row.nearbyLong("queue"),
                if (row.has("mode")) NearbyMode.valueOf(row.getString("mode"))
                else if (row.optBoolean("links")) NearbyMode.BOTH else NearbyMode.COPY,
                row.getString("id").also { require(nearbyId.matches(it)) },
            )
        }
    }
}

internal data class NearbyUpload(
    val id: String, val media: Media, val size: Long,
    val digest: String, val format: String, val link: String,
    val pc: NearbyItem? = null,
) {
    fun wire(): JSONObject = JSONObject()
        .put("id", id).put("title", media.customTitle.ifEmpty { media.title }
            .nearbyPublicText(256).ifEmpty { "Sans titre" })
        .put("creator", media.customArtist.ifEmpty { media.creator }.nearbyPublicText(160))
        .put("kind", media.kind.name.lowercase(Locale.ROOT)).put("format", format)
        .put("seconds", media.seconds.coerceAtLeast(0)).put("size", size).put("digest", digest)
        .put("link", link)
        .put("origin", pc?.id).put("edition", pc?.version)
        .apply {
            if (link.isNotEmpty() && (media.playlistIndex > 0 || media.sourcePart.isHtml5Key)) {
                put("part", media.playlistIndex.coerceAtLeast(1))
                require(Regex("[A-Za-z0-9_.-]{1,120}").matches(media.sourcePart))
                put("videoId", media.sourcePart)
            }
        }
}

internal class NearbySend(
    private val app: Kava,
    private val profile: NearbyProfile,
    private val api: NearbyTransport,
    private val report: (NearbyStep) -> Unit,
) {
    private fun open(media: Media): InputStream {
        val uri = media.uri?.toUri() ?: throw NearbyProblem("Le fichier n’est plus disponible.")
        return app.contentResolver.openInputStream(uri)
            ?: throw NearbyProblem("Le fichier a été déplacé ou son accès a expiré.")
    }

    private suspend fun manifest(plan: NearbySendPlan): Pair<JSONObject, List<NearbyUpload>> {
        val library = app.catalog.allMedia().associateBy { it.id }
        val pc = if (plan.queuePosition != null && plan.ids.any { it.startsWith("pc-") }) {
            val remote = NearbyCatalog.parse(api.get("catalog"))
            remote.items.values.filter { it.stream && it.file }.associateBy { it.playbackId }
        } else emptyMap()
        val playlist = plan.playlist?.let { id ->
            app.catalog.allPlaylists().firstOrNull { it.id == id }
                ?: throw NearbyProblem("Cette playlist n’existe plus.")
        }
        val items = plan.ids.distinct().mapIndexed { index, id ->
            currentCoroutineContext().ensureActive()
            val key = nearbyHash("${plan.id}|$id").take(32)
            if (id.startsWith("pc-")) {
                val card = pc[id] ?: throw NearbyProblem("Ce titre n’est plus partagé par le PC.")
                return@mapIndexed NearbyUpload(key, card.asMedia(0), 0, "", "", "", card)
            }
            val media = library[id]?.takeIf { it.inLibrary }
                ?: throw NearbyProblem("Un titre de la sélection a été retiré.")
            report(NearbyStep("Préparation · ${index + 1} / ${plan.ids.size}", media.title))
            val page = plan.page(media)
            if (!plan.includesCopy(media)) {
                if (page.isBlank()) throw NearbyProblem(
                    "Un titre n’est pas disponible avec ce choix. Vérifie les fichiers et les liens."
                )
                return@mapIndexed NearbyUpload(key, media, 0, "", "", page)
            }
            val ext = media.fileName.substringAfterLast('.', "").lowercase(Locale.ROOT)
            if (nearbyMime(media.kind, ext) == null)
                throw NearbyProblem("Format non compatible. Retire ce titre de la sélection.")
            val checked = app.checkLocations(listOf(media), hash = true).singleOrNull()
                ?.takeIf { it.availableLocally }
                ?: throw NearbyProblem("Ce fichier a changé ou n’est plus accessible. Vérifie sa fiche.")
            val size = checked.size
            if (size !in 1..NEARBY_MAX_BYTES) throw NearbyProblem("Taille de fichier non disponible.")
            NearbyUpload(key, checked, size, checked.fileDigest, ext, page)
        }
        if (items.isEmpty()) throw NearbyProblem("Choisis au moins un titre.")
        val listName = playlist?.name?.nearbyPublicText(80)?.ifEmpty { "Playlist Android" }
        val title = when {
            listName != null -> listName
            plan.queuePosition != null -> "Suite de la lecture"
            else -> "Sélection Android"
        }
        val data = JSONObject().put("id", plan.id).put("items", JSONArray(items.map { it.wire() }))
            .put("title", title).put("playlist", listName).put("queuePosition", plan.queuePosition)
            .put("playlistKey", playlist?.let { nearbyHash("playlist|${it.id}").take(32) })
        return data to items
    }

    private fun at(input: InputStream, offset: Long) {
        var remaining = offset
        while (remaining > 0) {
            val count = input.skip(remaining)
            if (count == 0L) {
                if (input.read() < 0) throw NearbyHttp(412)
                remaining--
            } else remaining -= count
        }
    }

    private suspend fun sendFile(
        plan: NearbySendPlan, item: NearbyUpload, from: Long, progress: (Long) -> Unit
    ) {
        require(from in 0L..item.size)
        open(item.media).use { input ->
            at(input, from)
            var cursor = from
            while (cursor < item.size) {
                currentCoroutineContext().ensureActive()
                val data = ByteArray(minOf(NEARBY_CHUNK.toLong(), item.size - cursor).toInt())
                var filled = 0
                while (filled < data.size) {
                    val read = input.read(data, filled, data.size - filled)
                    if (read <= 0) throw IOException()
                    filled += read
                }
                api.put(plan.id, item.id, item.digest, cursor, item.size, data)
                cursor += data.size
                progress(data.size.toLong())
            }
        }
    }

    suspend fun run(plan: NearbySendPlan) {
        profile.update { it.copy(sending = plan.encode()) }
        val (message, items) = manifest(plan)
        api.post("offer", message)
        val deadline = android.os.SystemClock.elapsedRealtime() + 120_000
        var reply: JSONObject
        while (true) {
            currentCoroutineContext().ensureActive()
            reply = api.get("offer/${plan.id}")
            when (reply.getString("status")) {
                "accepted", "received" -> break
                "waiting" -> {
                    report(NearbyStep("En attente du PC", "Accepte la sélection dans Mes appareils sur Windows."))
                    if (android.os.SystemClock.elapsedRealtime() >= deadline)
                        throw NearbyProblem("Le PC attend ta confirmation. Reprends l’envoi après validation.")
                    delay(2_000)
                }
                else -> {
                    profile.update { it.copy(sending = "").logged("Envoi refusé par le PC") }
                    throw NearbyProblem("Le PC a refusé ou retiré ce lot.")
                }
            }
        }
        if (reply.getString("status") != "received") {
            fun states() = reply.getJSONArray("items").nearbyEntries { it.getString("id") to it }.toMap()
            val initial = states()
            val total = items.distinctBy { it.media.kind to it.digest }.sumOf { item ->
                item.size - initial.getValue(item.id).getLong("bytes")
            }
            val sent = mutableSetOf<Pair<Kind, String>>()
            var done = 0L
            for ((index, item) in items.withIndex()) {
                currentCoroutineContext().ensureActive()
                val row = initial.getValue(item.id)
                if (row.getBoolean("present") || (item.size > 0 && !sent.add(item.media.kind to item.digest))) continue
                if (item.size > 0) sendFile(plan, item, row.getLong("bytes")) { count ->
                    done += count
                    report(NearbyStep("Envoi · ${index + 1} / ${items.size}", item.media.title, done, total))
                }
                report(NearbyStep("Vérification sur le PC", item.media.title))
                api.post("finish/${plan.id}/${item.id}")
            }
            if (api.post("complete/${plan.id}").getString("status") != "received") throw IOException()
        }
        profile.update { it.copy(sending = "").logged("PC · Réception confirmée de ${nearbyCount(items.size, "titre")}") }
    }

    fun cancel(plan: NearbySendPlan) {
        try { api.post("cancel/${plan.id}") }
        catch (failure: NearbyHttp) { if (failure.code != 404 && failure.code != 409) throw failure }
        profile.update { it.copy(sending = "").logged("Envoi annulé") }
    }
}
