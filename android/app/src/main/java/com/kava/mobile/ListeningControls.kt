package com.kava.mobile

import android.content.Context
import androidx.core.content.edit
import androidx.media3.common.MediaItem
import kotlinx.coroutines.flow.MutableStateFlow

internal const val CATEGORY_KEY = "com.kava.category"
internal const val SERIES_KEY = "com.kava.series"

internal val Media.series: String
    get() {
        val description = album.ifBlank { folder }.ifBlank { creator }.ifBlank { source }
        return if (description.isBlank()) "default"
        else description.searchKey().hashCode().toString()
    }

internal val MediaItem.listeningCategory: PlaybackCategory
    get() =
        PlaybackCategory.entries.getOrNull(mediaMetadata.extras?.getInt(CATEGORY_KEY, -1) ?: -1)
            ?: PlaybackCategory.MUSIC

internal data class LanguageChoice(
    val audio: String? = null,
    val text: String? = null,
    val off: Boolean = false,
)

/** Optional settings are kept separately from a transient timer, loop and playback position. */
internal class ListeningControls(app: Kava) {
    private val prefs = app.getSharedPreferences("playback-controls", Context.MODE_PRIVATE)

    private fun readProfile(type: PlaybackCategory) =
        PlaybackProfile(
            speed = prefs.getFloat("speed_$type", 1f).coerceIn(.5f, 2f),
            back = prefs.getInt("back_$type", 10).coerceIn(1, 120),
            forward = prefs.getInt("forward_$type", 10).coerceIn(1, 120),
            rewind = prefs.getBoolean("rewind_$type", false),
        )

    val profiles = MutableStateFlow(PlaybackCategory.entries.associateWith(::readProfile))
    val timer = MutableStateFlow<StopPlan?>(null)
    val loop = MutableStateFlow<Segment?>(null)
    val startPoint = MutableStateFlow<Pair<String, Long>?>(null)
    val balance =
        MutableStateFlow(
            Balance.entries.firstOrNull { it.name == prefs.getString("gain", null) } ?: Balance.OFF
        )
    val fade = MutableStateFlow(prefs.getInt("fade", 0).coerceIn(0, 8))
    val gestures = MutableStateFlow(prefs.getBoolean("gestures", true))
    val pip = MutableStateFlow(prefs.getBoolean("pip", false))
    val searchText = MutableStateFlow(prefs.getBoolean("searchText", false))
    val gainStatus = MutableStateFlow("")

    fun configure(type: PlaybackCategory, profile: PlaybackProfile) {
        profiles.value = profiles.value + (type to profile)
        prefs.edit {
            putFloat("speed_$type", profile.speed)
            putInt("back_$type", profile.back)
            putInt("forward_$type", profile.forward)
            putBoolean("rewind_$type", profile.rewind)
        }
    }

    fun setBalance(value: Balance) {
        balance.value = value
        prefs.edit { putString("gain", value.name) }
    }

    fun setFade(value: Int) {
        fade.value = value
        prefs.edit { putInt("fade", value) }
    }

    fun setGestures(value: Boolean) {
        gestures.value = value
        prefs.edit { putBoolean("gestures", value) }
    }

    fun setPip(value: Boolean) {
        pip.value = value
        prefs.edit { putBoolean("pip", value) }
    }

    fun setSearch(value: Boolean) {
        searchText.value = value
        prefs.edit { putBoolean("searchText", value) }
    }

    fun languages(key: String) =
        LanguageChoice(
            prefs.getString("audio_$key", null),
            prefs.getString("text_$key", null),
            prefs.getBoolean("off_$key", false),
        )

    fun saveLanguage(key: String, audio: Boolean, lang: String?, off: Boolean = false) {
        prefs.edit {
            if (audio) putString("audio_$key", lang)
            else {
                putString("text_$key", lang)
                putBoolean("off_$key", off)
            }
        }
    }

    fun changeTrack(id: String?) {
        if (id == null || loop.value?.media != id) loop.value = null
        if (id == null || startPoint.value?.first != id) startPoint.value = null
        if (id == null || timer.value?.media?.let { it != id } == true) timer.value = null
    }
}
