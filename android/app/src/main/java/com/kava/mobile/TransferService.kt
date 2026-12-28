package com.kava.mobile

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.os.IBinder
import android.os.PowerManager
import android.os.SystemClock
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

/**
 * One foreground service, one FIFO consumer. A new start can arrive while a previous drain is
 * checking for work. stopSelfResult keeps that start alive.
 */
class TransferService : Service() {
    private val app
        get() = application as Kava

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val pump get() = app.transfers.pump
    @Volatile private var refreshNotice: (() -> Unit)? = null
    private val network by lazy { getSystemService(ConnectivityManager::class.java) }
    private val notices by lazy { getSystemService(NotificationManager::class.java) }
    private val wake by lazy {
        getSystemService(PowerManager::class.java)
            .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Kava:Transfer")
    }
    private val monitor =
        object : ConnectivityManager.NetworkCallback() {
            override fun onCapabilitiesChanged(network: Network, caps: NetworkCapabilities) =
                checkNetwork()

            override fun onLost(network: Network) = checkNetwork()

            private fun checkNetwork() {
                scope.launch {
                    app.transfers.blocked().takeIf { it.isNotEmpty() }?.let { app.transfers.defer(it) }
                }
            }
        }

    override fun onCreate() {
        super.onCreate()
        notices.createNotificationChannel(
            NotificationChannel(CHANNEL, "Transferts", NotificationManager.IMPORTANCE_LOW)
        )
        network.registerDefaultNetworkCallback(monitor)
        scope.launch {
            // Large merge and publication steps may not emit progress for a long time.
            app.discreet.collect { runCatching { refreshNotice?.invoke() } }
        }
        scope.launch {
            while (true) {
                kotlinx.coroutines.delay(15000)
                app.transfers.blocked().takeIf { it.isNotEmpty() }?.let { app.transfers.defer(it) }
            }
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == PAUSE) {
            scope.launch {
                app.transfers.pauseAll()
                stopSelfResult(startId)
            }
            return START_NOT_STICKY
        }
        try {
            ServiceCompat.startForeground(
                this,
                NOTICE,
                notice("Préparation…"),
                ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC,
            )
        } catch (_: IllegalStateException) {
            app.scope.launch {
                app.transfers.pauseAll("Android a interrompu le service. Reprends depuis Kava.")
            }
            stopSelfResult(startId)
            return START_NOT_STICKY
        }
        if (!wake.isHeld) wake.acquire(6 * 60 * 60 * 1000L)
        scope.launch {
            pump.withLock {
                try {
                    app.recovered.await()
                    TransferPump(app, scope) { title, progress, remaining, pause ->
                        val render = { notices.notify(NOTICE, notice(title, progress, remaining, pause)) }
                        refreshNotice = render
                        render()
                    }.drain()
                } finally {
                    stopSelfResult(startId)
                }
            }
        }
        return START_NOT_STICKY
    }

    private fun notice(
        title: String,
        progress: Progress? = null,
        remaining: Int = 0,
        canPause: Boolean = true,
    ): Notification {
        val flags = PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        val open =
            PendingIntent.getActivity(
                this,
                0,
                packageManager.getLaunchIntentForPackage(packageName),
                flags,
            )
        val pending =
            PendingIntent.getService(
                this,
                1,
                Intent(this, TransferService::class.java).setAction(PAUSE),
                flags,
            )
        val text =
            listOfNotNull(
                    progress?.percent?.takeIf { it >= 0 }?.let { "$it %" },
                    progress?.speed?.takeIf { it > 0 }?.let { "${fileSize(it)}/s" },
                    if (remaining > 0) "$remaining en attente" else null,
                )
                .joinToString(" · ")
        return NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_transfer)
            .setContentTitle(if (app.discreet.value) "Kava · Transfert" else title)
            .setContentIntent(open)
            .setCategory(NotificationCompat.CATEGORY_PROGRESS)
            .setOnlyAlertOnce(true)
            .setOngoing(true)
            .setContentText(text.ifEmpty { "Kava" })
            .setProgress(
                100,
                progress?.percent?.coerceAtLeast(0) ?: 0,
                (progress?.percent ?: -1) < 0,
            )
            .apply { if (canPause) addAction(0, "Tout mettre en pause", pending) }
            .build()
    }

    override fun onTimeout(startId: Int, fgsType: Int) {
        app.scope.launch { app.transfers.pauseAll("Limite Android atteinte. Reprends dans Kava.") }
        stopSelf()
    }

    override fun onDestroy() {
        scope.cancel()
        runCatching { network.unregisterNetworkCallback(monitor) }
        if (wake.isHeld) wake.release()
        super.onDestroy()
    }

    companion object {
        private const val CHANNEL = "downloads"
        private const val NOTICE = 100
        private const val PAUSE = "com.kava.mobile.PAUSE"
    }
}

