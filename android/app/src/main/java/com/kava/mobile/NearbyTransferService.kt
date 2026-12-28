package com.kava.mobile

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.IBinder
import android.os.PowerManager
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import java.util.concurrent.atomic.AtomicReference
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.async

internal class NearbyWork(
    val run: suspend ((NearbyStep) -> Unit) -> Unit,
    val stop: () -> Unit,
    val finished: (Throwable?) -> Unit,
)

// Intents contain no catalogue, network address, credential or filesystem location.
// The resumable selection lives separately in the private profile.
class NearbyTransferService : Service() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val notices by lazy { getSystemService(NotificationManager::class.java) }
    private val wake by lazy {
        getSystemService(PowerManager::class.java)
            .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Kava:Nearby")
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        notices.createNotificationChannel(
            NotificationChannel(CHANNEL, "Transferts avec le PC", NotificationManager.IMPORTANCE_LOW)
        )
    }

    private fun notice(step: NearbyStep): Notification {
        val flags = PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        val launch = packageManager.getLaunchIntentForPackage(packageName)
        val open = PendingIntent.getActivity(this, 46, launch, flags)
        val stop = PendingIntent.getService(this, 47, Intent(this, javaClass).setAction(PAUSE), flags)
        val percent = if (step.total > 0) (step.done.toDouble() * 100 / step.total).toInt().coerceIn(0, 100) else 0
        return NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_transfer)
            .setContentTitle("Kava · ${step.title}")
            .setContentText(if (step.total > 0) "$percent % · ${fileSize(step.total)}" else "Mes appareils")
            .setOnlyAlertOnce(true).setOngoing(true)
            .setCategory(NotificationCompat.CATEGORY_PROGRESS)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setProgress(100, percent, step.total <= 0)
            .setContentIntent(open).addAction(0, "Suspendre", stop)
            .build()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == PAUSE) {
            pause()
            stopSelf()
            return START_NOT_STICKY
        }
        val work = pending.get()
        if (work == null) {
            stopSelf()
            return START_NOT_STICKY
        }
        try {
            ServiceCompat.startForeground(
                this, NOTICE, notice(NearbyStep("Connexion au PC")),
                ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC,
            )
            wake.acquire(6 * 60 * 60 * 1000L)
        } catch (failure: Exception) {
            if (pending.compareAndSet(work, null)) work.finished(failure)
            stopSelf()
            return START_NOT_STICKY
        }
        val task = scope.async {
            var last = 0L
            work.run { step ->
                val now = android.os.SystemClock.elapsedRealtime()
                if (now - last >= 500) {
                    last = now
                    if (notices.areNotificationsEnabled()) {
                        runCatching { notices.notify(NOTICE, notice(step)) }
                    }
                }
            }
        }
        task.invokeOnCompletion { error ->
            if (pending.compareAndSet(work, null)) work.finished(error)
            stopSelfResult(startId)
        }
        return START_NOT_STICKY
    }

    override fun onTimeout(startId: Int, fgsType: Int) {
        pause()
        stopSelf()
    }

    override fun onDestroy() {
        scope.cancel()
        if (wake.isHeld) wake.release()
        super.onDestroy()
    }

    companion object {
        private const val CHANNEL = "nearby"
        private const val NOTICE = 104
        private const val PAUSE = "com.kava.mobile.NEARBY_PAUSE"
        private val pending = AtomicReference<NearbyWork?>()

        internal fun start(app: Kava, work: NearbyWork) {
            if (!pending.compareAndSet(null, work)) throw NearbyProblem("Un échange est déjà en cours.")
            try { ContextCompat.startForegroundService(app, Intent(app, NearbyTransferService::class.java)) }
            catch (failure: Exception) {
                pending.compareAndSet(work, null)
                throw failure
            }
        }

        internal fun pause() {
            pending.get()?.stop?.invoke()
        }
    }
}
