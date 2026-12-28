@file:androidx.annotation.OptIn(androidx.media3.common.util.UnstableApi::class)

package com.kava.mobile

import android.app.Application
import android.net.Network
import android.os.Looper
import android.os.PowerManager
import androidx.compose.runtime.Applier
import androidx.compose.runtime.Composition
import androidx.compose.runtime.Recomposer
import androidx.compose.runtime.mutableStateMapOf
import androidx.media3.common.MediaItem
import androidx.media3.common.Player
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.session.MediaController
import com.google.android.gms.cast.CastStatusCodes
import com.google.android.gms.cast.MediaInfo
import com.google.android.gms.cast.MediaLoadRequestData
import com.google.android.gms.cast.MediaMetadata
import com.google.android.gms.cast.MediaSeekOptions
import com.google.android.gms.cast.MediaStatus
import com.google.android.gms.cast.framework.CastContext
import com.google.android.gms.cast.framework.CastReasonCodes
import com.google.android.gms.cast.framework.CastSession
import com.google.android.gms.cast.framework.media.RemoteMediaClient
import com.google.android.gms.cast.framework.media.RemoteMediaClient.MediaChannelResult
import com.google.android.gms.common.api.PendingResult
import com.google.android.gms.common.api.ResultCallback
import com.google.android.gms.common.api.Status
import java.io.File
import java.net.InetAddress
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.MutableStateFlow
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.mockito.Mockito
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows
import org.robolectric.annotation.Config

/**
 * Real Media3 queue and player with a simulated receiver. All network fixtures bind only to
 * loopback.
 */
@RunWith(RobolectricTestRunner::class)
@Config(application = Application::class, sdk = [35], manifest = Config.NONE)
class CastSimulationTest {
    private fun <T> stub(value: T) = Mockito.`when`(value)

    private inline fun <reified T> mock() = Mockito.mock(T::class.java)

    private val context: Application = RuntimeEnvironment.getApplication()
    private val loop = InetAddress.getByName("127.0.0.1")
    private val files =
        List(3) {
            File.createTempFile("synthetic", ".mp3").apply {
                writeBytes(ByteArray(1024) { it.toByte() })
            }
        }
    private val media =
        files.mapIndexed { index, file ->
            Media(
                id = "f" + index,
                url = "",
                title = "Piste " + index,
                uri = file.toURI().toString(),
                kind = Kind.AUDIO,
                fileName = file.name,
                size = file.length(),
                phase = Phase.READY,
                seconds = 60L,
            )
        }
    private val app: Kava = mock()
    private val output = CastOutput(app)
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private lateinit var decoder: ExoPlayer
    private lateinit var player: CastPlayer
    private lateinit var controller: PrivateSessionPlayer
    private lateinit var session: CastSession
    private var receiver: RemoteMediaClient.Callback? = null
    private var position = 0L
    private var phase = MediaStatus.PLAYER_STATE_IDLE
    private var reason = MediaStatus.IDLE_REASON_NONE
    private val requests = mutableListOf<MediaLoadRequestData>()
    private val commands = mutableListOf<String>()
    private val notices = mutableListOf<String>()
    private var noInfo = false
    private var noStatus = false
    private var differentInfo: MediaInfo? = null
    private var pendingStop: ResultCallback<MediaChannelResult>? = null
    private var pendingLoad: ResultCallback<MediaChannelResult>? = null
    private var holdLoad = false
    private var bufferOnPause = false
    private val result: MediaChannelResult = mock()
    private val timer = MutableStateFlow<StopPlan?>(null)
    private val segment = MutableStateFlow<Segment?>(null)

    @Suppress("UNCHECKED_CAST")
    private fun pending(action: String): PendingResult<MediaChannelResult> =
        Mockito.mock(PendingResult::class.java) { invocation ->
            if (invocation.method.name == "setResultCallback") {
                val callback = invocation.getArgument<ResultCallback<MediaChannelResult>>(0)
                when {
                    action == "stop" -> pendingStop = callback
                    action == "load" && holdLoad -> pendingLoad = callback
                    action == "load" && failDirectLoad -> {
                        failDirectLoad = false
                        callback.onResult(stopResult)
                    }
                    else -> callback.onResult(result)
                }
                null
            } else Mockito.RETURNS_DEFAULTS.answer(invocation)
        } as PendingResult<MediaChannelResult>

    @Before
    fun init() {
        val streams: Streams = mock()
        val catalog: Catalog = mock()
        val controls: ListeningControls = mock()
        stub(app.streams).thenReturn(streams)
        stub(streams.sessions).thenReturn(mutableStateMapOf<String, StreamSession>())
        stub(app.catalog).thenReturn(catalog)
        stub(app.discreet).thenReturn(MutableStateFlow(false))
        stub(app.cast).thenReturn(output)
        stub(app.scope).thenReturn(scope)
        stub(app.listening).thenReturn(controls)
        stub(controls.timer).thenReturn(timer)
        stub(controls.loop).thenReturn(segment)
        stub(app.dataDir).thenReturn(context.dataDir)
        stub(app.getSystemService(PowerManager::class.java))
            .thenReturn(context.getSystemService(PowerManager::class.java))
        runBlocking { for (m in media) stub(catalog.get(m.id)).thenReturn(m) }
        stub(result.status).thenReturn(Status.RESULT_SUCCESS)
        val status =
            Mockito.mock(MediaStatus::class.java) { call ->
                when (call.method.name) {
                    "getPlayerState" -> phase
                    "getIdleReason" -> reason
                    "getPlaybackRate" -> 1.0
                    else -> Mockito.RETURNS_DEFAULTS.answer(call)
                }
            }
        val client =
            Mockito.mock(RemoteMediaClient::class.java) { call ->
                if (call.method.name in setOf("play", "pause", "stop", "seek", "setPlaybackRate"))
                    commands.add(call.method.name)
                when (call.method.name) {
                    "registerCallback" -> {
                        receiver = call.getArgument<RemoteMediaClient.Callback>(0)
                        null
                    }
                    "unregisterCallback" -> {
                        receiver = null
                        null
                    }
                    "getMediaInfo" ->
                        if (noInfo) null else differentInfo ?: requests.lastOrNull()?.mediaInfo
                    "getMediaStatus" -> if (noStatus) null else status
                    "getStreamDuration" -> 60_000L
                    "getApproximateStreamPosition" -> position
                    "load" -> {
                        assertFalse(
                            "Local decoder must be silent before LOAD",
                            decoder.playWhenReady,
                        )
                        val request = call.getArgument<MediaLoadRequestData>(0)
                        requests.add(request)
                        position = request.currentTime
                        phase =
                            if (request.autoplay == true) MediaStatus.PLAYER_STATE_PLAYING
                            else MediaStatus.PLAYER_STATE_PAUSED
                        reason = MediaStatus.IDLE_REASON_NONE
                        pending("load")
                    }
                    "play" -> {
                        phase = MediaStatus.PLAYER_STATE_PLAYING
                        pending("play")
                    }
                    "pause" -> {
                        if (!bufferOnPause) phase = MediaStatus.PLAYER_STATE_PAUSED
                        pending("pause")
                    }
                    "stop" -> {
                        phase = MediaStatus.PLAYER_STATE_IDLE
                        pending("stop")
                    }
                    "seek" -> {
                        position = call.getArgument<MediaSeekOptions>(0).position
                        pending("seek")
                    }
                    else -> Mockito.RETURNS_DEFAULTS.answer(call)
                }
            }
        session = mock()
        stub(session.isConnected).thenReturn(true)
        stub(session.remoteMediaClient).thenReturn(client)
        stub(session.volume).thenReturn(.5)
        decoder = ExoPlayer.Builder(context).build()
        player = CastPlayer(app, decoder, scope)
        controller = PrivateSessionPlayer(player)
        controller.setMediaItems(
            media.map { MediaItem.Builder().setMediaId(it.id).setUri(it.uri).build() },
            0,
            12_000L,
        )
        controller.playWhenReady = true
    }

