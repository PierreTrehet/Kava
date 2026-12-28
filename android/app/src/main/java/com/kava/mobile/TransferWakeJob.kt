package com.kava.mobile

import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import kotlinx.coroutines.Job
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.withLock

/**
 * JobScheduler may defer the start. Its worker uses the very same queue lock as the foreground
 * service.
 */
class TransferWakeJob : JobService() {
    private var running: Job? = null

    override fun onStartJob(params: JobParameters): Boolean {
        val app = application as Kava
        running =
            app.scope.launch {
                app.recovered.await()
                val transfers = app.transfers
                transfers.pump.withLock {
                    val reason = transfers.blocked()
                    if (reason.isNotEmpty()) {
                        app.catalog.defer(reason)
                        jobFinished(params, false)
                        schedule(app, replace = true)
                        return@launch
                    }
                    if (app.catalog.resumeScheduled() > 0)
                        coroutineScope {
                            val monitor = launch {
                                while (true) {
                                    delay(10_000)
                                    val blocked = transfers.blocked()
                                    if (blocked.isNotEmpty()) {
                                        transfers.defer(blocked)
                                        break
                                    }
                                }
                            }
                            try {
                                TransferPump(app, this) { _, _, _, _ -> }.drain()
                            } finally {
                                monitor.cancel()
                            }
                        }
                }
                jobFinished(params, false)
                if (app.catalog.deferredCount() > 0) schedule(app, replace = true)
            }
        return true
    }

    override fun onStopJob(params: JobParameters): Boolean {
        val app = application as Kava
        val previous = running
        running = null
        previous?.cancel()
        app.scope.launch {
            previous?.join()
            val reason =
                app.transfers.blocked().ifBlank {
                    "Android réévaluera le transfert dès que possible."
                }
            app.catalog.deferInterruptedJob(reason)
            app.transfers.scheduleIfNeeded()
        }
        return true
    }

    companion object {
        private const val ID = 7230

        internal fun schedule(app: Kava, replace: Boolean = false) {
            val system = app.getSystemService(JobScheduler::class.java)
            val options = app.options.value
            if (!replace && system.getPendingJob(ID) != null) return
            val network =
                if (options.unmetered) JobInfo.NETWORK_TYPE_UNMETERED else JobInfo.NETWORK_TYPE_ANY
            val wait = options.window.minutesUntilOpen(minuteOfDay())
            val job =
                JobInfo.Builder(ID, ComponentName(app, TransferWakeJob::class.java))
                    .setRequiredNetworkType(network)
                    .setRequiresCharging(options.window.charging)
                    .setMinimumLatency(wait * 60_000L)
                    .build()
            system.schedule(job)
        }
    }
}
