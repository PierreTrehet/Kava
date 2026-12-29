package com.kava.mobile

import androidx.test.platform.app.InstrumentationRegistry
import java.io.ByteArrayInputStream
import java.io.File
import java.io.IOException
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class NearbyCatalogReaderTest {
    @Test fun webPlaybackDoesNotPersistTheLocatorOrEraseIndependentRights() {
        val dir = java.nio.file.Files.createTempDirectory(
            InstrumentationRegistry.getInstrumentation().targetContext.cacheDir.toPath(), "web-library",
        ).toFile()
        try {
            val profile = NearbyProfile(dir, true)
            val live = "https://example.org/play-only"
            val offered = "https://example.org/offered"
            fun item(key: String) = JSONObject().put("id", key.repeat(32)).put("version", "c".repeat(64))
                .put("kind", "video").put("title", "Lien du PC").put("size", 0L).put("seconds", 32)
                .put("stream", false).put("streaming", true)
                .put("webStream", JSONObject().put("url", live))
            val rows = JSONArray().put(item("a")).put(item("b").put("shared", true).put("link", offered))
            val listing = JSONObject().put("version", 1).put("updated", 9L)
                .put("items", rows).put("policy", JSONObject())
                .put("lists", JSONArray()).put("batches", JSONArray())
            val result = profile.receiveCatalog(listing.toString().byteInputStream())
            assertTrue(result.browsable.all { it.webCandidate?.url == live })
            val cached = profile.readCatalog()
            assertTrue(cached.items.values.none { it.webCandidate != null })
            assertEquals(offered, cached.shared.single().candidate?.url)
            assertTrue(live !in File(dir, "catalog.json").readText())
        } finally { dir.deleteRecursively() }
    }

    @Test fun partialRefreshKeepsThePreviousCatalogueAndChecksRowsBeforeCommitting() {
        val dir = java.nio.file.Files.createTempDirectory(
            InstrumentationRegistry.getInstrumentation().targetContext.cacheDir.toPath(), "nearby-catalog",
        ).toFile()
        try {
            val listing = JSONObject().put("version", 1).put("updated", 9182736450L)
                .put("policy", JSONObject().put("stream", true))
                .put("lists", JSONArray()).put("batches", JSONArray())
            val item = JSONObject().put("id", "a".repeat(32)).put("version", "b".repeat(64))
                .put("title", "Découvrir — 音声").put("kind", "audio")
                .put("size", 4_294_967_500L).put("seconds", 22L).put("format", "mp3")
                .put("stream", true).put("shared", true).put("artwork", true)
                .put("tags", JSONArray().put("Été")).put("favorite", false)
                .put("position", JSONObject().put("millis", 4821L).put("updatedAt", 6000L))
            val items = JSONArray().put(item)
            listing.put("items", items)
            val initial = NearbyCatalog.parse(listing)
            val bytes = listing.toString().toByteArray()
            val profile = NearbyProfile(dir, true)
            val cached = File(dir, "catalog.json")
            assertEquals(initial, profile.receiveCatalog(bytes.inputStream()))
            assertEquals(initial, profile.readCatalog())
            val broken = object : ByteArrayInputStream(bytes) {
                override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
                    if (pos > 0) throw IOException("Disconnected")
                    return super.read(buffer, offset, minOf(length, 170))
                }
            }
            assertTrue(runCatching { profile.receiveCatalog(broken) }.isFailure)
            items.put(item)
            for (invalid in listOf("[]", "{}", String(bytes) + "[]", listing.toString())) {
                assertTrue(runCatching { profile.receiveCatalog(invalid.byteInputStream()) }.isFailure)
                assertEquals(initial, profile.readCatalog())
            }
            assertTrue(cached.readBytes().contentEquals(bytes))
            val temporary = NearbyProfile(File(dir,"temporary"),false)
            assertEquals(initial, temporary.receiveCatalog(bytes.inputStream()))
            assertTrue(!File(dir,"temporary/catalog.json").exists())
        } finally { dir.deleteRecursively() }
    }
}