    // The simulated receiver bypasses MediaRouter discovery and the Wi-Fi selector.
    private fun connect() {
        CastOutput::class
            .java
            .getDeclaredField("connected")
            .apply { isAccessible = true }
            .set(output, session)
        output.active.value = true
    }

    private fun begin(advance: Boolean = true) {
        connect()
        val before = requests.size
        player.startRemote(session, CastNetwork(mock<Network>(), loop, loop), advance, null)
        settle { requests.size > before || player.remote == null }
        assertNotNull(output.status.value.problem, player.remote)
    }

    private fun observeNotices() =
        scope.launch(start = CoroutineStart.UNDISPATCHED) {
            output.notices.collect { notices.add(it) }
        }

    private fun settle(ready: () -> Boolean) {
        repeat(1000) {
            Shadows.shadowOf(Looper.getMainLooper()).idle()
            if (ready()) return
            Thread.sleep(5)
        }
        fail("Timeout with " + requests.size + " requests, " + output.status.value.toString())
    }

    @After
    fun clear() {
        if (::player.isInitialized) player.detachCast()
        scope.cancel()
        if (::decoder.isInitialized) decoder.release()
        files.forEach { it.delete() }
    }

    @Test
    fun noDoubleSoundAndAccuratePositionFromServiceThroughPrivatePlayer() {
        observeNotices()
        begin()
        assertEquals(12_000L, requests.single().currentTime)
        assertTrue(controller.isPlaying)
        assertFalse(decoder.playWhenReady)
        assertEquals(60_000L, controller.duration)
        assertEquals(3, controller.mediaItemCount)
        controller.seekTo(31_000L)
        assertEquals(31_000L, position)
        controller.pause()
        assertFalse(controller.playWhenReady)
        assertFalse(decoder.playWhenReady)
        controller.play()
        assertTrue(controller.playWhenReady)
        position = 35_000L
        receiver?.onStatusUpdated()
        assertEquals("Receiver", 35_000L, requireNotNull(player.remote?.now).position)
        assertEquals("CastPlayer", 35_000L, player.currentPosition)
        Shadows.shadowOf(Looper.getMainLooper()).idle()
        assertEquals(35_000L, controller.currentPosition)
        output.returnToPhone()
        assertFalse(decoder.playWhenReady)
        assertNotNull(pendingStop)
        pendingStop?.onResult(result)
        output.onSessionSuspended(session, CastStatusCodes.NETWORK_ERROR)
        output.onSessionEnded(session, CastStatusCodes.NETWORK_ERROR)
        Shadows.shadowOf(Looper.getMainLooper()).idle()
        assertTrue(notices.isEmpty())
        assertNull(player.remote)
        assertTrue(decoder.playWhenReady)
        assertEquals(35_000L, decoder.currentPosition)
        assertEquals(3, decoder.mediaItemCount)
    }

    @Test
    fun wifiLossKeepsQueueAndPausedPosition() {
        begin()
        position = 22_202L
        receiver?.onStatusUpdated()
        requireNotNull(player.remote).interrupted("Interruption")
        assertFalse(decoder.playWhenReady)
        assertEquals(22_202L, decoder.currentPosition)
        assertEquals(3, controller.mediaItemCount)
        assertNull(receiver)
    }

    @Test
    fun openingTheLocalPlayerAfterTvLossNeverReplaysTheWarning() {
        begin()
        position = 22_202L
        receiver?.onStatusUpdated()
        output.onSessionSuspended(session, 1)
        assertFalse(decoder.playWhenReady)
        assertEquals(22_202L, decoder.currentPosition)
        val model: KavaModel = mock()
        val view: MediaController = mock()
        stub(model.app).thenReturn(app)
        // Mount the real closed panel as the user reopens the player or rotates the phone.
        fun openPlayer() {
            val recomposer = Recomposer(scope.coroutineContext)
            val composition = Composition(mock<Applier<Any>>(), recomposer)
            val item = media[controller.currentMediaItemIndex]
            try {
                composition.setContent {
                    CastPanel(model, view, item, output.status.value, false) {}
                }
                Shadows.shadowOf(Looper.getMainLooper()).idle()
            } finally {
                composition.dispose()
                recomposer.cancel()
            }
        }
        controller.play()
        openPlayer()
        controller.seekToNextMediaItem()
        openPlayer()
        openPlayer()
        controller.seekToNextMediaItem()
        openPlayer()
        assertTrue(decoder.playWhenReady)
        assertEquals("f2", controller.currentMediaItem?.mediaId)
        Mockito.verify(model, Mockito.never()).message(Mockito.anyString())
    }

