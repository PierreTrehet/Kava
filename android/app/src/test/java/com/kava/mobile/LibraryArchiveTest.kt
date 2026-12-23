package com.kava.mobile

import org.junit.Assert.*
import org.junit.Test

class LibraryArchiveTest {
    private val track =
        ArchivedFile("com.android.externalstorage.documents|primary:Music/Kava/Mix/Été.mp3", 1024L)
    private val video =
        ArchivedFile("com.android.externalstorage.documents|primary:Movies/Kava/Été.mp4", 2100L)
    private val mix = ArchivedList("Été", listOf(video, track))
    private val archive =
        LibraryArchive(
            "Mix",
            listOf(
                ArchivedFolder(
                    "content://com.android.externalstorage.documents/tree/primary%3AMusic%2FKava",
                    "Music/Kava",
                )
            ),
            listOf(mix, ArchivedList("À écouter", emptyList())),
        )

    @Test
    fun retainsNamedFoldersEmptyListsAccentsAndExactOrder() {
        assertEquals(archive, readLibraryArchive(archive.encodeArchive()))
        assertEquals(
            listOf(video, track),
            readLibraryArchive(archive.encodeArchive()).playlists[0].files,
        )
    }

    @Test
    fun rejectsUnrelatedOversizedAndTruncatedFilesBeforeAnyRestore() {
        val text = archive.encodeArchive().decodeToString()
        for (bad in
            listOf(
                "{}",
                text.dropLast(1),
                text.replace("Kava.Library", "other"),
                text.replace("Été.mp4", "../Été.mp4"),
                text.replace("Été.mp4", "Été.mp4\n"),
                text.replace("content://", "https://"),
                text.replace("Mix", "x".repeat(160)),
                "[".repeat(10000) + "]".repeat(10000),
                text + "\u0000{}",
            )) {
            assertTrue(runCatching { readLibraryArchive(bad.encodeToByteArray()) }.isFailure)
        }
        assertTrue(runCatching { readLibraryArchive(ByteArray(MAX_ARCHIVE_BYTES + 1)) }.isFailure)
    }

    @Test
    fun downloadIdentityAndOriginalPositionsSurviveWithoutAnySourceUrl() {
        val saved =
            archive.copy(
                playlists =
                    listOf(
                        mix.copy(
                            sourceKey = "b".repeat(64),
                            files =
                                listOf(
                                    track.copy(downloadKey = "c".repeat(64), sourcePosition = 11)
                                ),
                        )
                    )
            )
        assertEquals(saved, readLibraryArchive(saved.encodeArchive()))
        assertFalse(saved.encodeArchive().decodeToString().contains("https"))
        assertTrue(
            runCatching {
                    readLibraryArchive(
                        saved
                            .encodeArchive()
                            .decodeToString()
                            .replace("b".repeat(64), "https://example.org")
                            .encodeToByteArray()
                    )
                }
                .isFailure
        )
    }

    @Test
    fun protectsExistingPlaylistsAndSkipsRepeatImports() {
        val changed = mix.copy(files = mix.files.reversed())
        assertEquals("Été", archivedListName(mix, emptyMap()))
        assertNull(archivedListName(mix, mapOf("Été" to mix.files)))
        assertEquals("Été (copie)", archivedListName(mix, mapOf("Été" to changed.files)))
        assertNull(archivedListName(mix, mapOf("Été" to changed.files, "Été (copie)" to mix.files)))
        assertNull(archivedListName(mix, mapOf("Été" to mix.files.map { it.copy(size = 0) })))
    }

    @Test
    fun neverMatchesByBaseNameOrByAmbiguousIdentity() {
        val candidates = mapOf(track.key to listOf("A" to 1024L))
        assertEquals("A", track.resolveIn(candidates))
        assertNull(track.copy(size = 1033).resolveIn(candidates))
        assertNull(track.copy(key = track.key.replace("Mix", "Autre")).resolveIn(candidates))
        assertNull(track.resolveIn(mapOf(track.key to listOf("A" to 1024L, "B" to 1024L))))
        assertNull(video.resolveIn(candidates))
    }
}
