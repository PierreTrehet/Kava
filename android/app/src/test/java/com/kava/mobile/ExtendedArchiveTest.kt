package com.kava.mobile

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class ExtendedArchiveTest {
    private val first =
        """{"version":1,"format":"Kava.Library","folder":"","folders":[],"playlists":[{"name":"Mes cours","files":[]}]}"""
    private val objectState =
        """{"key":"documents|cours/été.mp4","size":1337,"favorite":true,"position":3120,"lastPlayed":333,"tags":["été"],"marks":[{"name":"Introduction","start":123,"end":0,"note":"Voir le schéma"},{"name":"Bilan","start":232,"end":434,"note":""}]}"""

    private fun withState(): ByteArray =
        JSONObject(first)
            .put("version", 2)
            .put("states", JSONArray().put(JSONObject(objectState)))
            .toString()
            .encodeToByteArray()

    @Test
    fun aDeviceAliasCannotLeakAndDoesNotPreventTheBackupFromBeingRead() {
        val key = archiveSource("nearby:private-device-id")
        assertEquals(64, key.length)
        assertEquals(key, archiveSource(key))
        assertFalse(key.contains("private-device-id"))
        val archive =
            LibraryArchive(
                "",
                emptyList(),
                listOf(ArchivedList("Sans fil", emptyList(), sourceKey = key)),
            )
        assertEquals(archive, readLibraryArchive(archive.encodeArchive()))
    }

    @Test
    fun oldArchiveCanStillBeRead() {
        val old = readLibraryArchive(first.encodeToByteArray())
        assertEquals("Mes cours", old.playlists.single().name)
        assertEquals(old, readLibraryArchive(old.encodeArchive()))
    }

    @Test
    fun archiveRetainsBookmarksSeparatelyFromResumeAndFavorite() {
        val imported = readLibraryArchive(withState())
        val json = JSONObject(imported.encodeArchive().decodeToString())
        val state = json.getJSONArray("states").getJSONObject(0)
        assertTrue(state.getBoolean("favorite"))
        assertEquals(3120, state.getLong("position"))
        assertEquals("été", state.getJSONArray("tags").getString(0))
        assertEquals("Bilan", state.getJSONArray("marks").getJSONObject(1).getString("name"))
        assertEquals(imported, readLibraryArchive(imported.encodeArchive()))
    }

    @Test
    fun archiveNeverPersistsSecretUrlsAndInvalidRanges() {
        val text = withState().decodeToString()
        val leak = text.replace("Introduction", "https://example.org/private?token=SECRET")
        val exported =
            runCatching {
                    readLibraryArchive(leak.encodeToByteArray()).encodeArchive().decodeToString()
                }
                .getOrNull()
        assertFalse(exported.orEmpty().contains("SECRET"))
        for (malformed in
            listOf(
                text.replace("434", "80"),
                text.replace("3120", "-5"),
                text.replace("documents|", "../|"),
            )) {
            assertTrue(runCatching { readLibraryArchive(malformed.encodeToByteArray()) }.isFailure)
        }
    }
}
