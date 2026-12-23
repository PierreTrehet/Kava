package com.kava.mobile

import android.content.Context
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import java.util.UUID
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test

class UpdateDeviceTest {
    private val app =
        InstrumentationRegistry.getInstrumentation().targetContext.applicationContext as Kava

    @Test
    fun optionalSignedReleaseUpgradeAndRecovery() = runBlocking {
        assumeTrue(
            "Opt in to GitHub release check",
            InstrumentationRegistry.getArguments().getString("kavaUpdate") == "yes",
        )
        val name = "engine-test-${UUID.randomUUID()}"
        val floor = "2025.01.01"
        val test = EngineUpdates(app, floor, name)
        try {
            assertNull(test.activeFile())
            test.check(manual = false)
            val state = test.status.value
            assertTrue(state.message, newerEngine(state.version, floor))
            val file = requireNotNull(test.activeFile())
            assertEquals(state.version, app.engine.probeVersion(file))
            val next = EngineUpdates(app, floor, name)
            assertEquals(file, next.activeFile())
            next.check(manual = false)
            assertEquals(state.checked, next.status.value.checked)
            // Simulate damage after installation. The bad file must never be handed to Python.
            assertTrue(file.setWritable(true))
            file.appendText("damaged")
            assertNull(next.activeFile())
            assertEquals(floor, next.status.value.version)
            assertEquals(
                BuildConfig.ENGINE_VERSION,
                app.engine.probeVersion(
                    File(app.noBackupFilesDir, "engine/yt-dlp-${BuildConfig.ENGINE_VERSION}")
                ),
            )
        } finally {
            app.getSharedPreferences(name, Context.MODE_PRIVATE).edit().clear().commit()
            app.deleteSharedPreferences(name)
            File(app.noBackupFilesDir, name).deleteRecursively()
        }
    }
}
