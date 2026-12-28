package com.kava.mobile

import org.junit.Assert.*
import org.junit.Test

class PlaylistExchangeTest {
    private fun item(id: String, folder: String) =
        Media(
            id = id,
            url = "https://example.org/private?token=secret",
            title = "Été",
            creator = "Équipe",
            folder = folder,
            fileName = "Été.mp3",
            seconds = 37,
            kind = Kind.AUDIO,
            size = 1200,
            phase = Phase.READY,
            uri = "content://local/$id",
        )

    private val a = item("A", "Musique")
    private val b = item("B", "Cours")

    @Test
    fun pathsAreRelativeAndNameCollisionsNeverSelectAnArbitraryFile() {
        val text = exportM3u(listOf(a, b, b))
        assertFalse(text.contains("content:"))
        assertFalse(text.contains("secret"))
        val mix = inspectM3u(text.replace("\n", "\r\n"), listOf(b, a))
        assertEquals(listOf("A", "B"), mix.entries.map { it.media?.id })
        assertEquals(1, inspectM3u("Cours/Été.mp3\nCours\\Été.mp3", listOf(a, b)).duplicates)
        assertNull(inspectM3u("Été.mp3", listOf(a, b)).entries.single().media)
    }

    @Test
    fun reauthorizedNestedPathsMatchAnExistingPlaylistAcrossReinstalls() {
        val row =
            a.copy(
                imported = true,
                uri =
                    "content://com.android.externalstorage.documents/tree/primary%3AMusic%2FKava/document/primary%3AMusic%2FKava%2FMusique%2F%C3%89t%C3%A9.mp3",
            )
        val recovered = inspectM3u(exportM3u(listOf(a)), listOf(row)).entries.single()
        assertEquals(row, recovered.media)
        val hash = a.copy(imported = true, folder = "", fileName = "#Première.mp3")
        assertEquals(hash, inspectM3u(exportM3u(listOf(hash)), listOf(hash)).entries.single().media)
    }

    @Test
    fun privateLabelsNeverInjectNetworkFieldsOrSecretsInM3u() {
        val labels =
            listOf(
                "token%3Dhidden",
                "SessionID=hidden",
                "Bearer hidden",
                "cookie: secret=hidden;",
                "C:\\Users\\private profile\\hidden",
                "token%253Dhidden",
                "https%3A%2F%2Fsite.test%2Fhidden",
            )
        val text =
            exportM3u(
                labels.mapIndexed { i, label ->
                    a.copy(id = "$i", title = label, fileName = "$i.mp3")
                } + b.copy(title = "Écouter\n#EXT-X-KEY: boucle")
            )
        assertFalse(text.contains("hidden"))
        assertTrue(text.contains("0.mp3") && text.contains("Écouter"))
        assertTrue(text.lineSequence().none { it.startsWith("#EXT-X") })
        val unique = archiveNames(labels.mapIndexed { i, label -> i.toString() to label })
        assertEquals(labels.size, unique.values.toSet().size)
        assertTrue(unique.values.none { it.contains("hidden") })
    }

    @Test
    fun aMissingNamesakeDoesNotGiveItsShortReferenceToAnotherFolder() {
        val missing = a.copy(missing = true)
        val result = inspectM3u("Été.mp3\nCours/Été.mp3\nMusique/Été.mp3", listOf(missing, b))
        assertNull(result.entries[0].media)
        assertEquals(b, result.entries[1].media)
        assertNull(result.entries[2].media)
        assertEquals(2, result.missing)
    }

    @Test
    fun credentialLikeFileNamesAreSkippedWithoutDroppingOrdinaryFolders() {
        val sensitive = listOf(
            a.copy(folder = "access_token=DEMO"),
            b.copy(fileName = "signature%253DDEMO.mp3"),
            a.copy(id = "c", fileName = "Refrain bearer DEMO.mp3"),
            a.copy(id = "d", fileName = "Disc_Secret=DEMO.mp3"),
        )
        val legit = a.copy(id = "ok", folder = "Home", fileName = "100% + Été.mp3")
        assertEquals(4, prepareM3u(sensitive + legit).privatePaths)
        assertEquals("Playlist.m3u8", m3uFileName("Mix_Token=DEMO"))
        assertEquals("Concert d’été.m3u8", m3uFileName("Concert d’été"))
        val text = exportM3u(sensitive + legit)
        assertFalse(text.contains("DEMO"))
        assertTrue(text.contains("./Music/Kava/Home/100% + Été.mp3"))
        assertEquals(1, text.lineSequence().count { it.startsWith("#EXTINF:") })
        assertTrue(runCatching { exportM3u(sensitive) }.isFailure)
        assertTrue(runCatching { exportM3u(emptyList()) }.isFailure)
    }

    @Test
    fun hlsIsRejectedAndNoNetworkOrParentPathIsImported() {
        val hls = "#EXTM3U\n#EXT-X-TARGETDURATION:8\nsegment.ts"
        assertTrue(runCatching { inspectM3u(hls, emptyList()) }.isFailure)
        val mixed =
            inspectM3u(
                "https://example.org/private?token=secret\n../Été.mp3\nC:\\Été.mp3\n./Cours/Été.mp3\nInconnu.mp3",
                listOf(a, b),
            )
        assertEquals(3, mixed.skipped)
        assertEquals("B", mixed.entries.first().media?.id)
        assertEquals(1, mixed.missing)
        assertFalse(mixed.toString().contains("example.org/private"))
    }

    @Test
    fun groupingOrRestoringAnOverrideNeverOverwritesOriginalTagsOrRecentResume() {
        val row = a.copy(favorite = true, customTitle = "Renommé", position = 1200, lastPlayed = 37)
        val archived = requireNotNull(row.toState(ArchivedFile("local|abc", row.size), emptyList()))
        val current = a.copy(position = 2700, lastPlayed = 50)
        val merged = current.mergeSavedState(archived)
        assertEquals("Été", merged.title)
        assertEquals("Renommé", merged.customTitle)
        assertEquals(2700L, merged.position)
        assertTrue(merged.favorite)
    }
}