    @Test
    fun closingACastPanelThatDisplayedAnInterruptionClearsItsWarning() {
        observeNotices()
        begin()
        output.show()
        output.onSessionSuspended(session, 1)
        assertTrue(output.status.value.problem.contains("interrompue"))
        output.hide()
        Shadows.shadowOf(Looper.getMainLooper()).idle()
        assertTrue(notices.isEmpty())
        assertEquals(CastStatus(), output.status.value)
    }

    @Test
    fun aRealLossIsReportedOnlyOnceAndANewSessionCanReportTheSameLoss() {
        val firstObserver = observeNotices()
        begin()
        val first = session
        val client = first.remoteMediaClient
        val callback = requireNotNull(receiver)
        output.onSessionSuspended(first, CastStatusCodes.NETWORK_ERROR)
        output.onSessionEnded(first, CastStatusCodes.NETWORK_ERROR)
        output.onSessionResumeFailed(first, CastStatusCodes.NETWORK_ERROR)
        callback.onStatusUpdated()
        Shadows.shadowOf(Looper.getMainLooper()).idle()
        val warning = notices.single()
        assertTrue(warning.contains("interrompue"))
        assertEquals(CastStatus(), output.status.value)
        assertFalse(decoder.playWhenReady)
        firstObserver.cancel()
        controller.play()
        controller.seekToNextMediaItem()
        observeNotices()
        Shadows.shadowOf(Looper.getMainLooper()).idle()
        assertEquals(listOf(warning), notices)

        session = mock()
        stub(session.isConnected).thenReturn(true)
        stub(session.remoteMediaClient).thenReturn(client)
        begin()
        output.onSessionSuspended(first, CastStatusCodes.NETWORK_ERROR)
        output.onSessionEnded(first, CastStatusCodes.NETWORK_ERROR)
        callback.onMetadataUpdated()
        assertTrue(output.active.value)
        assertEquals(listOf(warning), notices)
        output.onSessionEnding(session)
        output.onSessionEnded(session, CastStatusCodes.NETWORK_ERROR)
        Shadows.shadowOf(Looper.getMainLooper()).idle()
        assertEquals(listOf(warning, warning), notices)
        assertFalse(decoder.playWhenReady)
        assertNull(player.remote)
    }

    @Test
    fun stopInKavaIgnoresLateLoadAndDisconnectionAfterLocalPlaybackResumes() {
        observeNotices()
        holdLoad = true
        begin()
        val callback = requireNotNull(receiver)
        output.stop()
        assertFalse(decoder.playWhenReady)
        controller.play()
        controller.seekToNextMediaItem()
        requireNotNull(pendingLoad).onResult(result)
        callback.onStatusUpdated()
        output.onSessionEnding(session)
        output.onSessionEnded(session, CastStatusCodes.NETWORK_ERROR)
        output.onSessionSuspended(session, CastStatusCodes.NETWORK_ERROR)
        Shadows.shadowOf(Looper.getMainLooper()).idleFor(6, TimeUnit.SECONDS)
        assertTrue(decoder.playWhenReady)
        assertEquals("f1", controller.currentMediaItem?.mediaId)
        assertEquals(CastStatus(), output.status.value)
        assertTrue(notices.isEmpty())
        assertNull(receiver)
    }

    @Test
    fun normalSessionEndAndLateDisconnectsStaySilentAndPaused() {
        begin()
        output.show()
        lastReport()
        output.onSessionEnding(session)
        output.onSessionEnded(session, CastStatusCodes.SUCCESS)
        output.onSessionSuspended(session, CastStatusCodes.NETWORK_ERROR)
        output.onSessionEnded(session, CastStatusCodes.NETWORK_ERROR)
        assertInterrupted()
        assertEquals(CastStatus(), output.status.value)
    }

    @Test
    fun suspensionDuringAnAnnouncedStopWaitsForTheActualEndReason() {
        observeNotices()
        begin()
        lastReport()
        output.onSessionEnding(session)
        output.onSessionSuspended(session, CastStatusCodes.NETWORK_ERROR)
        output.onSessionEnded(session, CastStatusCodes.SUCCESS)
        Shadows.shadowOf(Looper.getMainLooper()).idleFor(6, TimeUnit.SECONDS)
        assertInterrupted()
        assertTrue(notices.isEmpty())
    }

    @Test
    fun aCanceledSessionIsNotALossEvenIfSuspensionIsDeliveredFirst() {
        observeNotices()
        begin()
        output.onSessionSuspended(session, CastStatusCodes.CANCELED)
        output.onSessionEnded(session, CastStatusCodes.CANCELED)
        Shadows.shadowOf(Looper.getMainLooper()).idle()
        assertNull(player.remote)
        assertFalse(decoder.playWhenReady)
        assertTrue(notices.isEmpty())
    }

    @Test
    fun missingFinalCallbackReleasesAccessImmediatelyAndNeverResumesThePhone() {
        observeNotices()
        begin()
        val url = java.net.URI(requireNotNull(requests.single().mediaInfo?.contentUrl))
        assertEquals(loop.hostAddress, url.host)
        lastReport()
        output.onSessionEnding(session)
        assertTrue(runCatching { java.net.Socket(loop, url.port).close() }.isFailure)
        assertFalse(decoder.playWhenReady)
        Shadows.shadowOf(Looper.getMainLooper()).idleFor(6, TimeUnit.SECONDS)
        assertInterrupted()
        output.onSessionEnded(session, CastStatusCodes.NETWORK_ERROR)
        assertTrue(notices.single().contains("répond plus"))
    }

    @Test
    fun explicitStopByTheReceiverRevokesDirectVideoWithoutALossWarning() {
        beginPc()
        settle { requests.size == 1 }
        val context: CastContext = mock()
        val stopped = 9999 // A private SDK status must be mapped, not compared to reason codes.
        stub(context.getCastReasonCodeForCastStatusCode(stopped))
            .thenReturn(CastReasonCodes.CASTING_STOPPED)
        CastOutput::class
            .java
            .getDeclaredField("cast")
            .apply { isAccessible = true }
            .set(output, context)
        output.show()
        lastReport()
        output.onSessionEnding(session)
        settle { ends.get() == 1 }
        assertTrue(output.status.value.problem.isEmpty())
        output.onSessionEnded(session, stopped)
        assertInterrupted()
        assertEquals(CastStatus(), output.status.value)
        assertEquals(0, ranges.get())
    }

