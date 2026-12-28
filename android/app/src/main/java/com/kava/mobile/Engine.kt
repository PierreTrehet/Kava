package com.kava.mobile

import android.content.Context
import android.system.Os
import java.io.File
import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import org.apache.commons.compress.archivers.zip.ZipFile
import org.json.JSONObject

/**
 * Native programs run out of the installed APK. Python reads either the bundled zipapp or a
 * verified official release from private storage. No shell or shared executable path.
 */
class Engine(private val context: Context) {
    private val nativeDir = File(context.applicationInfo.nativeLibraryDir)
    private val base = File(context.noBackupFilesDir, "engine")
    private val runtime = File(base, "native-${BuildConfig.NATIVE_VERSION}-16k-${nativeDir.name}")
    private val bundled = File(base, "yt-dlp-${BuildConfig.ENGINE_VERSION}")
    private val pythonHome = File(runtime, "python/usr")
    private val ffmpegHome = File(runtime, "ffmpeg/usr")

    // Keep a failed/terminated first launch from ever leaving a half-installed runtime.
    @Synchronized
    private fun prepare() {
        base.mkdirs()
        if (!runtime.isDirectory) {
            val pending = File(base, "unpacking")
            if (pending.exists()) pending.deleteRecursively()
            for (name in listOf("python", "ffmpeg")) {
                val target = File(pending, name)
                val archive = File(nativeDir, "lib$name.zip.so")
                check(archive.isFile) { "Runtime $name non installé" }
                val safeRoot = target.canonicalPath + File.separator
                ZipFile.builder().setFile(archive).get().use { zip ->
                    for (entry in zip.entries) {
                        val output = File(target, entry.name)
                        require(output.canonicalPath.startsWith(safeRoot))
                        if (entry.isDirectory) {
                            output.mkdirs()
                            continue
                        }
                        output.parentFile?.mkdirs()
                        if (entry.isUnixSymlink) {
                            val link = zip.getUnixSymlink(entry)
                            require(
                                !File(link).isAbsolute &&
                                    File(output.parentFile, link).canonicalPath.startsWith(safeRoot)
                            )
                            Os.symlink(link, output.path)
                        } else {
                            zip.getInputStream(entry).use { input ->
                                output.outputStream().use { input.copyTo(it) }
                            }
                        }
                    }
                }
            }
            check(pending.renameTo(runtime))
            base
                .listFiles()
                ?.filter { it.name.startsWith("native-") && it != runtime }
                ?.forEach { it.deleteRecursively() }
        }
        if (!bundled.isFile) {
            val temp = File(base, "installing")
            context.assets.open("yt-dlp").use { stream ->
                temp.outputStream().use { stream.copyTo(it) }
            }
            check(temp.renameTo(bundled))
        }
    }

    suspend fun analyze(text: String, start: Int = 1): Preview =
        withContext(Dispatchers.IO) {
            val url =
                Links.normalize(text)
                    ?: throw KavaError("Utilise une adresse HTTP ou HTTPS valide.")
            require(start >= 1)
            withTimeoutOrNull(90_000) {
                var data: JSONObject? = null
                val page = if (Links.instagramCollection(url)) emptyList() else listOf(
                    "--playlist-start", start.toString(), "--playlist-end", (start + PAGE).toString(),
                )
                execute(
                    listOf("--dump-single-json", "--flat-playlist", "--skip-download") +
                        page + listOf("--", url)
                ) { line ->
                    if (line.startsWith("{")) data = JSONObject(line)
                }
                parsePreview(
                    url,
                    data ?: throw KavaError("Aucun média trouvé à cette adresse."),
                    start,
                )
            } ?: throw KavaError("Le site ne répond pas. Vérifie ta connexion et réessaie.")
        }

    // One extraction, one unambiguous player. No later network lookup by DOM position.
    private suspend fun selectedPlayer(item: Candidate): SelectedPlayer = withContext(Dispatchers.IO) {
        val page = Links.normalize(item.url) ?: throw KavaError(TEMPORARY_LINK)
        withTimeoutOrNull(90_000) {
            val lookup = Html5Lookup(item)
            execute(listOf(
                "--dump-json", "--flat-playlist", "--skip-download", "--yes-playlist",
                "--lazy-playlist", "--", page,
            )) { line ->
                if (line.startsWith("{")) lookup.accept(JSONObject(line))
            }
            lookup.selected()
        } ?: throw KavaError("La page ne répond pas. Vérifie ta connexion et réessaie.")
    }

