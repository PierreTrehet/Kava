@file:androidx.annotation.OptIn(androidx.media3.common.util.UnstableApi::class)

package com.kava.mobile

import android.content.ComponentName
import android.media.browse.MediaBrowser as SystemBrowser
import androidx.media3.session.MediaBrowser
import androidx.media3.session.SessionToken
import androidx.test.platform.app.InstrumentationRegistry
import com.google.common.util.concurrent.ListenableFuture
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import org.junit.Assert.*
import org.junit.Test

/** Exercises Media3 IPC on the dedicated QA profile. It does not replace a car head unit test. */
class CarLibraryDeviceTest {
    private suspend fun <T> ask(block: () -> ListenableFuture<T>): T =
        withContext(Dispatchers.Main) { block() }.get(15, TimeUnit.SECONDS)

    @Test
    fun systemBrowserCanBindBeforeItsRealIdentityIsKnown() = runBlocking {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val result = CompletableDeferred<List<String>>()
        lateinit var client: SystemBrowser
        val callback = object : SystemBrowser.ConnectionCallback() {
            override fun onConnected() {
                client.subscribe(client.root, object : SystemBrowser.SubscriptionCallback() {
                    override fun onChildrenLoaded(parentId: String, children: List<SystemBrowser.MediaItem>) {
                        result.complete(children.mapNotNull { it.mediaId })
                    }

                    override fun onError(parentId: String) {
                        result.completeExceptionally(AssertionError("No access to the root"))
                    }
                })
            }

            override fun onConnectionFailed() {
                result.completeExceptionally(AssertionError("Could not bind the system browser"))
            }
        }
        withContext(Dispatchers.Main) {
            client = SystemBrowser(context, ComponentName(context, PlaybackService::class.java), callback, null)
            client.connect()
        }
        try {
            assertEquals(
                listOf(CarCatalog.FAVORITES, CarCatalog.PLAYLISTS, CarCatalog.RESUME),
                withTimeout(10_000) { result.await() },
            )
        } finally {
            withContext(Dispatchers.Main) { client.disconnect() }
        }
    }

    @Test
    fun browserSeesOnlyAudioDirectoriesAndNeverGetsAnExternalUri() = runBlocking {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val app = context.applicationContext as Kava
        val previous = app.discreet.value
        val token = SessionToken(context, ComponentName(context, PlaybackService::class.java))
        val browser = ask { MediaBrowser.Builder(context, token).buildAsync() }
        try {
            app.discreet.value = false
            val root = requireNotNull(ask { browser.getLibraryRoot(null) }.value)
            assertEquals(CarCatalog.ROOT, root.mediaId)
            val folders =
                requireNotNull(ask { browser.getChildren(root.mediaId, 0, 10, null) }.value)
            assertEquals(
                listOf(CarCatalog.FAVORITES, CarCatalog.PLAYLISTS, CarCatalog.RESUME),
                folders.map { it.mediaId },
            )
            assertTrue(
                folders.all {
                    it.mediaMetadata.isBrowsable == true && it.mediaMetadata.isPlayable == false
                }
            )
            for (folder in folders) {
                val entries =
                    requireNotNull(ask { browser.getChildren(folder.mediaId, 0, 60, null) }.value)
                assertTrue(entries.all { it.localConfiguration == null })
                assertTrue(
                    entries.none {
                        it.mediaMetadata.mediaType ==
                            androidx.media3.common.MediaMetadata.MEDIA_TYPE_VIDEO
                    }
                )
            }
            assertNull(ask { browser.getItem("content://example/forbidden") }.value)
            app.discreet.value = true
            assertNull(ask { browser.getChildren(root.mediaId, 0, 10, null) }.value)
        } finally {
            app.discreet.value = previous
            withContext(Dispatchers.Main) { browser.release() }
        }
    }
}
