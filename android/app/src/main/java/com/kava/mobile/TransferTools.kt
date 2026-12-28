package com.kava.mobile

import android.os.StatFs
import java.io.File
import java.time.LocalTime
import java.util.Locale
import org.json.JSONArray
import org.json.JSONObject

// A cache can contain a partial transfer. Count bytes immediately available on this volume
// without asking Android to reclaim any outstanding cache entries.
internal val File.freeForWork: Long
    get() = runCatching { StatFs(absolutePath).availableBytes }.getOrDefault(0L)

internal const val APK_INCOMPATIBLE =
    "Le moteur ARM64 ne peut pas démarrer sur cet appareil x86‑64. Installe l’APK universel de Kava par-dessus cette version pour conserver ta bibliothèque."

// The first ABI is Android's preferred one. ARM64 can also be listed as
// a translated ABI on x86, where the standalone media tools cannot start.
internal fun apkAdvice(supported: List<String>): String =
    when (supported.firstOrNull()) {
        "arm64-v8a" -> "Processeur ARM64. Choisis l’APK ARM64 ou l’édition universelle."
        "x86_64" -> "Processeur x86‑64. Choisis l’APK universel, qui fournit le moteur x86‑64."
        "armeabi-v7a" -> "Processeur ARM 32 bits. Choisis l’APK universel."
        else -> "Choisis l’APK universel si ton appareil est compatible ARM ou x86‑64."
    }

internal enum class Blocker(val label: String, val action: String) {
    PACKAGE("Version de Kava", "Installe l’APK universel de Kava sur cet appareil x86‑64."),
    NETWORK("Réseau", "Vérifie la connexion et les conditions de transfert."),
    ACCESS("Accès ou session", "Reconnecte le compte dans Kava ou vérifie les droits d’accès."),
    TRACK("Piste ou format", "Réanalyse le titre pour choisir une piste disponible."),
    STORAGE("Dossier ou espace", "Vérifie l’espace libre et le droit d’écrire dans le dossier."),
    ENGINE("Moteur", "Vérifie yt-dlp dans Réglages."),
    CONTENT("Contenu indisponible", "Ouvre la page d’origine et vérifie sa disponibilité."),
    UNKNOWN("Cause incertaine", "Réessaie avec la page d’origine ou vérifie le moteur."),
}

internal fun blocker(message: String): Blocker {
    if (message == APK_INCOMPATIBLE) return Blocker.PACKAGE
    val value = message.searchKey()
    fun has(vararg names: String) = names.any(value::contains)
    return when {
        has("incertain") -> Blocker.UNKNOWN
        has("reseau", "internet", "ne repond", "connexion interrompue", "debit") -> Blocker.NETWORK
        has("connexion", "session", "autorisation", "compte", "refuse", "acces") -> Blocker.ACCESS
        has("format", "qualite", "piste", "codec") -> Blocker.TRACK
        has("dossier", "copie", "espace", "stockage") -> Blocker.STORAGE
        has("moteur", "yt-dlp", "ffmpeg") -> Blocker.ENGINE
        has("indisponible", "plus disponible", "protege", "termine", "introuvable") ->
            Blocker.CONTENT
        else -> Blocker.UNKNOWN
    }
}

/**
 * Build from a small vocabulary and known versions. Never interpolate a source, path or raw error.
 */
internal fun diagnostic(step: String, message: String, engine: String): String {
    val stage =
        step.takeIf { it in setOf("Analyse", "Lecture", "Transfert", "Enregistrement", "Index") }
            ?: "Opération"
    val cause = blocker(message)
    val version = engine.takeIf { it.matches(Regex("[0-9.]{3,25}")) } ?: "non vérifiée"
    return "Kava " +
        BuildConfig.VERSION_NAME +
        " · Android · yt-dlp $version\n" +
        "$stage · " +
        cause.label +
        "\n" +
        cause.action
}

internal data class BatchEntry(val number: Int, val url: String)

internal data class BatchReview(
    val valid: List<BatchEntry>,
    val duplicates: List<Int>,
    val invalid: List<Int>,
) {
    val groups = valid.chunked(Links.MAX_BATCH)

    fun report(failures: Map<Int, String>) = buildString {
        appendLine("Kava · Bilan des liens")
        for (line in invalid) appendLine("Ligne $line · adresse invalide")
        for (line in duplicates) appendLine("Ligne $line · adresse répétée")
        for ((line, message) in failures) appendLine("Ligne $line · " + blocker(message).label)
    }
}