    /** Resolve only the exact item chosen from a multi-video page. Never substitute a new item at the same index. */
    internal suspend fun analyzeItem(item: Candidate): Preview {
        if (item.sourcePart.isHtml5Key) return selectedPlayer(item).preview
        val highlight = Links.highlightItem(item.url)
        if (highlight == null && item.playlistIndex == 0) return analyze(item.url)
        val expected = highlight ?: item.sourcePart.takeIf { it.isNotEmpty() }
            ?: throw KavaError("Réouvre la collection et confirme le titre.")
        val page = Links.normalize(item.url) ?: throw KavaError(TEMPORARY_LINK)
        return withContext(Dispatchers.IO) {
            withTimeoutOrNull(90_000) {
                var resolved: Preview? = null
                val args = buildList {
                    addAll(listOf("--dump-json", "--skip-download", "--yes-playlist"))
                    if (highlight == null) addAll(listOf("--playlist-items", item.playlistIndex.toString()))
                    addAll(listOf("--", page))
                }
                execute(args) { line ->
                    if (line.startsWith("{")) {
                        val value = JSONObject(line)
                        if (highlight == null && value.isHtml5Player(position = item.playlistIndex))
                            throw KavaError(PLAYER_CHANGED)
                        if (value.optString("id") == expected) {
                            if (resolved != null)
                                throw KavaError("Plusieurs titres ont le même identifiant. Vérifie la sélection.")
                            // The local fragment identifies one highlight item.
                            // Only the normalized page above goes to the extractor.
                            val preview = parsePreview(if (highlight != null) item.url else page, value)
                            resolved = preview.copy(items = listOf(item))
                        }
                    }
                }
                resolved ?: throw KavaError("Cette sélection a changé. Réouvre la collection et vérifie le titre.")
            } ?: throw KavaError("La collection ne répond pas. Réessaie plus tard.")
        }
    }

    suspend fun download(
        item: Candidate,
        choice: DownloadChoice,
        directory: File,
        onProgress: (Progress) -> Unit,
    ): Pair<File, Candidate> =
        withContext(Dispatchers.IO) {
            val url = Links.normalize(item.url) ?: throw KavaError("Ce lien est invalide.")
            directory.mkdirs()
            var title = item
            var output: String? = null
            var extractedId: String? = null
            val highlightId = Links.highlightItem(item.url)
            if (Links.instagramCollection(url) && highlightId == null && item.playlistIndex == 0)
                throw KavaError("Ouvre la collection Instagram pour sélectionner les stories à télécharger.")
            val player = if (item.sourcePart.isHtml5Key) selectedPlayer(item) else null
            if (player == null && item.playlistIndex > 0 &&
                item.sourcePart.endsWith("-" + item.playlistIndex)) {
                // A legacy post-N cannot establish the player's identity. A still-valid ID
                // belonging to another extractor is allowed to continue through its usual path.
                analyzeItem(item)
            }
            val args = if (player != null)
                choice.arguments(directory, 0, sourcePart = item.sourcePart) + listOf("--load-info-json", "-")
            else choice.arguments(directory, item.playlistIndex, highlightId, item.sourcePart) + listOf("--", url)
            execute(args, stdin = player?.stdin()) { line ->
                when {
                    line.startsWith("KAVA_INFO:") -> {
                        val metadata = JSONObject(line.substringAfter(':'))
                        extractedId = metadata.optString("id")
                        item.checkExtractedId(extractedId)
                        if (player == null && (item.playlistIndex > 0 || metadata.optInt("playlist_index") > 0)
                            && metadata.isHtml5Player(position = item.playlistIndex))
                            throw KavaError(PLAYER_CHANGED)
                        title = if (player == null) metadata.toCandidate(item.url)
                            else player.preview.items.single().copy(
                                title = item.title, creator = item.creator.ifBlank { player.preview.items.single().creator },
                            )
                    }
                    line.startsWith("KAVA_DONE:") -> {
                        if (output != null)
                            throw KavaError("Plusieurs fichiers reçus pour un seul titre.")
                        output = line.substringAfter(':')
                    }
                    else -> Progress.parse(line)?.let(onProgress)
                }
            }
            item.checkExtractedId(extractedId)
            verifiedOutput(directory, output, choice.kind) to title
        }

