package com.kava.mobile

import android.app.Application
import androidx.core.content.edit
import androidx.room.Room
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch

class Kava : Application() {
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    val database by lazy { Room.databaseBuilder(this, KavaDatabase::class.java, "kava.db").build() }
    val catalog
        get() = database.catalog()

    internal val instagram by lazy { InstagramSession(this) }
    val engine by lazy { Engine(this) }
    val updates by lazy { EngineUpdates(this) }
    val files by lazy { MediaFiles(this) }
    internal val backups by lazy { LibraryBackups(this) }
    val transfers by lazy { Transfers(this) }
    val streams by lazy { Streams(this) }
    val recovered by lazy { scope.async { files.recover() } }

    override fun onCreate() {
        super.onCreate()
        instagram.cleanup()
        scope.launch { updates.cleanPreviousVersions() }
        recovered.start()
        backups.start()
    }

    private val prefs by lazy { getSharedPreferences("preferences", MODE_PRIVATE) }
    val options by lazy {
        MutableStateFlow(
            Options(
                Kind.entries.find { it.name == prefs.getString("kind", "") } ?: Kind.VIDEO,
                Quality.entries.find { it.name == prefs.getString("quality", "") }
                    ?: Quality.MEDIUM,
                if (prefs.getString("audioExt", "") == "m4a") "m4a" else "mp3",
                prefs.getString("folder", "").orEmpty(),
                prefs.getBoolean("unmetered", false),
                prefs.getBoolean("grid", true),
            )
        )
    }

    fun configure(value: Options) {
        prefs.edit {
            putString("kind", value.kind.name)
            putString("quality", value.quality.name)
            putString("audioExt", value.audioExt)
            putString("folder", value.folder)
            putBoolean("unmetered", value.unmetered)
            putBoolean("grid", value.grid)
        }
        val folderChanged = options.value.folder != value.folder
        options.value = value
        if (folderChanged) backups.changed()
    }
}

data class Options(
    val kind: Kind,
    val quality: Quality,
    val audioExt: String,
    val folder: String,
    val unmetered: Boolean,
    val grid: Boolean,
) {
    fun choice() = DownloadChoice(kind, quality, audioExt)
}
