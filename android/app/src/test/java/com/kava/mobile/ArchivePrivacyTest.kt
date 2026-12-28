package com.kava.mobile

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class ArchivePrivacyTest {
    private val ordinary =
        ArchivedFolder("content://docs/tree/primary%3AMusic%2FKava", "Music/Kava")
    private val original = ArchivedFile("docs|primary:Music/Kava/100% + Été.mp3", 10)
    private val sensitive = ArchivedFile("docs|primary:Music/Kava/token=DEMO/Été.mp3", 10)
    private val second = ArchivedFile("docs|primary:Music/Kava/token=DEMO2/Été.mp3", 10)
    private val personal = ArchivedState(
        sensitive, true, 2345, 66, false, false, listOf("Été"), "Concert", "", "",
        listOf(ArchivedMark("Début", 1, 0, "Note")),
    )

    @Test
    fun defaultFolderTreeAndDocumentKeysNeverLeakIntoAFileOrMatchByRedactedText() {
        val archive = LibraryArchive(
            "token=DEMO",
            listOf(
                ordinary,
                ArchivedFolder("content://docs/tree/primary%3AMusic%2Ftoken%3DDEMO", "token=DEMO"),
                ArchivedFolder("content://docs/tree/primary%3AMix", "Cookie: DEMO"),
            ),
            listOf(
                ArchivedList("Été", listOf(original, sensitive, second), manualOrder = true),
                ArchivedList("Autre", listOf(sensitive)),
            ),
            listOf(personal),
        )
        val bytes = archive.encodeArchive()
        assertFalse(bytes.decodeToString().contains("DEMO"))
        val restored = readLibraryArchive(bytes)
        assertEquals("", restored.folder)
        assertTrue(ordinary in restored.folders)
        val files = restored.playlists.first().files
        assertEquals(original, files.first())
        assertEquals(3, files.map { it.key }.distinct().size)
        assertEquals(files[1], restored.playlists.last().files.single())
        assertEquals(personal.copy(file = files[1]), restored.states.single())
        assertNull(files[1].resolveIn(mapOf(files[2].key to listOf("B" to 10L))))
        assertEquals(restored, readLibraryArchive(restored.encodeArchive()))
    }

    @Test
    fun legacySensitiveLocationsAndQueuedPathsStayDistinctAcrossAnotherSave() {
        val old = """{"format":"Kava.Library","version":1,"folder":"Session=DEMO",
            "folders":[{"uri":"content://docs/tree/primary%3AMusic%2Faccess_token%253DDEMO","name":"Mix"}],
            "playlists":[{"name":"Mix","files":[{"key":"docs|primary:Music/token=DEMO/song.mp3","size":10},
            {"key":"m3u|Cours/Token%253DDEMO.mp3","size":0},{"key":"docs|primary:Music/Été.mp3","size":12}]}]}"""
        val restored = readLibraryArchive(old.encodeToByteArray())
        val text = restored.encodeArchive().decodeToString()
        assertFalse(text.contains("DEMO"))
        assertEquals("", restored.folder)
        assertEquals(3, restored.playlists.single().files.size)
        assertEquals("docs|primary:Music/Été.mp3", restored.playlists.single().files.last().key)
        assertEquals(restored, readLibraryArchive(text.encodeToByteArray()))
    }

    @Test
    fun genuineRelativePathsAndTitlesDoNotNeedAReplacement() {
        val files = listOf(
            "primary:Music/Kava/Mix/Cookies et thé.mp3",
            "primary:Music/Kava/100%20live/Clé de sol.mp3",
            "primary:Music/Kava/AC/DC/Jam session.mp3",
            "primary:Music/Kava/Home/Sessions.mp3",
            "primary:Movies/Kava/夏 2026/音楽.mp4",
        ).map { ArchivedFile("docs|$it", 10) }
        val archive = LibraryArchive("Été + 100%", listOf(ordinary), listOf(ArchivedList("Mix", files)))
        assertEquals(archive, readLibraryArchive(archive.encodeArchive()))
    }

    @Test
    fun privateFreeTextAfterUnderscoresCannotEscapeThroughADirectWriter() {
        val state = personal.copy(title = "Finale_token=DEMO", artist = "A_Bearer DEMO")
        assertFalse(state.encode().toString().contains("DEMO"))
        assertFalse("Couplet_SessionID%253DDEMO".archiveText(80).contains("DEMO"))
        assertEquals("Couplet_Session d’été", "Couplet_Session d’été".archiveText(80))
    }

    @Test
    fun directSerializerFiltersFreeLabelsToo() {
        val byHand = LibraryArchive(
            "", emptyList(), listOf(ArchivedList(
                "Cookie: DEMO",
                listOf(original.copy(downloadKey = "sessionID=DEMO")),
                sourceKey = "https://example.org/DEMO",
            )),
            states = listOf(personal.copy(file = original, title = "secret%3DDEMO")),
            groups = listOf(ArchivedGroup("A", "https://example.org/DEMO")),
        )
        val text = byHand.encodeArchive().decodeToString()
        assertFalse(text.contains("DEMO"))
        assertEquals(1, JSONObject(text).getJSONArray("states").length())
    }
}