    // This also handles direct files saved from the playback cache, outside yt-dlp.
    internal suspend fun remuxStory(input: File, output: File) = withContext(Dispatchers.IO) {
        prepare()
        runTool(
            listOf(
                File(nativeDir, "libffmpeg.so").path,
                "-hide_banner", "-nostdin", "-v", "error", "-y",
                "-protocol_whitelist", "file", "-i", input.path,
                "-map", "0:V:0", "-map", "0:a:0?", "-c", "copy", output.path,
            ),
            instagram = true,
        ) {}
    }

    // Validate the actual output before MediaStore sees it. A successful
    // mux may still contain no audio packets, or only digital silence.
    internal suspend fun verifyStorySound(file: File, video: Boolean) = withContext(Dispatchers.IO) {
        prepare()
        val args = buildList {
            add(File(nativeDir, "libffmpeg.so").path)
            addAll(listOf("-hide_banner", "-nostdin", "-nostats", "-v", "info", "-protocol_whitelist", "file", "-i", file.path))
            if (video) addAll(listOf("-map", "0:V:0", "-c:v", "copy"))
            addAll(listOf("-map", "0:a:0?", "-af", "volumedetect", "-f", "null", "-"))
        }
        var sound = false
        val complete = withTimeoutOrNull(30_000) {
            runTool(args, instagram = true) { if (hasStorySound(it)) sound = true }
            true
        }
        if (complete == null) throw KavaError("La vérification du son a pris trop de temps.")
        if (!sound) throw KavaError(STORY_NO_SOUND)
    }

    suspend fun version(): String = probeVersion(null)

    internal suspend fun probeVersion(candidate: File?): String =
        withContext(Dispatchers.IO) {
            var version = ""
            execute(listOf("--version"), candidate) { version = it }
            version
        }

    /**
     * The two inputs were already fetched by the player/transfer cache. Never re-open their URLs.
     */
    suspend fun merge(video: File, audio: File, output: File) =
        withContext(Dispatchers.IO) {
            prepare()
            val command =
                listOf(
                    File(nativeDir, "libffmpeg.so").path,
                    "-hide_banner",
                    "-nostdin",
                    "-v",
                    "error",
                    "-y",
                    "-protocol_whitelist",
                    "file",
                    "-i",
                    video.path,
                    "-protocol_whitelist",
                    "file",
                    "-i",
                    audio.path,
                    "-map",
                    "0:v:0",
                    "-map",
                    "1:a:0",
                    "-c",
                    "copy",
                    output.path,
                )
            runTool(command) {}
        }

    suspend fun encodeAudio(input: File, output: File, choice: DownloadChoice) =
        withContext(Dispatchers.IO) {
            prepare()
            val codec = if (choice.audioExt == "mp3") "libmp3lame" else "aac"
            runTool(
                listOf(
                    File(nativeDir, "libffmpeg.so").path,
                    "-hide_banner",
                    "-nostdin",
                    "-v",
                    "error",
                    "-y",
                    "-protocol_whitelist",
                    "file",
                    "-i",
                    input.path,
                    "-map",
                    "0:a:0",
                    "-vn",
                    "-c:a",
                    codec,
                    "-b:a",
                    "${choice.quality.bitrate}k",
                    output.path,
                )
            ) {}
        }

    /** The audio packets are copied intact, including when the stream was already M4A. */
    internal suspend fun attachCover(
        input: File,
        cover: File,
        output: File,
        track: Candidate,
        videoId: String,
    ) =
        withContext(Dispatchers.IO) {
            prepare()
            val source = youTubeWatch(videoId)
            val arguments = buildList {
                add(File(nativeDir, "libffmpeg.so").path)
                addAll(listOf("-hide_banner", "-nostdin", "-v", "error", "-y"))
                for (file in listOf(input, cover)) {
                    addAll(listOf("-protocol_whitelist", "file", "-i", file.path))
                }
                addAll(listOf("-map", "0:a:0", "-map", "1:v:0", "-c", "copy", "-map_metadata", "0"))
                addAll(
                    listOf(
                        "-disposition:v:0",
                        "attached_pic",
                        "-metadata:s:v:0",
                        "comment=Cover (front)",
                    )
                )
                if (track.title.isNotBlank()) addAll(listOf("-metadata", "title=${track.title}"))
                if (track.creator.isNotBlank())
                    addAll(listOf("-metadata", "artist=${track.creator}"))
                addAll(listOf("-metadata", "purl=$source", "-metadata", "comment=$source"))
                add(output.path)
            }
            runTool(arguments) {}
        }

