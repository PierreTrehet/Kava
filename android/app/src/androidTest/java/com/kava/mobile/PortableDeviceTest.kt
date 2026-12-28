package com.kava.mobile

import android.net.Uri
import androidx.core.content.FileProvider
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.UUID
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test

/** Local-only exchange probes, opt-in on the disposable integration profile. */
class PortableDeviceTest {
    private val app =
        InstrumentationRegistry.getInstrumentation().targetContext.applicationContext as Kava
    private val shared = File(app.cacheDir, "shared-clips")
    private val external
        get() = requireNotNull(app.getExternalFilesDir(null))

    private fun fixture(name: String): File {
        assumeTrue(
            InstrumentationRegistry.getArguments().getString("kavaPortable") == "yes" &&
                app.packageName == "com.kava.mobile.debug"
        )
        return File(shared, UUID.randomUUID().toString()).also { it.mkdirs() }.resolve(name)
    }

    private fun uri(file: File): Uri =
        FileProvider.getUriForFile(app, app.packageName + ".clips", file)

    private fun verify(review: PortableReview) {
        val manifest = review.manifest
        assertEquals(listOf("Portable A", "Portable B"), manifest.playlists.map { it.name })
        val media = manifest.media.single()
        assertEquals("Silence", media.title)
        assertEquals(3L, media.seconds)
        assertTrue(manifest.playlists.all { it.mediaIds == listOf(media.id) })
    }

    private class TestVolumes(private val directory: File) : PortablePartFolder {
        private val created = mutableListOf<File>()
        var damage: String? = null

        override fun entries() = requireNotNull(directory.list()).toList()

        override fun create(name: String) =
            directory
                .resolve(name)
                .also {
                    check(it.createNewFile())
                    created += it
                }
                .outputStream()

        override fun read(name: String) =
            directory.resolve(name).let { file ->
                if (damage == name)
                    file
                        .readBytes()
                        .also { it[it.lastIndex] = (it.last().toInt() xor 1).toByte() }
                        .inputStream()
                else file.inputStream()
            }

        override fun rollback() {
            created.forEach { it.delete() }
        }
    }

    @Test
    fun volumesWindowsRoundTrip() = runBlocking {
        assumeTrue(
            InstrumentationRegistry.getArguments().getString("kavaPortableParts") == "yes" &&
                app.packageName == "com.kava.mobile.debug"
        )
        // Recent Android versions can deny access to files pushed by shell even under
        // externalFilesDir. A lab may populate the private directory via run-as instead.
        val privateInput = app.filesDir.resolve("portable-windows-parts")
        val incoming =
            TestVolumes(
                if (privateInput.isDirectory) privateInput
                else external.resolve("portable-windows-parts")
            )
        val source = PortableSource.Volumes(incoming)
        val preview = app.previewPortable(source) {}
        verify(preview)
        val descriptor = checkNotNull(preview.parts)
        assertEquals(521L, descriptor.parts.first().bytes)
        assertTrue(descriptor.parts.size > 1)
        val dao = app.catalog
        val before = dao.allMedia().map { it.id }.toSet()
        val playlists = dao.allPlaylists()
        incoming.damage = volumeName(descriptor.parts.size)
        assertTrue(
            runCatching { app.importPortable(source, preview) {} }.exceptionOrNull() is KavaError
        )
        assertEquals(before, dao.allMedia().map { it.id }.toSet())
        assertEquals(playlists.toSet(), dao.allPlaylists().toSet())
        incoming.damage = null
        assertEquals(0, app.importPortable(source, preview) {}.waiting)
        assertEquals(
            PortableResult(0, 0, 0),
            app.importPortable(source, app.previewPortable(source) {}) {},
        )
        val copy = dao.allMedia().single { it.fileDigest == preview.manifest.media.single().sha256 }
        val included = dao.playlistsOf(copy.id)
        val saved = dao.allPlaylists().filter { it.id in included }
        val ordered =
            preview.manifest.playlists.map { list ->
                val existing = saved.single { it.name == list.name }
                assertEquals(listOf(copy.id), dao.members(existing.id).map { it.mediaId })
                PlaylistSummary(existing, listOf(copy), 0)
            }
        val plan = preparePortable(ordered, mapOf(copy.id to copy))
        val destination = external.resolve("portable-android-parts")
        val outgoing = TestVolumes(destination)
        val written =
            app.writePortableParts(
                plan,
                521L,
                external.freeForWork,
                {
                    check(destination.mkdir()) { "L’export nécessite un dossier neuf." }
                    outgoing
                },
            ) {}
        val review = app.previewPortable(PortableSource.Volumes(outgoing)) {}
        verify(review)
        assertEquals(521L, written.parts.first().bytes)
        assertEquals(written, review.parts)
        assertEquals(preview.manifest.media.single().sha256, review.manifest.media.single().sha256)
    }