    private fun bufferingAtZero() {
        phase = MediaStatus.PLAYER_STATE_BUFFERING
        position = 0L
        checkNotNull(pendingLoad).onResult(result)
        assertEquals(CastPhase.BUFFERING, player.remote?.now?.phase)
    }

    @Test
    fun bufferingLocalFileBeforeWifiLossDoesNotResetTheStartingPosition() {
        holdLoad = true
        begin()
        bufferingAtZero()
        requireNotNull(player.remote).interrupted("Interruption")
        assertNull(player.remote)
        assertFalse(decoder.playWhenReady)
        assertEquals(12_000L, decoder.currentPosition)
    }

    @Test
    fun bufferingWhilePausingTheRemoteKeepsThePhoneReadyAtTheStartingPosition() {
        holdLoad = true
        bufferOnPause = true
        begin()
        bufferingAtZero()
        controller.pause()
        assertEquals(listOf("pause"), commands)
        output.stop()
        assertFalse(decoder.playWhenReady)
        assertEquals(12_000L, decoder.currentPosition)
    }

    @Test
    fun bufferingPcRelayBeforeFirstFrameCanReturnAtTheSelectedPosition() {
        holdLoad = true
        relayGranted = true
        beginPc(optIn = false)
        settle { pendingLoad != null }
        bufferingAtZero()
        output.returnToPhone()
        assertFalse(decoder.playWhenReady)
        checkNotNull(pendingStop).onResult(result)
        assertNull(player.remote)
        assertTrue(decoder.playWhenReady)
        assertEquals(12_500L, decoder.currentPosition)
        assertEquals(0, starts.get())
        assertEquals(1, ranges.get())
    }

    @Test
    fun bufferingDirectVideoBeforeFirstFrameDoesNotResetAnExplicitSeekOnReturn() {
        holdLoad = true
        beginPc()
        settle { pendingLoad != null }
        bufferingAtZero()
        controller.seekTo(32_100L)
        assertEquals(32_100L, position)
        position = 0L
        output.returnToPhone()
        checkNotNull(pendingStop).onResult(result)
        settle { ends.get() == 1 }
        assertNull(player.remote)
        assertEquals(32_100L, decoder.currentPosition)
    }

    @Test
    fun bufferingAgainAfterABookmarkNeverConvertsTheReceiverPlaceholderIntoASeek() {
        begin()
        position = 42_321L
        receiver?.onStatusUpdated()
        phase = MediaStatus.PLAYER_STATE_BUFFERING
        position = 0L
        receiver?.onStatusUpdated()
        assertEquals(42_321L, player.remote?.now?.position)
        phase = MediaStatus.PLAYER_STATE_PLAYING
        receiver?.onStatusUpdated()
        assertEquals(0L, player.remote?.now?.position)
        controller.seekTo(18_000L)
        controller.seekTo(0L)
        output.stop()
        assertEquals(0L, decoder.currentPosition)
    }

    private fun lastReport() {
        position = 23_450L
        receiver?.onStatusUpdated()
        assertEquals(23_450L, player.remote?.now?.position)
        commands.clear()
        position = 0L
    }

    private fun assertInterrupted() {
        assertNull(player.remote)
        assertNull(receiver)
        assertEquals(23_450L, decoder.currentPosition)
        assertFalse(decoder.playWhenReady)
        assertEquals(1, requests.size)
        assertEquals(emptyList<String>(), commands)
    }

    @Test
    fun receiverCancellationWithoutMetadataClosesThePhoneRelayImmediately() {
        begin()
        output.show()
        val url = java.net.URI(requireNotNull(requests.single().mediaInfo?.contentUrl))
        assertEquals(loop.hostAddress, url.host)
        lastReport()
        noInfo = true
        phase = MediaStatus.PLAYER_STATE_IDLE
        reason = MediaStatus.IDLE_REASON_CANCELED
        receiver?.onStatusUpdated()
        assertInterrupted()
        assertEquals(CastStatus(), output.status.value)
        assertTrue(runCatching { java.net.Socket(loop, url.port).close() }.isFailure)
    }

    @Test
    fun receiverInterruptionWithoutMetadataRevokesDirectAccessImmediately() {
        beginPc()
        settle { requests.size == 1 }
        lastReport()
        noInfo = true
        phase = MediaStatus.PLAYER_STATE_IDLE
        reason = MediaStatus.IDLE_REASON_INTERRUPTED
        receiver?.onStatusUpdated()
        assertInterrupted()
        settle { ends.get() == 1 }
        assertEquals(0, renewals.get())
        assertEquals(0, ranges.get())
    }

    @Test
    fun lostStatusWithStaleMetadataCannotExtendTheDirectLeaseOrSendACommand() {
        beginPc()
        settle { requests.size == 1 }
        lastReport()
        noStatus = true
        receiver?.onStatusUpdated()
        controller.pause()
        Shadows.shadowOf(Looper.getMainLooper()).idleFor(6, TimeUnit.SECONDS)
        assertInterrupted()
        settle { ends.get() == 1 }
        assertEquals(0, renewals.get())
        assertEquals(0, ranges.get())
    }

    @Test
    fun lostMetadataWhilePausedDoesNotLeaveTheRelayAvailable() {
        begin()
        phase = MediaStatus.PLAYER_STATE_PAUSED
        lastReport()
        noInfo = true
        receiver?.onMetadataUpdated()
        Shadows.shadowOf(Looper.getMainLooper()).idleFor(6, TimeUnit.SECONDS)
        assertInterrupted()
    }

    @Test
    fun shortStatusAndMetadataGapsKeepTheSessionAndDeferCommandsForThisItemOnly() {
        begin()
        lastReport()
        noStatus = true
        receiver?.onStatusUpdated()
        controller.pause()
        Shadows.shadowOf(Looper.getMainLooper()).idleFor(1, TimeUnit.SECONDS)
        assertTrue(commands.isEmpty())
        noStatus = false
        noInfo = true
        receiver?.onStatusUpdated()
        Shadows.shadowOf(Looper.getMainLooper()).idleFor(1, TimeUnit.SECONDS)
        assertNotNull(player.remote)
        assertTrue(commands.isEmpty())
        noInfo = false
        position = 24_101L
        receiver?.onMetadataUpdated()
        Shadows.shadowOf(Looper.getMainLooper()).idleFor(6, TimeUnit.SECONDS)
        assertEquals(listOf("pause"), commands)
        assertEquals(CastPhase.PAUSED, player.remote?.now?.phase)
        assertEquals(24_101L, player.remote?.now?.position)
        assertEquals(1, requests.size)
        assertFalse(decoder.playWhenReady)
    }

