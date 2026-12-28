@file:androidx.annotation.OptIn(androidx.media3.common.util.UnstableApi::class)

package com.kava.mobile

import android.os.BatteryManager
import android.os.Bundle
import android.os.Debug
import androidx.core.content.FileProvider
import androidx.media3.common.Player
import androidx.media3.exoplayer.ExoPlayer
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import java.io.RandomAccessFile
import java.util.UUID
import kotlin.math.abs
import kotlin.math.log10
import kotlinx.coroutines.*
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test

/** Generated PCM at two reference levels, never played aloud, then a silent two-part album. */
class AudioBalanceDeviceTest {
    private val lab = InstrumentationRegistry.getInstrumentation()
    private val app = lab.targetContext.applicationContext as Kava

    private fun report(message: String) =
        lab.sendStatus(0, Bundle().apply { putString("stream", "\nKAVA_AUDIO $message\n") })

    private suspend fun exercise(
        amplitudes: List<Int>,
        block: suspend (List<Media>, ExoPlayer) -> Unit,
    ) {
        assumeTrue(
            BuildConfig.DEBUG &&
                InstrumentationRegistry.getArguments().getString("kavaLevels") == "yes"
        )
        val directory = File(app.cacheDir, "shared-clips").apply { mkdirs() }
        val album = UUID.randomUUID().toString()
        val files =
            amplitudes.map { amplitude ->
                val file = File.createTempFile("test-", ".wav", directory)
                file.silentWav(2)
                if (amplitude != 0) {
                    val signal = ByteArray(16_000 * 2 * 2)
                    for (sample in 0 until signal.size / 2) {
                        val value = if ((sample / 12) % 2 == 0) amplitude else -amplitude
                        signal[sample * 2] = value.toByte()
                        signal[sample * 2 + 1] = (value shr 8).toByte()
                    }
                    RandomAccessFile(file, "rw").use {
                        it.seek(44)
                        it.write(signal)
                    }
                }
                file
            }
        val rows =
            files.mapIndexed { index, file ->
                val uri = FileProvider.getUriForFile(app, app.packageName + ".clips", file)
                Media(
                    title = "Référence $index",
                    url = "",
                    imported = true,
                    hidden = true,
                    album = album,
                    uri = uri.toString(),
                    size = file.length(),
                    phase = Phase.READY,
                    kind = Kind.AUDIO,
                    category = PlaybackCategory.MUSIC.label,
                    fileName = file.name,
                    seconds = 2,
                )
            }
        val control = app.listening
        val previousBalance = control.balance.value
        val previousFade = control.fade.value
        val before = files.map { it.inputStream().use { input -> input.digestBytes() } }
        try {
            app.catalog.insert(rows)
            withContext(Dispatchers.Main) {
                val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
                val decoder = ExoPlayer.Builder(app).build()
                val automation = PlaybackAutomation(app, decoder, decoder, scope)
                try {
                    block(rows, decoder)
                } finally {
                    scope.cancel()
                    automation.release()
                    decoder.release()
                    control.balance.value = previousBalance
                    control.fade.value = previousFade
                }
            }
            assertEquals(
                before,
                files.map { it.inputStream().use { input -> input.digestBytes() } },
            )
        } finally {
            rows.forEach { app.catalog.forget(it.id) }
            files.forEach { it.delete() }
        }
    }

    @Test
    fun trackLevelsConvergeAndAlbumKeepsRelativeDynamics() = runBlocking {
        exercise(listOf(5000, 19000)) { rows, decoder ->
            val raw = rows.map { requireNotNull(app.inspectRecording(it, measure = true).mean) }
            app.listening.balance.value = Balance.TRACK
            decoder.setMediaItems(rows.map { it.asPlayerItem() })
            decoder.prepare()
            assertFalse(decoder.playWhenReady)
            val balanced =
                rows.indices.map { i ->
                    decoder.seekTo(i, 0)
                    withTimeout(5000) {
                        while (
                            decoder.playbackState != Player.STATE_READY ||
                                abs(20 * log10(decoder.volume.toDouble()) + raw[i] + 19) > .15
                        ) delay(20)
                    }
                    assertFalse(decoder.playWhenReady)
                    raw[i] + 20 * log10(decoder.volume.toDouble())
                }
            val original = abs(raw.first() - raw.last())
            val corrected = abs(balanced.first() - balanced.last())
            assertTrue(original > 10)
            assertTrue(corrected < .25)
            app.listening.balance.value = Balance.ALBUM
            val dao = app.database.playback()
            val album =
                requireNotNull(dao.metadata(rows.first().id))
                    .level()
                    .withAlbum(
                        rows.map { requireNotNull(dao.metadata(it.id)).level() to it.seconds }
                    )
            val target = album.gain(true)
            for (i in rows.indices) {
                decoder.seekTo(i, 0)
                withTimeout(5000) {
                    while (
                        decoder.playbackState != Player.STATE_READY ||
                            abs(20 * log10(decoder.volume.toDouble()) - target) > .15
                    ) delay(20)
                }
            }
            app.listening.balance.value = Balance.OFF
            withTimeout(3000) { while (decoder.volume != 1f) delay(20) }
            report("rmsDifferenceDb=$original adjustedDifferenceDb=$corrected albumGainDb=$target")
        }
    }

    @Test
    fun silentAlbumUsesOneClockWithNoBufferingAtTheJoin() = runBlocking {
        exercise(listOf(0, 0)) { rows, decoder ->
            val battery = app.getSystemService(BatteryManager::class.java)
            fun charge() = battery.getIntProperty(BatteryManager.BATTERY_PROPERTY_CHARGE_COUNTER)
            val startPss = Debug.getPss()
            val initialCharge = charge()
            var buffering = 0
            var began = false
            var distinct = false
            var lowest = 1f
            app.listening.fade.value = 2
            app.listening.balance.value = Balance.OFF
            decoder.addListener(
                object : Player.Listener {
                    override fun onPlaybackStateChanged(playbackState: Int) {
                        if (began && playbackState == Player.STATE_BUFFERING) buffering++
                    }

                    override fun onIsPlayingChanged(isPlaying: Boolean) {
                        if (isPlaying) began = true
                    }
                }
            )
            decoder.setMediaItems(rows.map { it.asPlayerItem() })
            decoder.prepare()
            decoder.play()
            var midPss = startPss
            withTimeout(10_000) {
                while (decoder.playbackState != Player.STATE_ENDED) {
                    decoder.playerError?.let { throw it }
                    if (!distinct && decoder.currentMediaItemIndex == 1) {
                        distinct = true
                        midPss = Debug.getPss()
                    }
                    lowest = minOf(lowest, decoder.volume)
                    delay(25)
                }
            }
            assertTrue(began && distinct)
            assertEquals(0, buffering)
            assertEquals(1f, lowest, .01f)
            report(
                "rebuffer=$buffering pssKiB=$startPss/$midPss/" +
                    Debug.getPss() +
                    " emulatorChargeUah=$initialCharge/" +
                    charge()
            )
        }
    }
}