    @Test
    fun exportTwoListsUsingOneSilentWav() = runBlocking {
        val file = fixture("silence.wav")
        val zip = File(file.parentFile, "playlist.zip")
        try {
            file.silentWav(3)
            val local =
                Media(
                    url = "",
                    title = "Silence",
                    phase = Phase.READY,
                    kind = Kind.AUDIO,
                    seconds = 3,
                    size = file.length(),
                    fileName = file.name,
                    uri = uri(file).toString(),
                    imported = true,
                    fileDigest = file.inputStream().use { it.digestBytes() },
                )
            val lists =
                listOf("Portable A", "Portable B").map {
                    PlaylistSummary(Playlist(name = it), listOf(local), 0)
                }
            val plan = preparePortable(lists, mapOf(local.id to local))
            app.writePortable(uri(zip), plan) {}
            verify(app.previewPortable(uri(zip)) {})
            zip.copyTo(File(external, "portable-android.zip"), overwrite = true)
            Unit
        } finally {
            file.delete()
            zip.delete()
            file.parentFile?.delete()
        }
    }

    @Test
    fun importWindowsArchiveTwiceKeepsOneFileInBothLists() = runBlocking {
        val file = fixture("playlist.zip")
        try {
            File(external, "portable-windows.zip").copyTo(file)
            val archive = uri(file)
            val preview = app.previewPortable(archive) {}
            verify(preview)
            val first = app.importPortable(archive, preview) {}
            assertEquals(0, first.waiting)
            val again = app.importPortable(archive, app.previewPortable(archive) {}) {}
            assertEquals(0, again.files)
            assertEquals(0, again.playlists)
            val copy =
                app.catalog.allMedia().single {
                    it.fileDigest == preview.manifest.media.single().sha256
                }
            val names =
                app.catalog
                    .allPlaylists()
                    .filter { it.id in app.catalog.playlistsOf(copy.id) }
                    .map { it.name }
            assertEquals(setOf("Portable A", "Portable B"), names.toSet())
        } finally {
            file.delete()
            file.parentFile?.delete()
        }
    }

    @Test
    fun completePartialImportAfterLocalEditsAndProtectAnUnrelatedNamesake() = runBlocking {
        val file = fixture("test.zip")
        val archive = uri(file)
        val name = "ZIP " + UUID.randomUUID()
        val personal = Playlist(name = name, pinned = true, modifiedAt = 42)
        val dao = app.catalog
        app.recovered.await()
        dao.create(personal)
        try {
            // A valid RIFF padding chunk makes each run independent without changing the silence.
            val samples =
                List(2) {
                    file.silentWav(it + 2)
                    val wave = file.readBytes()
                    ByteBuffer.allocate(wave.size + 16)
                        .order(ByteOrder.LITTLE_ENDIAN)
                        .put(wave)
                        .put("JUNK".toByteArray())
                        .putInt(8)
                        .putLong(UUID.randomUUID().mostSignificantBits)
                        .putInt(4, wave.size + 8)
                        .array()
                }
            val tracks =
                samples.mapIndexed { index, bytes ->
                    PortableMedia(
                        index.toString(),
                        "$name $index",
                        "Kava",
                        index + 2L,
                        Kind.AUDIO,
                        "media/$index.wav",
                        bytes.size.toLong(),
                        bytes.sha256(),
                    )
                }
            val manifest = PortableManifest(listOf(PortableList(name, listOf("0", "1"))), tracks)
            fun write(count: Int) {
                ZipOutputStream(file.outputStream()).use { zip ->
                    zip.putNextEntry(ZipEntry("kava.json"))
                    zip.write(manifest.encode())
                    zip.closeEntry()
                    repeat(count) { index ->
                        zip.putNextEntry(ZipEntry(tracks[index].file))
                        zip.write(samples[index])
                        zip.closeEntry()
                    }
                }
            }
            suspend fun receive() = app.importPortable(archive, app.previewPortable(archive) {}) {}
            write(1)
            assertEquals(PortableResult(1, 1, 1), receive())
            val imported = dao.allPlaylists().single { it.name == "$name (copie)" }
            assertEquals(64, imported.sourceKey.length)
            assertTrue(imported.modifiedAt > 0L)
            assertEquals(1, dao.waitingMembers().count { it.playlistId == imported.id })
            val renamed = "$name renommée"
            dao.rename(imported.id, renamed, 121L)
            write(2)
            assertEquals(PortableResult(1, 0, 0), receive())
            val completed = dao.allPlaylists().single { it.id == imported.id }
            assertEquals(imported.copy(name = renamed, modifiedAt = 121L), completed)
            assertTrue(dao.waitingMembers().none { it.playlistId == imported.id })
            val order = dao.members(imported.id).map { it.mediaId }
            assertEquals(tracks.map { it.sha256 }, order.map { dao.get(it)?.fileDigest })
            app.database.setPlaylistOrder(imported.id, order.reversed())
            val edited = dao.allPlaylists().single { it.id == imported.id }
            assertEquals(PortableResult(0, 0, 0), receive())
            assertEquals(edited, dao.allPlaylists().single { it.id == imported.id })
            assertEquals(order.reversed(), dao.members(imported.id).map { it.mediaId })
            assertEquals(personal, dao.allPlaylists().single { it.id == personal.id })
            assertTrue(dao.members(personal.id).isEmpty())
            val duplicate = Playlist(name = "$name doublon", sourceKey = imported.sourceKey)
            dao.create(duplicate)
            try {
                assertTrue(
                    runCatching { app.previewPortable(archive) {} }.exceptionOrNull() is KavaError
                )
                assertEquals(order.reversed(), dao.members(imported.id).map { it.mediaId })
                assertTrue(dao.members(duplicate.id).isEmpty())
            } finally {
                dao.removePlaylist(duplicate.id)
            }
        } finally {
            file.delete()
            file.parentFile?.delete()
        }
    }
}