    @Test
    fun anotherMediaAfterAGapNeverReceivesAQueuedSeekOrStop() {
        begin()
        lastReport()
        noInfo = true
        receiver?.onMetadataUpdated()
        controller.seekTo(47_000L)
        noInfo = false
        differentInfo = MediaInfo.Builder("other").setContentType("audio/mpeg").build()
        receiver?.onMetadataUpdated()
        assertInterrupted()
    }

    @Test
    fun returnDuringAGapDoesNotRetainAnUnacknowledgedSeek() {
        begin()
        lastReport()
        noInfo = true
        receiver?.onMetadataUpdated()
        controller.seekTo(47_000L)
        output.returnToPhone()
        assertInterrupted()
    }

    @Test
    fun noVolumeOrNextItemLoadWhenAnotherMediaHasTakenOverTheReceiver() {
        begin()
        lastReport()
        // The physical remote changed the media before the callback reached Kava.
        differentInfo = MediaInfo.Builder("other").setContentType("audio/mpeg").build()
        player.remote?.volume(22)
        player.remote?.mute(true)
        controller.seekToNextMediaItem()
        Shadows.shadowOf(Looper.getMainLooper()).idle()
        assertNull(player.remote)
        assertEquals("f1", decoder.currentMediaItem?.mediaId)
        assertFalse(decoder.playWhenReady)
        assertEquals(1, requests.size)
        assertTrue(commands.isEmpty())
        Mockito.verify(session, Mockito.never()).setVolume(Mockito.anyDouble())
        Mockito.verify(session, Mockito.never()).setMute(Mockito.anyBoolean())
    }

    @Test
    fun watchdogDetectsAStatusGapEvenWithoutACallback() {
        begin()
        lastReport()
        noStatus = true
        Shadows.shadowOf(Looper.getMainLooper()).idleFor(6, TimeUnit.SECONDS)
        assertInterrupted()
    }

    @Test
    fun receiverMetadataKeepsPublicTitlesAndHidesEncodedAddressesAndTokens() {
        val labels = org.json.JSONObject(File("../../shared/kava-labels.fixture.json").readText())
        val state = CastPlayback(CastTicket("f0", 1), CastPhase.PLAYING, 10, true)
        for (key in listOf("private", "public")) {
            for (label in labels.getJSONArray(key).nearbyStrings()) {
                val entry = media.first().copy(title = label, artist = label)
                val data =
                    CastMedia(entry, "https://example.invalid/track.mp3", "audio/mpeg", null, null)
                val metadata = requireNotNull(data.request(state, 1f, false).mediaInfo?.metadata)
                assertEquals(
                    if (key == "private") "Kava" else label,
                    metadata.getString(MediaMetadata.KEY_TITLE),
                )
                assertEquals(
                    if (key == "private") null else label,
                    metadata.getString(MediaMetadata.KEY_ARTIST),
                )
            }
        }
    }

    @Test
    fun queueComesFromExoAndDoesNotExposeTheNextTrackEarly() {
        begin()
        assertEquals(1, requests.size)
        controller.moveMediaItem(2, 1)
        assertEquals(1, requests.size)
        controller.seekToNextMediaItem()
        settle { requests.size == 2 }
        assertEquals("f2", controller.currentMediaItem?.mediaId)
        assertFalse(decoder.playWhenReady)
        phase = MediaStatus.PLAYER_STATE_IDLE
        reason = MediaStatus.IDLE_REASON_FINISHED
        position = 60_000L
        receiver?.onStatusUpdated()
        settle { requests.size == 3 }
        assertEquals("f1", controller.currentMediaItem?.mediaId)
        assertFalse(decoder.playWhenReady)
        controller.stop()
        assertNull(player.remote)
        controller.clearMediaItems()
        assertEquals(0, decoder.mediaItemCount)
    }

    @Test
    fun seekingWithThePhysicalRemoteUpdatesTheSessionPositionAndNotifiesControllers() {
        begin()
        val jumps = mutableListOf<Long>()
        controller.addListener(
            object : Player.Listener {
                override fun onPositionDiscontinuity(
                    oldPosition: Player.PositionInfo,
                    newPosition: Player.PositionInfo,
                    reason: Int,
                ) {
                    jumps.add(newPosition.positionMs)
                }
            }
        )
        position = 42_000L
        receiver?.onStatusUpdated()
        Shadows.shadowOf(Looper.getMainLooper()).idle()
        assertEquals(42_000L, controller.currentPosition)
        assertTrue(
            "Media3 session needs a discontinuity for the TV seek, got $jumps",
            42_000L in jumps,
        )
    }

    @Test
    fun heldStopThatFailsOrTimesOutNeverPlaysOnThePhone() {
        begin()
        position = 12_963L
        receiver?.onStatusUpdated()
        output.returnToPhone()
        assertNotNull(pendingStop)
        Shadows.shadowOf(Looper.getMainLooper()).idleFor(6, TimeUnit.SECONDS)
        assertFalse(decoder.playWhenReady)
        assertNull(player.remote)
        pendingStop?.onResult(result)
        assertFalse(decoder.playWhenReady)
        assertEquals(12_963L, decoder.currentPosition)
    }

    @Test
    fun timedEndAndOneTrackConsentNeverAutoAdvance() {
        begin(advance = false)
        phase = MediaStatus.PLAYER_STATE_IDLE
        reason = MediaStatus.IDLE_REASON_FINISHED
        position = 60_000L
        receiver?.onStatusUpdated()
        Shadows.shadowOf(Looper.getMainLooper()).idle()
        assertEquals("f0", controller.currentMediaItem?.mediaId)
        assertEquals(Player.STATE_ENDED, controller.playbackState)
        assertEquals(1, requests.size)
        assertFalse(decoder.playWhenReady)
    }

