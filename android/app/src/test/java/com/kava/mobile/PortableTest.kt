package com.kava.mobile

import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test

class PortableTest {
    private val source = File("../../shared/kava-portable.fixture.json").readText()

    private fun zip(
        manifest: String = source,
        content: String = "abc",
        omit: Boolean = false,
    ): ByteArray {
        val out = ByteArrayOutputStream()
        ZipOutputStream(out).use { zip ->
            fun put(path: String, value: String) {
                zip.putNextEntry(ZipEntry(path))
                zip.write(value.toByteArray())
                zip.closeEntry()
            }
            put("kava.json", manifest)
            put("media/001.mp3", content)
            if (!omit) put("media/002.mp4", "hello")
        }
        return out.toByteArray()
    }

    @Test
    fun commonWindowsManifestHasOnePhysicalFilePerDigestAndSharedOrder() = runBlocking {
        val state = inspectPortable(ByteArrayInputStream(zip()))
        assertEquals(2, state.manifest.media.size)
        assertEquals(listOf("a", "b"), state.manifest.playlists[0].mediaIds)
        assertEquals(listOf("b"), state.manifest.playlists[1].mediaIds)
        assertEquals(8, state.bytes)
        assertEquals(13, state.peak)
        assertEquals(0, state.missing)
        assertEquals(state.manifest, parsePortable(state.manifest.encode()))
    }

    @Test
    fun unavailableFilesRemainReferencesAndKnownCopiesDoNotConsumeSpace() = runBlocking {
        val known = parsePortable(source.toByteArray()).media[0].sha256
        val preview = inspectPortable(ByteArrayInputStream(zip(omit = true)), setOf(known))
        assertEquals(1, preview.missing)
        assertEquals(1, preview.present)
        assertEquals(0L, preview.peak)
    }

    @Test
    fun secondImportKeepsRenamedListsAndDoesNotAdoptAnUnrelatedNamesake() {
        val manifest = parsePortable(source.toByteArray())
        val first = manifest.listsToRestore(emptyList(), emptyMap(), 71L)
        val local =
            first.mapIndexed { i, row ->
                Playlist(name = "Renommée $i", sourceKey = row.sourceKey, modifiedAt = 85)
            }
        val personal = Playlist(name = first.first().name)
        assertTrue(manifest.listsToRestore(local + personal, emptyMap(), 90).isEmpty())
        assertEquals(2, manifest.listsToRestore(listOf(personal), emptyMap(), 90).size)
        assertEquals(2, first.map { it.sourceKey }.distinct().size)
        assertTrue(
            first.all { it.modifiedAt == 71L && it.sourceKey.matches(Regex("[a-f0-9]{64}")) }
        )
    }

    @Test
    fun originalOrderAndDigestsIdentifyAListEvenIfTheZipPathsChange() {
        val manifest = parsePortable(source.toByteArray())
        fun key(data: PortableManifest) =
            data.listsToRestore(emptyList(), emptyMap(), 2).first().sourceKey
        val original = key(manifest)
        val repacked =
            manifest.copy(
                media =
                    manifest.media.reversed().map {
                        it.copy(file = "media/new-${it.id}.mp3", title = "Autre")
                    }
            )
        assertEquals(original, key(repacked))
        val first = manifest.playlists.first()
        assertNotEquals(
            original,
            key(manifest.copy(playlists = listOf(first.copy(mediaIds = first.mediaIds.reversed())))),
        )
        assertNotEquals(
            original,
            key(manifest.copy(playlists = listOf(first.copy(name = "Autre liste")))),
        )
        assertNotEquals(
            original,
            key(manifest.copy(media = manifest.media.map { it.copy(sha256 = "d".repeat(64)) })),
        )
    }

    @Test
    fun ambiguousListIdentitiesAreRefusedBeforeChoosingAnyPlaylist() {
        val manifest = parsePortable(source.toByteArray())
        val sourceKey = manifest.listsToRestore(emptyList(), emptyMap(), 1).first().sourceKey
        val duplicate = listOf("A", "B").map { Playlist(name = it, sourceKey = sourceKey) }
        assertTrue(
            runCatching { manifest.listsToRestore(duplicate, emptyMap(), 2) }.exceptionOrNull()
                is KavaError
        )
    }

    @Test
    fun corruptBytesManifestTraversalAndExtraContentAreRejectedBeforePublication() = runBlocking {
        val changes =
            listOf(
                zip(content = "ab0"),
                zip(content = "abcdef"),
                zip(source.replace("media/002.mp4", "../media/002.mp4")),
                zip(source.replace("media/002.mp4", "media/001.mp3")),
                zip(source.replace("media/001.mp3", "media/secret.mp3")),
                zip(source.replace("\"a\"", "\"b\"")),
                zip(source.replace("kava-portable", "untrusted")),
            )
        for (bytes in changes) {
            assertTrue(runCatching { inspectPortable(ByteArrayInputStream(bytes)) }.isFailure)
        }
    }
}
