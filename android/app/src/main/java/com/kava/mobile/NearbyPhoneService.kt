package com.kava.mobile

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.IBinder
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import java.io.IOException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.update

internal data class NearbyPhoneStatus(
    val total: Int, val checked: Int = 0, val published: Int = 0, val webStreaming: Boolean? = null,
)

// One user-initiated publication, independent of transfers, playback and Cast.
// A fresh process has no pending session and cannot reactivate a saved selection.
class NearbyPhoneService : Service() {
    private val app get() = application as Kava
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private var work: NearbyPhoneSession? = null

    override fun onBind(intent: Intent?): IBinder? = null

    private fun notice(session: NearbyPhoneSession): android.app.Notification {
        val flags = PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        val launch = packageManager.getLaunchIntentForPackage(packageName)
        val open = PendingIntent.getActivity(this, 48, launch, flags)
        val stop = PendingIntent.getService(this, 49,
            Intent(this, javaClass).setAction(STOP).putExtra(TICKET, session.ticket), flags)
        return NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_transfer)
            .setContentTitle("Kava · Streaming vers le PC")
            .setContentText(if (session.wholeLibrary) "Titres actuels et futurs, sauf exclusions."
                else "Seuls les titres choisis sont accessibles.")
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setOnlyAlertOnce(true).setOngoing(true)
            .setContentIntent(open).addAction(0, "Arrêter", stop).build()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val session = current
        if (session == null) {
            stopSelfResult(startId)
            return START_NOT_STICKY
        }
        if (intent?.getStringExtra(TICKET) != session.ticket) return START_NOT_STICKY
        if (intent.action == STOP) {
            stop(app, session)
            stopSelfResult(startId)
            return START_NOT_STICKY
        }
        if (work === session) return START_NOT_STICKY
        work = session
        try {
            getSystemService(NotificationManager::class.java).createNotificationChannel(
                NotificationChannel(CHANNEL, "Streaming vers le PC", NotificationManager.IMPORTANCE_LOW)
            )
            ServiceCompat.startForeground(
                this, NOTICE, notice(session), ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE,
            )
        } catch (error: Exception) {
            stop(app, session, error)
            stopSelfResult(startId)
            return START_NOT_STICKY
        }
        val task = scope.async {
            session.run(
                progress = { n, total -> update(app, session) {
                    it.copy(checked = n, total = total, webStreaming = session.webStreaming)
                } },
                published = { n -> update(app, session) { it.copy(published = n) } },
            )
        }
        session.job = task
        task.invokeOnCompletion { error ->
            finished(app, session, error)
            stopSelfResult(startId)
        }
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        work?.let { finished(app, it, null) }
        scope.cancel()
        super.onDestroy()
    }

    companion object {
        private const val NOTICE = 105
        private const val CHANNEL = "nearby-streaming"
        private const val TICKET = "ticket"
        private const val STOP = "com.kava.mobile.PHONE_STREAM_STOP"
        @Volatile private var current: NearbyPhoneSession? = null

        internal fun artworkChanged(id: String) {
            current?.artworkChanged(id)
        }

        @Synchronized
        private fun update(
            app: Kava, session: NearbyPhoneSession,
            change: (NearbyPhoneStatus) -> NearbyPhoneStatus,
        ) {
            if (current === session) app.nearby.ui.update {
                it.copy(phone = change(it.phone ?: NearbyPhoneStatus(session.count)))
            }
        }

        @Synchronized
        private fun finished(app: Kava, session: NearbyPhoneSession, error: Throwable?) {
            if (!session.frozen) stop(app, session, error)
        }

        @Synchronized
        internal fun prepare(app: Kava, publish: Boolean): NearbyPhoneSession? {
            val previous = current ?: return null
            if (!publish || (app.nearby.ui.value.phone?.published ?: 0) == 0) {
                stop(app)
                return null
            }
            previous.freeze()
            update(app, previous) { NearbyPhoneStatus(previous.count) }
            return previous
        }

        @Synchronized
        internal fun start(app: Kava, session: NearbyPhoneSession, previous: NearbyPhoneSession?) {
            if (current !== previous) {
                // Stop was requested while the new selection was being saved.
                session.cancel()
                return
            }
            current = session
            update(app, session) { NearbyPhoneStatus(session.count) }
            try {
                ContextCompat.startForegroundService(
                    app, Intent(app, NearbyPhoneService::class.java).putExtra(TICKET, session.ticket)
                )
            } catch (failure: Exception) {
                stop(app, session, failure)
            }
        }

        @Synchronized
        internal fun stop(app: Kava, expected: NearbyPhoneSession? = null, error: Throwable? = null) {
            val session = current ?: return
            if (expected != null && expected !== session) return
            current = null
            session.cancel()
            val message = when (error) {
                null -> "Streaming arrêté. Les titres restent sur ce téléphone."
                is NearbyProblem -> error.message.orEmpty()
                is IOException -> "Streaming interrompu. Vérifie la connexion et le partage sur le PC."
                else -> "Streaming interrompu. Ouvre Kava pour réessayer."
            }
            val connectionLost = error is IOException && error !is NearbyProblem &&
                (error !is NearbyHttp || error.code == 401)
            app.nearby.ui.update { it.copy(
                phone = null, connected = it.connected && !connectionLost,
                error = if (error != null) message else "",
                info = if (error == null) message else "",
                notice = if (it.visible) "" else message,
            ) }
        }
    }
}
