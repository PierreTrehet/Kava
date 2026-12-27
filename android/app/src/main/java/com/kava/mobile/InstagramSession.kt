package com.kava.mobile

import android.content.Context
import android.webkit.CookieManager
import android.webkit.WebStorage
import androidx.core.content.edit
import java.io.File
import java.nio.file.Files
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

internal const val INSTAGRAM = "https://www.instagram.com/"
private val allowed = setOf("sessionid", "csrftoken", "ds_user_id", "mid", "ig_did", "rur")

// Only Instagram's own WebView session. Never accept a cookie string from a shared intent.
internal fun instagramJar(header: String): String? {
    val values = header.split(';').mapNotNull { raw ->
        val name = raw.trimStart().substringBefore('=')
        val value = raw.substringAfter('=', "")
        if (name !in allowed || value.isEmpty() || value.length > 4096 ||
            value.any { it.code !in 33..126 }) null
        else name to value
    }.toMap()
    if ("sessionid" !in values) return null
    return buildString {
        appendLine("# Netscape HTTP Cookie File")
        for ((name, value) in values)
            appendLine(".instagram.com\tTRUE\t/\tTRUE\t0\t$name\t$value")
    }
}

internal class InstagramSession(context: Context) {
    private val prefs = context.getSharedPreferences("instagram", Context.MODE_PRIVATE)
    private val directory = File(context.noBackupFilesDir, "instagram-jobs")
    private val assets = context.assets

    fun cleanup() {
        // Discard any private job files left by a process kill.
        directory.listFiles()?.filter { it.name.startsWith("job-") }?.forEach { it.deleteRecursively() }
    }

    private fun current() = runCatching {
        instagramJar(CookieManager.getInstance().getCookie(INSTAGRAM).orEmpty())
    }.getOrNull()

    fun connected() = prefs.getBoolean("enabled", false) && current() != null

    // Remember the opt-in before opening Instagram. If Android stops the process
    // just after sign-in, a valid WebView session can still be used next time.
    // The cookie and its expiry stay under WebView's control.
    fun beginLogin() {
        if (!prefs.getBoolean("enabled", false)) prefs.edit(commit = true) { putBoolean("enabled", true) }
    }

    fun confirm(): Boolean {
        if (current() == null) return false
        CookieManager.getInstance().flush()
        beginLogin()
        return true
    }

    fun forget() {
        prefs.edit(commit = true) { clear() }
        // Keep the independent YouTube player intact.
        runCatching {
            val manager = CookieManager.getInstance()
            for (origin in listOf(INSTAGRAM, "https://instagram.com/")) {
                val names = manager.getCookie(origin).orEmpty().split(';')
                    .map { it.trim().substringBefore('=') }.toSet() + allowed
                for (name in names.filter { it.matches(Regex("[A-Za-z0-9_-]+")) }) {
                    val expiry = "$name=; Path=/; Max-Age=0; Secure; HttpOnly"
                    manager.setCookie(origin, expiry)
                    manager.setCookie(origin, "$expiry; Domain=.instagram.com")
                }
                WebStorage.getInstance().deleteOrigin(origin.trimEnd('/'))
            }
            manager.flush()
        }
    }

    suspend fun <T> withCookies(url: String, run: suspend (List<String>) -> T): T {
        if (!Links.instagramMedia(url) || !prefs.getBoolean("enabled", false)) return run(emptyList())
        val jar = withContext(Dispatchers.Main) { current() } ?: return run(emptyList())
        directory.mkdirs()
        val job = Files.createTempDirectory(directory.toPath(), "job-").toFile()
        try {
            val file = File(job, "session.txt")
            file.writeText(jar)
            val args = mutableListOf("--cookies", file.path)
            if (Links.instagramStory(url) ||
                (Links.instagramCollection(url) && !Links.instagramHighlight(url))) {
                // Engine starts with --no-plugin-dirs. Only this APK asset is allowed,
                // in a new private directory for this invocation.
                val plugins = File(job, "plugins")
                val extractor = File(plugins, "kava/yt_dlp_plugins/extractor/kava_stories.py")
                check(extractor.parentFile?.mkdirs() == true)
                assets.open("kava_stories.py").use { source ->
                    extractor.outputStream().use { source.copyTo(it) }
                }
                args += listOf("--plugin-dirs", plugins.path, "--use-extractors", "kava:instagram:story")
            }
            return run(args)
        } finally {
            job.deleteRecursively()
        }
    }
}
