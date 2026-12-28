package com.kava.mobile

import android.net.Uri
import android.provider.OpenableColumns
import androidx.core.net.toUri
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withContext

private const val INVALID_TEXT = "Choisis un fichier SRT ou VTT lisible en UTF-8."
private const val CHANGED_TEXT = "La piste de sous-titres a changé. Sélectionne-la à nouveau."

private fun captionFile(name: String) =
    name.substringAfterLast('.', "").lowercase() in setOf("srt", "vtt")

private fun webVttResource(entries: List<Caption>, offset: Long): CastResource {
    val encoded = castVtt(entries, offset).toByteArray()
    if (encoded.size > MAX_ARCHIVE_BYTES) throw KavaError("Sous-titres trop volumineux.")
    return CastResource(encoded.size.toLong(), "text/vtt") { start, end ->
        encoded.inputStream(start.toInt(), (end - start + 1).toInt())
    }
}

internal sealed class CastCaptions(val mediaId: String, val language: String) {
    /** Retain the existing, user-activated local track only while it is still selected. */
    class Library(val settings: PersonalCaptions) :
        CastCaptions(settings.mediaId, settings.language)

    /**
     * A streamed PC video has no local library row. Keep only the parsed text for this version.
     * Neither the URI of the chosen document nor its file name survives the picker.
     */
    class Session
    private constructor(
        item: Media,
        language: String,
        val count: Int,
        private val text: CastResource,
    ) : CastCaptions(item.id, language) {
        private val version = item.uri

        fun forMedia(item: Media): CastResource? =
            text.takeIf {
                item.id == mediaId && item.uri == version && CastDirectSelection.supports(item)
            }

        companion object {
            fun parse(item: Media, name: String, content: String): Session {
                if (!CastDirectSelection.supports(item) || !captionFile(name))
                    throw KavaError(INVALID_TEXT)
                val entries = parseCaptions(content)
                return Session(
                    item,
                    sidecarLanguage(name),
                    entries.size,
                    webVttResource(entries, 0),
                )
            }
        }
    }
}

internal suspend fun Kava.readCastCaptions(item: Media, uri: Uri): CastCaptions.Session =
    withContext(Dispatchers.IO) {
        if (uri.scheme != "content" || !CastDirectSelection.supports(item))
            throw KavaError(INVALID_TEXT)
        val name =
            contentResolver
                .query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)
                ?.use { if (it.moveToFirst()) it.getString(0) else null }
                ?: throw KavaError(INVALID_TEXT)
        if (!captionFile(name)) throw KavaError(INVALID_TEXT)
        CastCaptions.Session.parse(
            item,
            name,
            readLocalText(this@readCastCaptions, uri, MAX_ARCHIVE_BYTES),
        )
    }

internal suspend fun Kava.castSubtitles(choice: CastCaptions, item: Media): CastResource? {
    if (choice.mediaId != item.id) return null
    return when (choice) {
        is CastCaptions.Session -> choice.forMedia(item) ?: throw KavaError(CHANGED_TEXT)
        is CastCaptions.Library -> {
            val data = choice.settings
            val selected = database.playback().captions(data.mediaId).first()
            if (!data.active || selected != data || data.uri.toUri().scheme != "content")
                throw KavaError(CHANGED_TEXT)
            val text = readLocalText(this, data.uri.toUri(), MAX_ARCHIVE_BYTES)
            webVttResource(parseCaptions(text), data.offset)
        }
    }
}