    @Test
    fun pauseOnTheTvDoesNotStartAudioWhenReturningToThePhone() {
        begin()
        phase = MediaStatus.PLAYER_STATE_PAUSED
        position = 20_220L
        receiver?.onStatusUpdated()
        Shadows.shadowOf(Looper.getMainLooper()).idle()
        assertFalse(controller.playWhenReady)
        output.returnToPhone()
        pendingStop?.onResult(result)
        assertNull(player.remote)
        assertFalse(decoder.playWhenReady)
        assertEquals(20_220L, decoder.currentPosition)
    }

    @Test
    fun controlsSentDuringLoadAreAppliedOnTheReceiver() {
        holdLoad = true
        begin()
        assertNotNull(pendingLoad)
        controller.pause()
        controller.seekTo(24_005L)
        pendingLoad?.onResult(result)
        assertEquals(24_005L, position)
        assertFalse(controller.playWhenReady)
        assertFalse(decoder.playWhenReady)
        assertEquals(MediaStatus.PLAYER_STATE_PAUSED, phase)
    }

    private val phoneIp = InetAddress.getByName("192.168.44.9")
    private val tvIp = InetAddress.getByName("192.168.44.10")
    private val directUrl = "http://192.168.44.20:30199/" + "a".repeat(64)
    private val pcKey = "c".repeat(32)
    private val version = "d".repeat(64)
    private val pc =
        Media(
            id = "pc-$pcKey-$version",
            title = "Vidéo de test",
            url = "",
            phase = Phase.READY,
            fileName = "test.mp4",
            kind = Kind.VIDEO,
            size = 10_000,
            seconds = 60,
            uri = "kava-nearby://media/$pcKey/$version",
        )
    private val tv: com.google.android.gms.cast.CastDevice = mock()
    private val near: Nearby = mock()
    private val starts = java.util.concurrent.atomic.AtomicInteger()
    private val ends = java.util.concurrent.atomic.AtomicInteger()
    private val renewals = java.util.concurrent.atomic.AtomicInteger()
    private val ranges = java.util.concurrent.atomic.AtomicInteger()
    private var revoked = false
    private var reject = false
    private var relayGranted = false
    private var failDirectLoad = false
    private var pendingStart: java.util.concurrent.CountDownLatch? = null
    private val stopResult: MediaChannelResult = mock()

    private fun initPc() {
        stub(app.nearby).thenReturn(near)
        stub(near.media).thenReturn(MutableStateFlow(listOf(pc)))
        stub(tv.deviceId).thenReturn("target")
        stub(tv.inetAddress).thenReturn(tvIp)
        stub(tv.isOnLocalNetwork).thenReturn(true)
        stub(tv.hasCapability(com.google.android.gms.cast.CastDevice.CAPABILITY_VIDEO_OUT))
            .thenReturn(true)
        stub(session.castDevice).thenReturn(tv)
        stub(stopResult.status).thenReturn(Status.RESULT_INTERNAL_ERROR)
        val uri = android.net.Uri.parse(pc.uri)
        runBlocking {
            stub(near.beginCast(uri, tvIp)).thenAnswer {
                starts.incrementAndGet()
                pendingStart?.await(3, TimeUnit.SECONDS)
                if (reject) null
                else
                    NearbyCastLease(directUrl, "video/mp4", "opaque", { !revoked }) { path, _ ->
                        if (path == "cast/stop") ends.incrementAndGet()
                        if (path == "cast/renew") renewals.incrementAndGet()
                        org.json.JSONObject()
                    }
            }
        }
        stub(near.openRange(uri, 0L, 0L)).thenAnswer {
            ranges.incrementAndGet()
            if (!relayGranted) throw java.io.IOException()
            NearbyRange(pc.size, 1L, "video/mp4", ByteArray(1).inputStream())
        }
        controller.setMediaItems(
            (listOf(pc) + media).map {
                MediaItem.Builder().setMediaId(it.id).setUri(it.uri).build()
            },
            0,
            12_500L,
        )
        controller.playWhenReady = true
        Shadows.shadowOf(Looper.getMainLooper()).idle()
    }

    private fun beginPc(optIn: Boolean = true, captions: CastCaptions? = null) {
        initPc()
        val net =
            Mockito.mock(CastNetwork::class.java) { call ->
                when (call.method.name) {
                    "getLocal" -> phoneIp
                    "getReceiver" -> tvIp
                    "getPrefix" -> 24
                    "relay" ->
                        CastRelay(
                            loop,
                            loop,
                            call.getArgument<CastResource?>(0),
                            call.getArgument<CastResource?>(1),
                        )
                    else -> Mockito.RETURNS_DEFAULTS.answer(call)
                }
            }
        connect()
        player.startRemote(
            session,
            net,
            true,
            captions,
            CastDirectSelection.choose(pc, "target", tvIp).takeIf { optIn },
        )
    }

    @Test
    fun unrelatedDocumentsAreRejectedBeforeTheirContentsAreRead() {
        val document = android.net.Uri.parse("content://caption/invalid")
        val provider: android.content.ContentResolver = mock()
        stub(app.contentResolver).thenReturn(provider)
        val fields = arrayOf(android.provider.OpenableColumns.DISPLAY_NAME)
        val cursor = android.database.MatrixCursor(fields).also { it.addRow(arrayOf("other.xml")) }
        stub(provider.query(document, fields, null, null, null)).thenReturn(cursor)
        assertTrue(runCatching { runBlocking { app.readCastCaptions(pc, document) } }.isFailure)
        Mockito.verify(provider, Mockito.never()).openInputStream(document)
    }