    private suspend fun execute(
        args: List<String>,
        candidate: File? = null,
        stdin: String? = null,
        onLine: (String) -> Unit,
    ) {
        prepare()
        val engine =
            candidate ?: (context.applicationContext as Kava).updates.activeFile() ?: bundled
        // Isolate each invocation in a new session. Cancellation includes a running
        // ffmpeg or QuickJS child, before another job can reuse the staging folder.
        val bootstrap =
            """
            import os, runpy, signal, sys
            os.setsid()
            signal.signal(signal.SIGTERM, lambda *args: os.killpg(os.getpgrp(), signal.SIGKILL))
            sys.argv = sys.argv[1:]
            runpy.run_path(sys.argv[0], run_name="__main__")
            """
                .trimIndent()
        val command =
            listOf(
                File(nativeDir, "libpython.so").path,
                "-B",
                "-u",
                "-c",
                bootstrap,
                engine.path,
                "--ignore-config",
                "--no-plugin-dirs",
                "--no-cache-dir",
                "--no-warnings",
                "--no-colors",
                "--socket-timeout",
                "20",
                "--retries",
                "2",
                "--fragment-retries",
                "3",
                "--abort-on-unavailable-fragments",
                "--js-runtimes",
                "quickjs:${File(nativeDir, "libqjs.so")}",
                "--ffmpeg-location",
                File(nativeDir, "libffmpeg.so").path,
            )
        val url = args.lastOrNull().orEmpty()
        val instagram = Links.instagramMedia(url)
        val options =
            if (Links.instagramStory(url) && "--no-playlist" !in args) listOf("--no-playlist")
            else emptyList()
        (context.applicationContext as Kava).instagram.withCookies(url) { cookies ->
            runTool(command + cookies + options + args, instagram, stdin = stdin, onLine = onLine)
        }
    }

    /** The reader only receives a complete local copy of a user-selected recording.
     * Exclude playlists and network protocols, and never pass a URL or account session. */
    internal suspend fun localMedia(
        source: File,
        probe: Boolean = false,
        before: List<String> = emptyList(),
        after: List<String> = emptyList(),
        onLine: (String) -> Unit = {},
    ) = withContext(Dispatchers.IO) {
        require(source.isFile && source.canonicalFile.parentFile == File(context.cacheDir, "playback-work").canonicalFile)
        prepare()
        val formats = "mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,mp3,ogg,flac,aac,wav,avi,flv,asf,amr,mpeg,mpegts,ac3,eac3,opus"
        val command = buildList {
            add(File(nativeDir, if (probe) "libffprobe.so" else "libffmpeg.so").path)
            addAll(listOf("-hide_banner", "-v", if (probe) "error" else "info"))
            if (!probe) addAll(listOf("-nostdin", "-nostats", "-y"))
            addAll(listOf("-protocol_whitelist", "file", "-format_whitelist", formats))
            addAll(before)
            addAll(listOf("-i", source.path))
            addAll(after)
        }
        runTool(command, allOutput = probe, onLine = onLine)
    }

    private suspend fun runTool(
        command: List<String>,
        instagram: Boolean = false,
        allOutput: Boolean = false,
        stdin: String? = null,
        onLine: (String) -> Unit,
    ) {
        val builder = ProcessBuilder(command).directory(context.cacheDir).redirectErrorStream(true)
        builder.environment().apply {
            put("LD_LIBRARY_PATH", "$pythonHome/lib:$ffmpegHome/lib:$nativeDir")
            put("SSL_CERT_FILE", "$pythonHome/etc/tls/cert.pem")
            put("PYTHONHOME", pythonHome.path)
            put("PYTHONUTF8", "1")
            put("HOME", base.path)
            put("TMPDIR", context.cacheDir.path)
            put("PATH", "${get("PATH")}:$nativeDir")
        }
        kotlin.coroutines.coroutineContext.ensureActive()
        // The surrounding IO coroutine owns the process until its streams are closed.
        suspendCancellableCoroutine<Unit> { continuation ->
            val process = builder.start()
            continuation.invokeOnCancellation { process.destroy() }
            try {
                process.outputStream.use { out ->
                    if (stdin != null) out.write(stdin.encodeToByteArray())
                }
                val tail = ArrayDeque<String>()
                process.inputStream.bufferedReader().useLines { lines ->
                    for (line in lines) {
                        if (!continuation.isActive) break
                        if (
                            allOutput || line.startsWith("KAVA_") ||
                                line.startsWith("[Parsed_volumedetect_") ||
                                line.startsWith("{") ||
                                engineTag.matches(line)
                        ) {
                            onLine(line)
                        } else if (line != "null") {
                            if (tail.size >= 8) tail.removeFirst()
                            tail.addLast(line.takeLast(700))
                        }
                    }
                }
                if (continuation.isActive) {
                    if (process.waitFor() != 0) throw engineError(tail.joinToString("\n"), instagram)
                    continuation.resume(Unit)
                }
            } catch (e: Exception) {
                if (continuation.isActive) continuation.resumeWithException(e)
            } finally {
                if (process.isAlive) {
                    process.destroy()
                    if (!process.waitFor(800, TimeUnit.MILLISECONDS)) process.destroyForcibly()
                }
            }
        }
    }
}