internal fun reviewBatch(input: String): BatchReview {
    val keys = mutableSetOf<String>()
    val valid = mutableListOf<BatchEntry>()
    val repeated = mutableListOf<Int>()
    val invalid = mutableListOf<Int>()
    input.lineSequence().forEachIndexed { index, line ->
        if (line.isBlank()) return@forEachIndexed
        val url = Links.normalize(line.trim().removePrefix("\uFEFF"))
        when {
            url == null -> invalid += index + 1
            !keys.add(Links.key(url)) -> repeated += index + 1
            else -> valid += BatchEntry(index + 1, url)
        }
    }
    return BatchReview(valid, repeated, invalid)
}

internal fun minuteOfDay(now: LocalTime = LocalTime.now()) = now.hour * 60 + now.minute

internal fun clockLabel(minute: Int) =
    String.format(Locale.FRANCE, "%02d h %02d", minute / 60, minute % 60)

data class TransferWindow(val start: Int = 0, val end: Int = 0, val charging: Boolean = false) {
    val limited
        get() = start != end

    fun minutesUntilOpen(now: Int): Int {
        val inside = if (start < end) now in start until end else now >= start || now < end
        return if (!limited || inside) 0 else (start - now + 1440) % 1440
    }

    fun blockReason(now: Int, network: Boolean, powered: Boolean): String =
        when {
            !network -> "Réseau non facturé requis. Android réévaluera à la reconnexion."
            charging && !powered -> "En attente de charge. Android réévaluera au branchement."
            minutesUntilOpen(now) > 0 ->
                "Reprise à partir de " + clockLabel(start) + ", selon Android."
            else -> ""
        }
}

internal fun prioritizeTransfers(rows: List<Media>, id: String, offset: Int?): List<Media> {
    val pending =
        rows
            .filter { it.phase == Phase.QUEUED || it.phase == Phase.PAUSED && it.scheduled }
            .sortedBy { it.queueRank.takeIf { rank -> rank != 0L } ?: it.created }
            .toMutableList()
    val index = pending.indexOfFirst { it.id == id }
    if (index < 0) return pending
    val value = pending.removeAt(index)
    pending.add(if (offset == null) 0 else (index + offset).coerceIn(0, pending.size), value)
    return pending.mapIndexed { i, item -> item.copy(queueRank = i + 1L) }
}

internal data class TransferProfile(
    val name: String,
    val kind: Kind,
    val quality: Quality,
    val ext: String,
    val folder: String,
    val playlistId: String,
    val fallback: Boolean,
) {
    fun pinned(preview: Preview): DownloadChoice? {
        if (fallback) return null
        val choice = DownloadChoice(kind, quality, ext)
        return preview.downloadPlan(choice, strict = true)?.exact(choice)
    }

    fun problem(preview: Preview, lists: List<Playlist>): String =
        when {
            kind == Kind.AUDIO && !preview.allowsAudio ->
                "Cette source ne propose pas de piste audio."
            kind == Kind.VIDEO && !preview.allowsVideo -> "Cette source ne propose pas de vidéo."
            playlistId.isNotBlank() && lists.none { it.id == playlistId } ->
                "La playlist du profil n’existe plus."
            !fallback && preview.tracks.isEmpty() ->
                "Vérifie chaque source avant d’utiliser ce profil strict."
            !fallback &&
                kind == Kind.VIDEO &&
                quality.height > 0 &&
                preview.tracks.none { it.video && it.height == quality.height } ->
                "La définition du profil n’est pas disponible."
            !fallback &&
                kind == Kind.AUDIO &&
                preview.tracks.none { it.audio && it.bitrate >= quality.bitrate } ->
                "Le débit source du profil n’est pas disponible."
            !fallback && pinned(preview) == null -> "Aucune piste ne respecte ce profil strict."
            else -> ""
        }
}

internal fun transferProfiles(text: String): List<TransferProfile> =
    runCatching {
            val array = JSONArray(text)
            List(array.length()) { i ->
                val data = array.getJSONObject(i)
                TransferProfile(
                    data.getString("name"),
                    Kind.valueOf(data.getString("kind")),
                    Quality.valueOf(data.getString("quality")),
                    data.getString("ext"),
                    data.getString("folder"),
                    data.getString("playlist"),
                    data.optBoolean("fallback", true),
                )
            }
        }
        .getOrDefault(emptyList())

internal fun encodeProfiles(profiles: List<TransferProfile>) =
    JSONArray()
        .apply {
            profiles.forEach { profile ->
                put(
                    JSONObject()
                        .put("name", profile.name)
                        .put("kind", profile.kind.name)
                        .put("quality", profile.quality.name)
                        .put("ext", profile.ext)
                        .put("folder", profile.folder)
                        .put("playlist", profile.playlistId)
                        .put("fallback", profile.fallback)
                )
            }
        }
        .toString()