    @Test
    fun pcSubtitlesUseOneApprovedPhoneDocumentWithoutAnyLibraryRow() {
        val db: KavaDatabase = mock()
        val playback: PlaybackData = mock()
        stub(app.database).thenReturn(db)
        stub(db.playback()).thenReturn(playback)
        stub(playback.captions(pc.id)).thenReturn(kotlinx.coroutines.flow.flowOf(null))
        val document = android.net.Uri.parse("content://caption/choice")
        val name = "Sample.fr.srt"
        val srt = "1\n00:00:05,000 --> 00:00:07,000\n<b>Bonjour</b>\n\n"
        val provider: android.content.ContentResolver = mock()
        stub(app.contentResolver).thenReturn(provider)
        val fields = arrayOf(android.provider.OpenableColumns.DISPLAY_NAME)
        val cursor = android.database.MatrixCursor(fields).also { it.addRow(arrayOf(name)) }
        stub(provider.query(document, fields, null, null, null)).thenReturn(cursor)
        stub(provider.openInputStream(document)).thenReturn(srt.byteInputStream())
        val selected = runBlocking { app.readCastCaptions(pc, document) }
        beginPc(captions = selected)
        settle { requests.isNotEmpty() || player.remote == null }
        assertNotNull("Remote PC videos have no Room row for an attachment", player.remote)
        val info = requireNotNull(requests.single().mediaInfo)
        assertTrue(info.contentUrl == directUrl)
        val track = requireNotNull(info.mediaTracks).single()
        assertEquals("text/vtt", track.contentType)
        assertEquals("fr", track.language)
        val address = java.net.URI(requireNotNull(track.contentId))
        assertTrue(address.host == "127.0.0.1")
        assertFalse(address.path.contains(name) || address.path.contains(pc.id))
        val reply =
            java.net.Socket(loop, address.port).use { socket ->
                socket.soTimeout = 3000
                socket
                    .getOutputStream()
                    .write(
                        ("GET " +
                                address.rawPath +
                                " HTTP/1.1\r\nHost: " +
                                address.rawAuthority +
                                "\r\n\r\n")
                            .toByteArray()
                    )
                socket.getInputStream().readBytes().toString(Charsets.UTF_8)
            }
        assertEquals(
            "WEBVTT\n\n00:00:05.000 --> 00:00:07.000\nBonjour\n\n",
            reply.substringAfter("\r\n\r\n"),
        )
        assertEquals(0, ranges.get())
        Mockito.verify(provider, Mockito.never()).takePersistableUriPermission(document, 1)
        Mockito.verifyNoInteractions(playback)
        output.stop()
        settle { ends.get() == 1 }
    }

    @Test
    fun pairedPcSendsOnlyTheOneApprovedVideoToTheSelectedReceiver() {
        beginPc()
        settle { requests.isNotEmpty() || player.remote == null }
        assertEquals(
            "A consented direct video must never silently use the Android relay",
            0,
            ranges.get(),
        )
        assertEquals(1, starts.get())
        assertTrue(requests.single().mediaInfo?.contentUrl == directUrl)
        assertEquals(12_500L, requests.single().currentTime)
        assertFalse(decoder.playWhenReady)
        controller.seekTo(26_000L)
        controller.pause()
        Shadows.shadowOf(Looper.getMainLooper()).idleFor(5, TimeUnit.SECONDS)
        settle { renewals.get() == 1 }
        assertEquals(26_000L, position)
        assertFalse(decoder.playWhenReady)
        output.returnToPhone()
        settle { ends.get() == 1 }
        pendingStop?.onResult(result)
        assertNull(player.remote)
        assertFalse(decoder.playWhenReady)
        assertEquals(26_000L, decoder.currentPosition)
        assertEquals(4, controller.mediaItemCount)
    }

    @Test
    fun denialDoesNotTransmitAnythingUntilNewConsent() {
        reject = true
        beginPc()
        settle { starts.get() == 1 || player.remote == null }
        assertEquals(0, ranges.get())
        assertEquals(1, starts.get())
        assertTrue(requests.isEmpty())
        assertFalse(decoder.playWhenReady)
        output.stop()
        assertNull(player.remote)
        assertFalse(decoder.playWhenReady)
    }

    @Test
    fun failedDirectSessionRequiresExplicitRelayClickAndKeepsPosition() {
        val firstObserver = observeNotices()
        reject = true
        beginPc()
        settle { output.status.value.offerRelay || player.remote == null }
        assertTrue(output.status.value.offerRelay)
        assertTrue(notices.single().contains("relais"))
        firstObserver.cancel()
        observeNotices()
        assertEquals(0, ranges.get())
        assertTrue(requests.isEmpty())
        controller.pause()
        controller.seekTo(31_234L)
        relayGranted = true
        output.useRelay()
        output.useRelay()
        settle { requests.isNotEmpty() || player.remote == null }
        assertNotNull(player.remote)
        assertFalse(output.status.value.direct)
        assertFalse(output.status.value.offerRelay)
        assertTrue(output.status.value.fromPc)
        assertTrue(requests.single().mediaInfo?.contentUrl?.startsWith("http://127.0.0.1:") == true)
        assertFalse(controller.playWhenReady)
        assertEquals(31_234L, requests.single().currentTime)
        assertEquals(1, ranges.get())
        assertEquals(1, starts.get())
        assertEquals(1, notices.size)
        output.stop()
        assertNull(player.remote)
        assertFalse(decoder.playWhenReady)
    }

    @Test
    fun receiverRefusalRevokesThePcLinkBeforeAskingAboutThePhone() {
        failDirectLoad = true
        beginPc()
        settle { output.status.value.offerRelay && ends.get() == 1 }
        assertEquals(0, ranges.get())
        assertEquals(1, requests.size)
        assertTrue(requests.single().mediaInfo?.contentUrl == directUrl)
        assertFalse(output.status.value.toString().contains("http"))
        relayGranted = true
        output.useRelay()
        settle { requests.size == 2 }
        assertTrue(requests.last().mediaInfo?.contentUrl?.startsWith("http://127.0.0.1:") == true)
        assertFalse(output.status.value.direct)
        assertEquals(1, ranges.get())
        output.stop()
        assertEquals(1, ends.get())
    }

    @Test
    fun pcRevocationKeepsPhonePausedAndNeverStartsARelay() {
        observeNotices()
        beginPc()
        settle { requests.size == 1 }
        assertTrue(output.status.value.direct)
        position = 29_100L
        receiver?.onStatusUpdated()
        revoked = true
        Shadows.shadowOf(Looper.getMainLooper()).idleFor(6, TimeUnit.SECONDS)
        settle { player.remote == null && ends.get() == 1 }
        assertFalse(decoder.playWhenReady)
        assertEquals(29_100L, decoder.currentPosition)
        assertEquals(0, ranges.get())
        assertEquals(1, requests.size)
        assertFalse(output.status.value.offerRelay)
        assertTrue(notices.single().contains("PC"))
        assertFalse(notices.single().contains("http"))
        assertTrue(output.status.value.problem.isEmpty())
        assertFalse(output.status.value.toString().contains("http"))
    }