// FFmpeg volumedetect uses −91 dB as its floor for 16-bit silence.
internal fun hasStorySound(line: String): Boolean {
    if (!line.startsWith("[Parsed_volumedetect_")) return false
    val peak = line.substringAfter("] max_volume: ", "").substringBefore(" dB").toDoubleOrNull()
    return peak != null && peak.isFinite() && peak > -91.0 && peak <= 0.0
}

internal fun engineError(output: String, instagram: Boolean = false): KavaError {
    val lower = output.lowercase()
    val verification = "not a bot" in lower || "captcha" in lower
    val message =
        when {
            "cannot link executable" in lower && "em_aarch64" in lower &&
                "instead of em_x86_64" in lower ->
                APK_INCOMPATIBLE
            instagram && "kava_audio_unavailable_music" in lower -> STORY_MUSIC
            "kava_audio_unavailable" in lower || "unable to obtain file audio codec" in lower ->
                if (instagram) STORY_NO_SOUND else "Aucune piste audio utilisable pour cette vidéo."
            "no space left" in lower ->
                "Espace insuffisant. Libère de la place sur le téléphone et reprends le transfert."
            verification ->
                "La plateforme demande une vérification avant de donner accès au média. Réessaie plus tard."
            instagram && ("login" in lower || "log in" in lower || "sign in" in lower ||
                "cookies" in lower || "unreachable" in lower || "private video" in lower) ->
                "Instagram demande une connexion ou refuse l’accès. Vérifie que ce compte peut encore voir la vidéo."
            "private video" in lower ||
                "login" in lower ||
                "sign in" in lower ||
                "cookies" in lower ->
                "Ce site demande une connexion. Kava utilise uniquement les contenus accessibles sans compte."
            "unsupported url" in lower ->
                "Ce type de lien n’est pas reconnu. Essaie l’adresse du média."
            "requested format" in lower ->
                "Cette piste n’est plus disponible. Analyse le lien et choisis une autre qualité."
            "video unavailable" in lower ||
                "video is unavailable" in lower ||
                "no video formats" in lower ||
                "not available" in lower ->
                "Le site ne donne pas accès à cette vidéo. La cause reste incertaine. Vérifie le lien d’origine."
            "drm" in lower -> "Ce contenu est protégé."
            "http error 403" in lower ->
                "Le site a refusé le téléchargement. Réessaie avec un lien public récent."
            "http error 404" in lower -> "Le site ne trouve plus ce média."
            "http error 429" in lower ->
                "Le site limite les requêtes. Attends quelques minutes avant de réessayer."
            "timed out" in lower ||
                "unreachable" in lower ||
                "name resolution" in lower ||
                "no address" in lower ->
                "Connexion interrompue. Vérifie ton accès à Internet et réessaie."
            instagram -> "Vidéo Instagram indisponible. Une story peut avoir expiré ou ne contenir qu’une photo."
            else -> "Le moteur n’a pas pu terminer cette opération. La cause est incertaine. Réessaie ou vérifie sa version dans Réglages."
        }
    return KavaError(message, verificationRequired = verification)
}

fun Throwable.userMessage(): String =
    when {
        this is KavaError -> message.orEmpty()
        this is StreamIssue || this is StreamAccessDenied -> message.orEmpty()
        this is java.net.SocketTimeoutException ||
            this is java.net.UnknownHostException ||
            this is java.net.ConnectException ||
            this is java.net.SocketException ->
            "Le flux ne répond pas. Vérifie ta connexion et réessaie."
        message?.contains("ENOSPC") == true ->
            "Espace insuffisant. Libère de la place sur le téléphone."
        this is SecurityException ->
            "Android a retiré l’accès au fichier. Sélectionne-le à nouveau dans la bibliothèque."
        this is IOException ->
            "Impossible d’accéder au fichier. Vérifie son emplacement et l’espace disponible."
        else -> "L’opération n’a pas abouti. Réessaie."
    }
