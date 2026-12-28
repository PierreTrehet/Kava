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
    internal val subscriptions by lazy { Subscriptions(this) }
    val streams by lazy { Streams(this) }
    val recovered by lazy { scope.async { files.recover() } }

    override fun onCreate() {
        super.onCreate()
        instagram.cleanup()
        scope.launch { updates.cleanPreviousVersions() }
        recovered.start()
        backups.start()
        home.start()
        scope.launch { recovered.await(); transfers.scheduleIfNeeded(); subscriptions.schedule() }
    }

    private val prefs by lazy { getSharedPreferences("preferences", MODE_PRIVATE) }
    internal val profiles by lazy {
        MutableStateFlow(transferProfiles(prefs.getString("profiles", "[]").orEmpty()))
    }
    internal fun setProfiles(values: List<TransferProfile>) {
        prefs.edit { putString("profiles", encodeProfiles(values)) }
        profiles.value = values
    }

    val discreet = MutableStateFlow(false)
    internal val memory by lazy { SessionMemory(this) }
    internal val listening by lazy { ListeningControls(this) }
    internal val cast by lazy { CastOutput(this) }
    internal val home by lazy { WidgetHome(this) }
    internal val nearby by lazy { Nearby(this) }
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
                TransferWindow(prefs.getInt("start", 0), prefs.getInt("end", 0), prefs.getBoolean("charge", false)),
                Landing.entries.firstOrNull { it.name == prefs.getString("landing", "") } ?: Landing.TRANSFERS,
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
            putString("landing", value.landing.name)
            putBoolean("charge", value.window.charging)
            putInt("start", value.window.start)
            putInt("end", value.window.end)
        }
        val folderChanged = options.value.folder != value.folder
        val scheduleChanged = options.value.window != value.window || options.value.unmetered != value.unmetered
        options.value = value
        if (scheduleChanged) scope.launch { transfers.recheck(); subscriptions.schedule() }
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
    val window: TransferWindow = TransferWindow(),
    val landing: Landing = Landing.TRANSFERS,
) {
    fun choice() = DownloadChoice(kind, quality, audioExt)
}
