package com.kava.mobile

import android.os.SystemClock
import android.view.View
import android.view.ViewGroup
import android.webkit.WebView
import androidx.core.view.children
import androidx.test.core.app.ActivityScenario
import androidx.test.platform.app.InstrumentationRegistry
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import org.junit.Assert.fail
import org.junit.Assume.assumeTrue
import org.junit.Test

/** Opt-in on a clean test device. No account, form values or session data. */
class InstagramLoginTest {
    private fun View.webView(): WebView? = when (this) {
        is WebView -> this
        is ViewGroup -> children.firstNotNullOfOrNull { it.webView() }
        else -> null
    }

    @Test
    fun officialPageExposesUsableControlsAfterTheSplash() {
        assumeTrue(
            BuildConfig.DEBUG &&
                InstrumentationRegistry.getArguments().getString("kavaInstagram") == "yes"
        )
        ActivityScenario.launch(InstagramActivity::class.java).use { scenario ->
            val start = SystemClock.elapsedRealtime()
            while (SystemClock.elapsedRealtime() - start < 32_000) {
                val done = CountDownLatch(1)
                var ready = false
                scenario.onActivity { activity ->
                    val web = activity.window.decorView.webView() ?: return@onActivity
                    // Fields can exist in the accessibility tree yet be clipped by a zero-height
                    // container. Check hit testing, without inspecting any field's value.
                    web.evaluateJavascript(
                        """
                        (() => {
                            const fields = document.querySelectorAll('input:not([type=hidden]):enabled');
                            return Array.from(fields).filter(field => {
                                const r = field.getBoundingClientRect();
                                return r.width > 24 && r.height > 12 &&
                                    document.elementFromPoint(r.left + 6, r.top + 6) === field;
                            }).length >= 2;
                        })()
                        """.trimIndent()
                    ) {
                        ready = it == "true"
                        done.countDown()
                    }
                }
                if (done.await(1, TimeUnit.SECONDS) && ready) return
                SystemClock.sleep(500)
            }
            fail("The page did not expose two visible, tappable fields")
        }
    }
}
