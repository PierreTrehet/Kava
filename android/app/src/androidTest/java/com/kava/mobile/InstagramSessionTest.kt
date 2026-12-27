package com.kava.mobile

import android.webkit.CookieManager
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test

class InstagramSessionTest {
    // Run the two phases in separate instrumentations on a dedicated emulator.
    // Stop the app after the browser saved its cookie and before the login poll.
    @Test
    fun persistentSessionSurvivesRestartBeforeConfirmation() = runBlocking {
        val phase = InstrumentationRegistry.getArguments().getString("kavaInstagramRestart")
        assumeTrue(BuildConfig.DEBUG && phase in listOf("prepare", "verify"))
        val app = InstrumentationRegistry.getInstrumentation().targetContext.applicationContext as Kava
        val manager = withContext(Dispatchers.Main) { CookieManager.getInstance() }
        val session = app.instagram
        if (phase == "prepare") {
            assumeTrue(instagramJar(manager.getCookie(INSTAGRAM).orEmpty()) == null)
            withContext(Dispatchers.Main) { session.forget() }
            session.beginLogin()
            assertFalse(session.connected())
            manager.setCookie(
                INSTAGRAM,
                "sessionid=kava_restart_fixture; Domain=.instagram.com; Path=/; Max-Age=3600; Secure; HttpOnly",
            )
            manager.flush()
            return@runBlocking
        }
        // Do not modify a real session, even if this test is run accidentally.
        check(manager.getCookie(INSTAGRAM).orEmpty().split(';').any {
            it.trim() == "sessionid=kava_restart_fixture"
        })
        try {
            assertTrue(session.connected())
            assertTrue(InstagramSession(app).connected())
            session.withCookies("${INSTAGRAM}stories/demo/42/") { assertEquals("--cookies", it.first()) }
        } finally {
            withContext(Dispatchers.Main) { session.forget() }
        }
        assertFalse(InstagramSession(app).connected())
    }

    @Test
    fun localSessionIsScopedAndRemovedOnFailureAndSignOut() = runBlocking {
        assumeTrue(BuildConfig.DEBUG && InstrumentationRegistry.getArguments().getString("kavaGestures") == "yes")
        val app = InstrumentationRegistry.getInstrumentation().targetContext.applicationContext as Kava
        val account = app.instagram
        val cookieManager = withContext(Dispatchers.Main) { CookieManager.getInstance() }
        assumeTrue(cookieManager.getCookie(INSTAGRAM).isNullOrEmpty())
        val link = "${INSTAGRAM}stories/synthetic/123/"
        val collection = checkNotNull(Links.storyCollection(link))
        try {
            cookieManager.setCookie(INSTAGRAM, "sessionid=synthetic; Domain=.instagram.com; Path=/; Secure; HttpOnly")
            assertFalse(account.connected())
            assertTrue(account.confirm())
            assertTrue(account.connected())
            assertTrue(InstagramSession(app).connected())
            account.withCookies("https://example.org/?link=$link") { args -> assertTrue(args.isEmpty()) }
            for (url in listOf(link, collection)) {
                var job: File? = null
                try {
                    account.withCookies(url) { args ->
                        assertEquals("--cookies", args.first())
                        val file = File(args[1])
                        job = file
                        assertTrue(file.canonicalPath.startsWith(app.noBackupFilesDir.canonicalPath + "/"))
                        assertTrue(file.readText().contains("\tsessionid\tsynthetic\n"))
                        assertEquals("--plugin-dirs", args[2])
                        val plugin = File(args[3], "kava/yt_dlp_plugins/extractor/kava_stories.py")
                        assertTrue(plugin.canonicalPath.startsWith(checkNotNull(file.parentFile).canonicalPath + "/"))
                        assertTrue(plugin.isFile)
                        assertEquals("kava:instagram:story", args.last())
                        throw KavaError("Simulated failure")
                    }
                } catch (_: KavaError) {
                    val file = checkNotNull(job)
                    assertFalse(file.exists())
                    assertFalse(checkNotNull(file.parentFile).exists())
                }
            }
            for (other in listOf("${INSTAGRAM}stories/highlights/12/", "${INSTAGRAM}reel/demo/")) {
                account.withCookies(other) { args -> assertEquals(2, args.size) }
            }
        } finally {
            withContext(Dispatchers.Main) { account.forget() }
        }
        assertFalse(account.connected())
        assertFalse(cookieManager.getCookie(INSTAGRAM).orEmpty().contains("sessionid="))
        account.withCookies(link) { args -> assertTrue(args.isEmpty()) }
    }
}
