package com.kava.mobile

import android.content.pm.PackageManager
import android.os.Build
import androidx.core.content.FileProvider
import androidx.room.withTransaction
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assume.assumeTrue
import org.junit.Test

/** Leaves synthetic data in an empty, disposable Android Automotive OS emulator only. */
class AutomotiveFixtureTest {
    @Test
    fun seedAudioOnlyCatalog() = runBlocking {
        val app = InstrumentationRegistry.getInstrumentation().targetContext.applicationContext as Kava
        assumeTrue(
            BuildConfig.DEBUG &&
                app.packageName == "com.kava.mobile.debug" &&
                Build.HARDWARE == "ranchu" &&
                app.packageManager.hasSystemFeature(PackageManager.FEATURE_AUTOMOTIVE) &&
                InstrumentationRegistry.getArguments().getString("kavaCar") == "empty-emulator"
        )
        val list = Playlist(id = "qa-car-route", name = "Sur la route", manualOrder = true)
        val folder = File(app.cacheDir, "shared-clips").apply { mkdirs() }
        val first = "Les sentiers du littoral"
        val second = "La forêt à l’aube"
        val ids = listOf("qa-car-1", "qa-car-2", "qa-car-video", "qa-car-link")
        val rows = app.catalog.allMedia()
        val lists = app.catalog.allPlaylists()
        if (rows.isEmpty() && lists.isEmpty()) {
            fun silent(index: Int, title: String, seconds: Int, position: Long = 0): Media {
                val file = File.createTempFile("qa-car-", ".wav", folder)
                file.silentWav(seconds)
                return Media(
                    id = ids[index],
                    url = "",
                    title = title,
                    artist = "Carnets de voyage",
                    seconds = seconds.toLong(),
                    kind = Kind.AUDIO,
                    phase = Phase.READY,
                    imported = true,
                    fileName = file.name,
                    size = file.length(),
                    uri = FileProvider.getUriForFile(app, app.packageName + ".clips", file).toString(),
                    favorite = true,
                    position = position,
                    lastPlayed = if (position == 0L) 0 else 1L,
                )
            }
            val audio = silent(0, first, 720, 42_000)
            val media = listOf(
                audio,
                silent(1, second, 90),
                audio.copy(id = ids[2], title = "Vidéo exclue", kind = Kind.VIDEO, uri = "content://invalid/video"),
                audio.copy(id = ids[3], title = "Lien exclu", savedLink = true, uri = null, url = "https://example.invalid/audio"),
            )
            app.database.withTransaction {
                app.catalog.insert(media)
                app.catalog.create(list)
                app.catalog.addMembers(media.mapIndexed { i, entry -> Member(list.id, entry.id, i.toLong()) })
            }
        } else {
            assertEquals(ids.toSet(), rows.map { it.id }.toSet())
            assertEquals(listOf(list.id), lists.map { it.id })
            val spoken = rows.single { it.id == ids[0] && it.title == first }
            app.catalog.update(spoken.copy(position = 42_000, finished = false, resumeHidden = false))
        }
        val catalog = app.carCatalog()
        assertEquals(setOf(first, second), catalog.children(CarCatalog.FAVORITES).map { it.title }.toSet())
        assertEquals(listOf(first), catalog.children(CarCatalog.RESUME).map { it.title })
        val playlist = catalog.children(CarCatalog.PLAYLISTS).single()
        assertEquals(list.name, playlist.title)
        assertEquals(listOf(first, second), catalog.children(playlist.id).map { it.title })
    }
}