internal class TransferPump(
    private val app: Kava,
    private val scope: CoroutineScope,
    private val notify: (String, Progress?, Int, Boolean) -> Unit,
) {
    suspend fun drain() {
        val transfers = app.transfers
        while (true) {
            currentCoroutineContext().ensureActive()
            val media = app.catalog.next() ?: return
            val reason = transfers.blocked()
            if (reason.isNotEmpty()) {
                transfers.defer(reason)
                return
            }
            val worker = scope.launch(start = CoroutineStart.LAZY) { download(media) }
            transfers.active = media.id to worker
            try {
                worker.start()
                worker.join()
            } finally {
                if (transfers.active?.second == worker) {
                    transfers.active = null
                    transfers.progress.value = null
                }
            }
        }
    }

    private suspend fun download(media: Media) {
        val db = app.catalog
        val files = app.files
        val transfers = app.transfers
        try {
            if (db.claim(media.id) != 1) return
            val remaining = db.waiting()
            notify(media.title, null, remaining, true)
            var lastUpdate = 0L
            var lastPersisted = 0L
            val update: (Progress) -> Unit = { progress ->
                val now = SystemClock.elapsedRealtime()
                if (now - lastUpdate > 450 || progress.percent == 100) {
                    lastUpdate = now
                    transfers.progress.value = Running(media.id, progress)
                    notify(media.title, progress, remaining, true)
                }
                if (now - lastPersisted > 1800) {
                    lastPersisted = now
                    scope.launch { db.progress(media.id, progress.percent) }
                }
            }
            if (estimateTransfer(listOf(media.candidate())).insufficient(app.filesDir.freeForWork.takeIf { it > 0 } ?: -1))
                throw KavaError("Espace insuffisant. Réduis la qualité ou libère de la place.")
            val directory = files.directory(media.id)
            val (file, info) =
                if (media.progressive) {
                    app.streams.restore(media).download(directory, update)
                } else app.engine.download(media.candidate(), media.choice(), directory, update)
            notify("Enregistrement de ${info.title}", null, 0, false)
            files.publish(media, file, info)
        } catch (cancel: CancellationException) {
            withContext(NonCancellable) {
                val current = db.get(media.id)
                if (current?.phase == Phase.SAVING) files.recoverPublication(current)
                // A quick resume may have queued a replacement while the old child was exiting.
                else db.interrupted(media.id)
            }
            throw cancel
        } catch (error: Exception) {
            val current = db.get(media.id)
            if (current?.phase == Phase.SAVING && current.uri != null)
                files.recoverPublication(current, error.userMessage())
            else db.fail(media.id, error.userMessage())
        } finally {
            if (media.progressive || media.id in app.streams.sessions)
                withContext(NonCancellable) {
                    if (db.get(media.id)?.ready == true) app.streams.published(media.id)
                }
            withContext(NonCancellable + Dispatchers.IO) {
                val current = db.get(media.id)
                if (current == null || current.ready) files.directory(media.id).deleteRecursively()
            }
        }
    }

}
