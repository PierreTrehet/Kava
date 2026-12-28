@file:androidx.annotation.OptIn(androidx.media3.common.util.UnstableApi::class)

package com.kava.mobile

import android.os.PowerManager
import android.os.SystemClock
import androidx.media3.common.MediaItem
import com.google.android.gms.cast.MediaSeekOptions
import com.google.android.gms.cast.MediaStatus
import com.google.android.gms.cast.MediaTrack
import com.google.android.gms.cast.framework.CastSession
import com.google.android.gms.cast.framework.media.RemoteMediaClient
import kotlin.math.roundToInt
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

private const val REFUSED =
    "La TV ne peut pas lire ce titre. Vérifie le format et l’accès au média."
private const val NO_REPLY = "La TV ne répond plus. Le partage a été arrêté."
private const val STOP_UNCONFIRMED =
    "Arrêt non confirmé par la TV. Vérifie le son avant de reprendre ici."
private const val DIRECT_LOST =
    "La liaison vidéo avec le PC a été coupée. La lecture reste en pause."
private const val CHANGED = "La vidéo ou la TV a changé. Choisis à nouveau la diffusion."
private const val REPORT_GRACE_MS = 3_000L

/** One connected receiver. The Android player retains the queue and only sends its current item. */
internal class CastRemote(
    private val app: Kava,
    private val owner: CastPlayer,
    private val scope: CoroutineScope,
    private val session: CastSession,
    private val network: CastNetwork,
    private val advance: Boolean,
    private val captions: CastCaptions?,
    private val direct: CastDirectSelection?,
) {
    private val client = requireNotNull(session.remoteMediaClient)
    private val transfer = CastHandoff { owner.silenceDecoder() }
    val now
        get() = transfer.current

    var item: MediaItem? = null
        private set

    var speed = 1f
        private set

    private var source: CastMedia? = null
    private var resolving: Job? = null
    private var guard: Job? = null
    private var leaving: Job? = null
    private var closed = false
    private var awaitingEnd = false
    private var loaded = false
    private var offerRelay = false
    private var relayAccepted = false
    private var directStarted = false
    private var waiting = false
    private var pendingSeek: Long? = null
    private var pendingPlay: Boolean? = null
    private var since = 0L
    private var missingSince: Long? = null
    private var lastReportedPosition = 0L
    private val wake =
        app.getSystemService(PowerManager::class.java)
            ?.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Kava:CastRelay")
            ?.apply { setReferenceCounted(false) }
    private val callback =
        object : RemoteMediaClient.Callback() {
            override fun onStatusUpdated() = readState()

            override fun onMetadataUpdated() = readState()
        }

    private fun ownsReceiver() =
        runCatching {
                val id = source?.loadId ?: return@runCatching false
                val status = client.mediaStatus ?: return@runCatching false
                client.mediaInfo?.contentId == id &&
                    status.mediaInfo?.contentId?.let { it == id } != false
            }
            .getOrDefault(false)

    private fun canCommand() =
        !closed && loaded && now?.phase != CastPhase.RETURNING && ownsReceiver()

    private fun selectionValid(): Boolean {
        val approved = direct ?: return true
        val current = owner.currentMediaItem ?: return false
        val device = session.castDevice ?: return false
        return session.isConnected &&
            device.singleVideoReceiver() &&
            approved.receiver(device.deviceId, device.inetAddress) &&
            approved.receiver(device.deviceId, network.receiver) &&
            approved.matches(current.mediaId, current.localConfiguration?.uri?.toString())
    }

    fun begin(selected: MediaItem, position: Long, play: Boolean, rate: Float) {
        if (closed || now?.phase == CastPhase.RETURNING) return
        // A direct approval covers one load, even if the user advances manually or a source is
        // replaced.
        if (direct != null && (item != null || !selectionValid())) return interrupted(CHANGED)
        // A local queue command can beat the callback announcing a different
        // receiver item. Never take it over with a new LOAD.
        if (
            loaded &&
                !ownsReceiver() &&
                !(now?.phase == CastPhase.ENDED &&
                    client.mediaInfo == null &&
                    client.mediaStatus?.idleReason == MediaStatus.IDLE_REASON_FINISHED)
        )
            return lostReport(CHANGED)
        if (item == null) client.registerCallback(callback)
        if (canCommand()) runCatching { client.pause() }
        loaded = false
        waiting = false
        pendingSeek = null
        pendingPlay = null
        resolving?.cancel()
        guard?.cancel()
        source?.close()
        source = null
        item = selected
        speed = rate.coerceIn(.5f, 2f)
        val ticket = transfer.begin(selected.mediaId, position, play)
        since = SystemClock.elapsedRealtime()
        lastReportedPosition = position
        missingSince = null
        publish()
        guard =
            scope.launch {
                var ticks = 0
                while (isActive && transfer.owns(ticket)) {
                    delay(1_000)
                    if (!transfer.owns(ticket)) break
                    val phase = now?.phase
                    val elapsed = SystemClock.elapsedRealtime() - since
                    if (!selectionValid()) interrupted(CHANGED)
                    else if (offerRelay && elapsed > 45_000)
                        interrupted("Le relais n’a pas été lancé. La vidéo reste en pause.")
                    else if (
                        phase == CastPhase.LOADING && elapsed > 45_000 ||
                            phase == CastPhase.BUFFERING && elapsed > 120_000
                    )
                        interrupted(NO_REPLY)
                    else if (phase == CastPhase.PAUSED && elapsed > 15 * 60_000)
                        interrupted("Après 15 min de pause, la diffusion a été arrêtée.")
                    else if (phase != CastPhase.ENDED) {
                        if (!session.isConnected) interrupted(NO_REPLY)
                        else {
                            // A CAF connection can outlive its media. Check the current load
                            // before renewing the PC lease, even if no callback was delivered.
                            readState()
                            if (closed || !transfer.owns(ticket)) break
                            if (missingSince != null) continue
                            val current = source
                            current?.direct?.tick {
                                if (transfer.owns(ticket) && source === current)
                                    interrupted(DIRECT_LOST)
                            }
                            if (closed) break
                            if (
                                ++ticks % 5 == 0 &&
                                    current?.fromPc == true &&
                                    current.direct == null &&
                                    phase != CastPhase.PLAYING
                            )
                                app.nearby.checkPlayback(owner)
                            if (ticks % 30 == 0) keepAwake(renew = true)
                        }
                    }
                }
            }
        load(ticket, selected)
    }

    private fun load(ticket: CastTicket, selected: MediaItem) {
        val approval = direct?.takeUnless { relayAccepted }
        resolving =
            scope.launch {
                try {
                    val resolved = app.prepareCast(selected, network, captions, approval)
                    if (!transfer.owns(ticket)) {
                        resolved.close()
                        return@launch
                    }
                    source = resolved
                    if (!selectionValid()) return@launch interrupted(CHANGED)
                    val request = resolved.request(requireNotNull(now), speed, app.discreet.value)
                    pendingPlay = null
                    pendingSeek = null
                    publish()
                    client.load(request).setResultCallback { result ->
                        if (!transfer.owns(ticket) || source !== resolved) return@setResultCallback
                        if (!result.status.isSuccess && resolved.direct != null) proposeRelay()
                        else if (!result.status.isSuccess) interrupted(REFUSED)
                        else {
                            loaded = true
                            readState()
                        }
                    }
                } catch (_: CastDirectUnavailable) {
                    if (transfer.owns(ticket)) proposeRelay()
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    if (transfer.owns(ticket)) interrupted((e as? KavaError)?.message ?: REFUSED)
                }
            }
    }

    private fun proposeRelay() {
        val snapshot = now ?: return
        if (
            closed ||
                direct == null ||
                relayAccepted ||
                directStarted ||
                snapshot.phase !in setOf(CastPhase.LOADING, CastPhase.BUFFERING)
        )
            return interrupted(REFUSED)
        if (!selectionValid() || !session.isConnected) return interrupted(CHANGED)
        loaded = false
        waiting = false
        if (ownsReceiver()) runCatching { client.stop() }
        source?.close()
        source = null
        transfer.status(snapshot.ticket, CastPhase.LOADING, snapshot.position, snapshot.duration)
        offerRelay = true
        since = SystemClock.elapsedRealtime()
        publish()
    }

    fun useRelay() {
        val ticket = now?.ticket ?: return
        val selected = item ?: return
        if (closed || !offerRelay || !transfer.owns(ticket)) return
        if (!selectionValid() || !session.isConnected) return interrupted(CHANGED)
        offerRelay = false
        relayAccepted = true
        since = SystemClock.elapsedRealtime()
        publish()
        load(ticket, selected)
    }

    private fun keepAwake(renew: Boolean = false) {
        val required =
            !closed &&
                source?.shared == true &&
                (now?.phase in setOf(CastPhase.LOADING, CastPhase.BUFFERING, CastPhase.PLAYING) ||
                    source?.direct != null && now?.phase == CastPhase.PAUSED)
        if (required && (renew || wake?.isHeld == false)) wake?.acquire(65_000L)
        if (!required && wake?.isHeld == true) wake.release()
    }

    private fun lostReport(message: String) {
        // A seek may still be pending. Only the last confirmed position belongs to this item.
        transfer.seek(lastReportedPosition)
        interrupted(message, endReceiver = false)
    }

    private fun waitForReport(before: CastPlayback) {
        // The initial LOAD has a separate timeout. During playback CAF may briefly
        // clear either the status or metadata while the TV refreshes its tracks.
        if (before.phase == CastPhase.LOADING) return
        val time = SystemClock.elapsedRealtime()
        val start = missingSince
        if (start == null) missingSince = time
        else if (time - start >= REPORT_GRACE_MS) lostReport(NO_REPLY)
    }

    private fun readState() {
        val before = now ?: return
        if (
            !loaded ||
                closed ||
                before.phase == CastPhase.RETURNING ||
                before.phase == CastPhase.ENDED
        )
            return
        val status = client.mediaStatus
        val info = client.mediaInfo
        val id = source?.loadId ?: return
        if (
            info?.contentId?.let { it != id } == true ||
                status?.mediaInfo?.contentId?.let { it != id } == true
        ) {
            if (before.phase != CastPhase.LOADING)
                lostReport("Un autre média est diffusé sur la TV.")
            return
        }
        if (status == null) return waitForReport(before)
        val idle = status.playerState == MediaStatus.PLAYER_STATE_IDLE
        // Some receivers clear mediaInfo before reporting the terminal reason.
        // Never send STOP for a receiver that has already released this load.
        if (
            idle &&
                (status.idleReason == MediaStatus.IDLE_REASON_CANCELED ||
                    status.idleReason == MediaStatus.IDLE_REASON_INTERRUPTED)
        ) {
            if (info != null || before.phase != CastPhase.LOADING)
                lostReport(
                    if (status.idleReason == MediaStatus.IDLE_REASON_CANCELED) ""
                    else "La TV a arrêté la lecture."
                )
            return
        }
        // Some receivers acknowledge LOAD and only reject the URL during the initial buffering.
        // Never propose a new source once the TV has actually started or paused this video.
        if (idle && status.idleReason == MediaStatus.IDLE_REASON_ERROR) {
            if (source?.direct != null && !directStarted) return proposeRelay()
            if (info == null) return lostReport(REFUSED)
            return interrupted(REFUSED)
        }
        val finished = idle && status.idleReason == MediaStatus.IDLE_REASON_FINISHED
        if (info == null && (!finished || before.phase == CastPhase.LOADING))
            return waitForReport(before)
        val phase =
            when (status.playerState) {
                MediaStatus.PLAYER_STATE_PLAYING -> CastPhase.PLAYING
                MediaStatus.PLAYER_STATE_PAUSED -> CastPhase.PAUSED
                MediaStatus.PLAYER_STATE_LOADING,
                MediaStatus.PLAYER_STATE_BUFFERING -> CastPhase.BUFFERING
                else -> if (finished) CastPhase.ENDED else return waitForReport(before)
            }
        missingSince = null
        if (source?.direct != null && (phase == CastPhase.PLAYING || phase == CastPhase.PAUSED))
            directStarted = true
        if (!finished && (pendingSeek != null || pendingPlay != null)) return dispatch()
        val duration = client.streamDuration.takeIf { it > 0 } ?: before.duration
        val position =
            when {
                finished && duration > 0 -> duration
                // Every receiver path may report a placeholder zero while opening or buffering.
                // Keep the approved start, explicit seek or last report until playback settles.
                phase == CastPhase.BUFFERING -> before.position
                else -> client.approximateStreamPosition
            }
        if (!transfer.status(before.ticket, phase, position, duration)) return
        lastReportedPosition = requireNotNull(now).position
        if (phase != before.phase) since = SystemClock.elapsedRealtime()
        if (phase == CastPhase.PLAYING && status.playbackRate in .5..2.0)
            speed = status.playbackRate.toFloat()
        publish()
        if (finished) {
            source?.close()
            if (before.playWhenReady) owner.completed(this, advance, single = direct != null)
            if (direct != null) interrupted("")
        }
    }

    private fun publish() {
        if (closed) return
        keepAwake()
        val cast = app.cast
        val texts =
            if (!loaded || !ownsReceiver()) emptyList()
            else {
                val selected = client.mediaStatus?.activeTrackIds
                client.mediaInfo
                    ?.mediaTracks
                    .orEmpty()
                    .filter { it.type == MediaTrack.TYPE_TEXT }
                    .mapIndexed { i, track ->
                        CastText(
                            track.id,
                            (track.name ?: track.language ?: "Piste " + (i + 1)).take(80),
                            selected?.contains(track.id) == true,
                        )
                    }
            }
        val volume =
            runCatching {
                    session.volume.takeIf { it in 0.0..1.0 }?.let { (it * 100).roundToInt() }
                }
                .getOrNull()
        cast.publish(
            session,
            cast.status.value.copy(
                phase = now?.phase,
                shared = source?.shared == true,
                fromPc = source?.fromPc == true,
                subtitles = texts,
                volume = volume,
                direct = direct != null && !relayAccepted && !offerRelay,
                offerRelay = offerRelay,
                muted = runCatching { session.isMute }.getOrDefault(false),
            ),
        )
        owner.changed()
    }

    // Commands can arrive before the callback for a new buffering state. Read the
    // current receiver state here too. Zero is valid once it is actually playing or paused.
    private fun samplePosition() {
        if (pendingSeek != null) return
        when (client.mediaStatus?.playerState) {
            MediaStatus.PLAYER_STATE_PLAYING,
            MediaStatus.PLAYER_STATE_PAUSED ->
                client.approximateStreamPosition.takeIf { it >= 0L }?.let(transfer::seek)
        }
    }

    fun play(ready: Boolean) {
        val snapshot = now ?: return
        if (snapshot.phase == CastPhase.RETURNING) return
        if (snapshot.phase == CastPhase.ENDED) {
            if (ready) begin(requireNotNull(item), 0, true, speed)
            return
        }
        if (canCommand()) samplePosition()
        transfer.play(ready)
        pendingPlay = ready
        dispatch()
        publish()
    }

    fun seek(position: Long) {
        val snapshot = now ?: return
        if (snapshot.phase == CastPhase.RETURNING) return
        if (snapshot.phase == CastPhase.ENDED) {
            begin(requireNotNull(item), position, false, speed)
            return
        }
        transfer.seek(position)
        pendingSeek = now?.position
        if (loaded) dispatch()
        publish()
    }

    private fun dispatch() {
        val ticket = now?.ticket ?: return
        val current = source ?: return
        if (!canCommand() || waiting) return
        waiting = true
        val seek = pendingSeek
        val play = pendingPlay
        val action =
            if (seek != null) client.seek(MediaSeekOptions.Builder().setPosition(seek).build())
            else if (pendingPlay == true) client.play() else client.pause()
        action.setResultCallback { result ->
            if (!transfer.owns(ticket) || source !== current) return@setResultCallback
            waiting = false
            if (seek == null && pendingPlay == play) pendingPlay = null
            if (seek != null && pendingSeek == seek) pendingSeek = null
            if (!result.status.isSuccess) {
                pendingPlay = null
                pendingSeek = null
                app.cast.publish(
                    session,
                    app.cast.status.value.copy(problem = "Commande refusée par la TV."),
                )
            }
            readState()
        }
    }

    fun rate(value: Float) {
        speed = value.coerceIn(.5f, 2f)
        if (canCommand()) client.setPlaybackRate(speed.toDouble())
        publish()
    }

    fun text(id: Long?) {
        if (!canCommand()) return
        val tracks =
            client.mediaInfo
                ?.mediaTracks
                .orEmpty()
                .filter { it.type == MediaTrack.TYPE_TEXT }
                .map { it.id }
        if (id != null && id !in tracks) return
        val keep = client.mediaStatus?.activeTrackIds?.filterNot { it in tracks }.orEmpty()
        val ticket = now?.ticket ?: return
        client.setActiveMediaTracks((keep + listOfNotNull(id)).toLongArray()).setResultCallback {
            if (transfer.owns(ticket)) {
                if (!it.status.isSuccess)
                    app.cast.publish(
                        session,
                        app.cast.status.value.copy(problem = "Piste incompatible avec la TV."),
                    )
                publish()
            }
        }
    }

    fun volume(value: Int) {
        if (!canCommand()) return
        runCatching { session.volume = value.coerceIn(0, 100) / 100.0 }
        publish()
    }

    fun mute(value: Boolean) {
        if (!canCommand()) return
        runCatching { session.isMute = value }
        publish()
    }

    fun connectionLost(problem: String) {
        if (!awaitingEnd) interrupted(problem)
    }

    // CAF announces the end before supplying its reason. Revoke access immediately and wait for
    // onSessionEnded without playing locally or mistaking a deliberate stop for a network loss.
    fun ending() {
        if (closed || !transfer.returnToPhone()) return
        awaitingEnd = true
        offerRelay = false
        resolving?.cancel()
        guard?.cancel()
        source?.close()
        source = null
        publish()
        leaving =
            scope.launch {
                delay(5_000)
                interrupted(NO_REPLY, endReceiver = false)
            }
    }

    fun returnToPhone() {
        if (!canCommand()) return lostReport(STOP_UNCONFIRMED)
        samplePosition()
        if (!transfer.returnToPhone()) return
        guard?.cancel()
        publish()
        leaving =
            scope.launch {
                delay(5_000)
                interrupted(STOP_UNCONFIRMED)
            }
        runCatching {
                client.stop().setResultCallback {
                    if (it.status.isSuccess) close(true, "", true)
                    else interrupted(STOP_UNCONFIRMED)
                }
            }
            .onFailure { interrupted(STOP_UNCONFIRMED) }
        source?.close()
    }

    fun interrupted(problem: String, endReceiver: Boolean = true) =
        close(false, problem, endReceiver)

    private fun close(confirmed: Boolean, problem: String, endReceiver: Boolean) {
        if (closed) return
        closed = true
        resolving?.cancel()
        leaving?.cancel()
        guard?.cancel()
        runCatching { client.unregisterCallback(callback) }
        val stop = endReceiver && ownsReceiver()
        if (stop && !confirmed) runCatching { client.stop() }
        source?.close()
        source = null
        keepAwake()
        val resume = transfer.release(confirmed)
        app.cast.disconnected(session, stop, problem)
        owner.restore(this, resume)
    }
}