    @Test
    fun theNextTitleNeverInheritsThePcGrantOrUsesAnImplicitRelay() {
        beginPc()
        settle { requests.size == 1 }
        controller.seekToNextMediaItem()
        settle { ends.get() == 1 && player.remote == null }
        assertEquals(1, starts.get())
        assertEquals(0, ranges.get())
        assertEquals(1, requests.size)
        assertFalse(decoder.playWhenReady)
        assertEquals("f0", decoder.currentMediaItem?.mediaId)
        assertEquals(4, decoder.mediaItemCount)
    }

    @Test
    fun naturalEndRevokesDirectVideoWithoutRepeatingOrSendingANextTitle() {
        beginPc()
        settle { requests.size == 1 }
        controller.repeatMode = Player.REPEAT_MODE_ONE
        phase = MediaStatus.PLAYER_STATE_IDLE
        reason = MediaStatus.IDLE_REASON_FINISHED
        position = 60_000L
        receiver?.onStatusUpdated()
        settle { ends.get() == 1 }
        assertNull(player.remote)
        assertFalse(decoder.playWhenReady)
        assertEquals(pc.id, decoder.currentMediaItem?.mediaId)
        assertEquals(1, requests.size)
        assertEquals(0, ranges.get())
    }

    @Test
    fun castSuspensionRevokesEvenBeforeTheTvAcknowledgesLoad() {
        holdLoad = true
        beginPc()
        settle { pendingLoad != null }
        output.onSessionSuspended(session, 1)
        settle { ends.get() == 1 }
        pendingLoad?.onResult(result)
        assertNull(player.remote)
        assertFalse(decoder.playWhenReady)
        assertEquals(0, ranges.get())
        assertNull(receiver)
        assertEquals(1, requests.size)
    }

    @Test
    fun changingReceiverIpInvalidatesTheGrantOnTheFirstWatchdogTick() {
        beginPc()
        settle { requests.size == 1 }
        stub(tv.inetAddress).thenReturn(InetAddress.getByName("192.168.44.11"))
        Shadows.shadowOf(Looper.getMainLooper()).idleFor(1, TimeUnit.SECONDS)
        settle { ends.get() == 1 }
        assertNull(player.remote)
        assertFalse(decoder.playWhenReady)
        assertEquals(0, renewals.get())
        assertEquals(0, ranges.get())
    }

    @Test
    fun pendingRelayRequiresTheSameReceiverAndExpires() {
        reject = true
        beginPc()
        settle { output.status.value.offerRelay }
        Shadows.shadowOf(Looper.getMainLooper()).idleFor(48, TimeUnit.SECONDS)
        output.useRelay()
        assertNull(player.remote)
        assertFalse(decoder.playWhenReady)
        assertTrue(requests.isEmpty())
        assertEquals(0, ranges.get())
    }

    @Test
    fun ordinaryPcPlaybackRetainsRelayAndQueueWithoutDirectApprovals() {
        relayGranted = true
        beginPc(optIn = false)
        settle { requests.size == 1 }
        assertTrue(output.status.value.fromPc)
        assertFalse(output.status.value.direct)
        assertEquals(0, starts.get())
        assertEquals(1, ranges.get())
        assertTrue(requests.single().mediaInfo?.contentUrl?.startsWith("http://127.0.0.1:") == true)
        controller.seekToNextMediaItem()
        settle { requests.size == 2 }
        assertFalse(output.status.value.fromPc)
        assertEquals("f0", decoder.currentMediaItem?.mediaId)
        assertEquals(0, starts.get())
        assertEquals(1, ranges.get())
        output.stop()
        assertNull(player.remote)
    }

    @Test
    fun tvThatRejectsTheDirectUrlBeforePlaybackStillRequiresExplicitRelayChoice() {
        holdLoad = true
        beginPc()
        settle { pendingLoad != null }
        phase = MediaStatus.PLAYER_STATE_BUFFERING
        position = 0L // Several receivers expose zero until the first decoded frame.
        pendingLoad?.onResult(result)
        phase = MediaStatus.PLAYER_STATE_IDLE
        reason = MediaStatus.IDLE_REASON_ERROR
        receiver?.onStatusUpdated()
        settle { ends.get() == 1 }
        assertTrue(
            "Allow a consented phone relay when the TV could not open its initial URL",
            output.status.value.offerRelay,
        )
        assertEquals(0, ranges.get())
        assertFalse(decoder.playWhenReady)
        holdLoad = false
        relayGranted = true
        output.useRelay()
        settle { requests.size == 2 }
        assertEquals(12_500L, requests.last().currentTime)
        assertEquals(1, ranges.get())
        output.stop()
    }

    @Test
    fun aReadErrorAfterPlaybackDoesNotOfferOrStartAnotherSource() {
        beginPc()
        settle { requests.size == 1 }
        position = 23_400L
        receiver?.onStatusUpdated()
        phase = MediaStatus.PLAYER_STATE_IDLE
        reason = MediaStatus.IDLE_REASON_ERROR
        receiver?.onStatusUpdated()
        settle { ends.get() == 1 }
        assertNull(player.remote)
        assertFalse(decoder.playWhenReady)
        assertFalse(output.status.value.offerRelay)
        assertEquals(0, ranges.get())
        assertEquals(23_400L, decoder.currentPosition)
    }

    @Test
    fun closingWhileThePcIsPreparingTheLinkRevokesEvenALateResponse() {
        val release = java.util.concurrent.CountDownLatch(1)
        pendingStart = release
        try {
            beginPc()
            settle { starts.get() == 1 }
            output.stop()
            assertNull(player.remote)
        } finally {
            release.countDown()
        }
        settle { ends.get() == 1 }
        assertTrue(requests.isEmpty())
        assertEquals(0, ranges.get())
        assertFalse(decoder.playWhenReady)
    }

    @Test
    fun fallbackApprovalCannotFollowTheUserToANewReceiver() {
        reject = true
        beginPc()
        settle { output.status.value.offerRelay }
        stub(tv.deviceId).thenReturn("replacement")
        relayGranted = true
        output.useRelay()
        assertNull(player.remote)
        assertTrue(requests.isEmpty())
        assertEquals(0, ranges.get())
    }
}
