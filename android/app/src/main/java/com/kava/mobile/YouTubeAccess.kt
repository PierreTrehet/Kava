package com.kava.mobile

import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONObject

// UI-only. The stream refresh path must always ask the extractor for a fresh URL.
internal class RecentYouTube(private val elapsed: () -> Long) {
    private var entry: Preview? = null
    private var validUntil = 0L

    fun store(url: String, preview: Preview) {
        val id = Links.youTubeId(url) ?: return
        if (
            preview.playlist ||
                preview.items.size != 1 ||
                Links.youTubeId(preview.items.single().url) != id ||
                preview.tracks.none { it.stream != null }
        )
            return
        entry = preview
        validUntil = elapsed() + LIFETIME
    }

    fun find(url: String): Preview? {
        val saved = entry ?: return null
        if (elapsed() >= validUntil) {
            clear()
            return null
        }
        val id = Links.youTubeId(url) ?: return null
        val item = saved.items.single()
        return if (Links.youTubeId(item.url) == id) saved.copy(items = listOf(item.copy(url = url)))
        else null
    }

    fun clear() {
        entry = null
    }

    companion object {
        const val LIFETIME = 180_000L
    }
}

/** Public metadata only. Never use the provider's HTML, scripts or a URL from its reply. */
internal data class YouTubeInfo(val title: String, val author: String)

internal fun youTubeInfo(data: JSONObject): YouTubeInfo? {
    if (data.optString("provider_name") != "YouTube" || data.optString("type") != "video")
        return null
    val title = data.optString("title").trim().take(400)
    if (title.isEmpty() || data.isNull("title")) return null
    return YouTubeInfo(title, data.optString("author_name").trim().take(200))
}

internal fun youTubeWatch(id: String): String {
    require(Links.videoId.matches(id))
    return "https://www.youtube.com/watch?v=$id"
}

internal suspend fun publicYouTubeInfo(id: String, client: OkHttpClient): YouTubeInfo? =
    withContext(Dispatchers.IO) {
        val url =
            "https://www.youtube.com/oembed"
                .toHttpUrl()
                .newBuilder()
                .addQueryParameter("url", youTubeWatch(id))
                .addQueryParameter("format", "json")
                .build()
        val call = client.newCall(Request.Builder().url(url).build())
        call.timeout().timeout(4, TimeUnit.SECONDS)
        try {
            call.execute().use { response ->
                if (!response.isSuccessful) return@withContext null
                val input = response.body?.source() ?: return@withContext null
                if (input.request(32_769L)) return@withContext null
                youTubeInfo(JSONObject(input.readUtf8()))
            }
        } catch (_: java.io.IOException) {
            null
        } catch (_: org.json.JSONException) {
            null
        }
    }
