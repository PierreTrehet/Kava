package com.kava.mobile

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class TransferPolicyTest {
    @Test
    fun wrongCpuExplainsTheUniversalApkWithoutPrintingTheLocalRuntimePath() {
        val output =
            """CANNOT LINK EXECUTABLE "/system/bin/ndk_translation_program_runner_binfmt_misc_arm64": "/data/isolated/private/ffmpeg/usr/lib/libandroid.so" is for EM_AARCH64 (183) instead of EM_X86_64 (62)"""
        for (instagram in listOf(false, true)) {
            val failure = engineError(output, instagram)
            val message = failure.message.orEmpty()
            assertTrue(message, message.contains("APK universel"))
            assertTrue(message, message.contains("ARM64") && message.contains("x86"))
            assertFalse(message, message.contains('/') || message.contains("private"))
            assertFalse(failure.verificationRequired)
        }
        val missing = engineError("CANNOT LINK EXECUTABLE: libexample.so not found")
        assertFalse(missing.message.orEmpty().contains("ARM64"))
    }

    @Test
    fun apkRecommendationAvoidsEmulatedArchitecturesAndDiagnosesOnlyTheKnownMismatch() {
        assertTrue(apkAdvice(listOf("arm64-v8a", "armeabi-v7a")).contains("APK ARM64"))
        for (abis in listOf(listOf("x86_64", "arm64-v8a"), listOf("armeabi-v7a"), emptyList()))
            assertTrue(apkAdvice(abis).contains("APK universel"))
        assertFalse(apkAdvice(listOf("private")).contains("private"))
        val mismatch =
            engineError("CANNOT LINK EXECUTABLE: for EM_AARCH64 (183) instead of EM_X86_64 (62)")
        val report = diagnostic("Analyse", mismatch.message.orEmpty(), "invalid-private-engine")
        assertTrue(report, report.contains("APK universel"))
        assertFalse(report.contains("private"))
        assertFalse(diagnostic("Analyse", "Vérifie le moteur", "2026.12.12").contains("APK universel"))
    }

    @Test
    fun estimatedSourceWeightCanUseDurationAndBitrateWithoutPretendingToBeExact() {
        val value =
            JSONObject(
                """{"duration":8,"formats":[{"ext":"mp4","vcodec":"avc1","acodec":"aac","format_id":"360","height":360,"tbr":1000,"url":"https://cdn.test/video"}]}"""
            )
        val preview = parsePreview("https://example.org/film", value)
        val estimate =
            estimateTransfer(
                preview.items.map { it.withPlan(preview.streamPlan(DownloadChoice())) }
            )
        assertEquals(1_000_000L, estimate.known)
        assertEquals(0, estimate.unknown)
    }

    @Test
    fun ambiguousResponseDoesNotClaimThatTheCreatorDeletedThePost() {
        val reason = engineError("ERROR: [twitter] Video unavailable").message.orEmpty()
        assertFalse("supprim" in reason)
        assertTrue("accès" in reason || "incertain" in reason)
    }

    @Test
    fun authenticatedEnclosuresDoNotBecomeReusableSourcePages() {
        val result =
            parsePreview(
                "https://example.org/collection",
                JSONObject(
                    """{"entries":[{"_type":"url","url":"https://cdn.test/asset?token=private","id":"abc","title":"Episode"}]}"""
                ),
            )
        val entry = result.items.single()
        assertEquals("https://example.org/collection", entry.url)
        assertEquals("abc", entry.sourcePart)
        assertEquals(1, entry.playlistIndex)
    }
}
