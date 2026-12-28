package com.kava.mobile

import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.cancel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test

class PortableVolumesTest {
    private val hash = "b".repeat(64)

    private fun row(size: String = "521", digest: String = hash) =
        """{"sha256":"$digest","bytes":$size}"""

    private fun header(total: String = "521", entries: String = row()) =
        """{"parts":[$entries],"bytes":$total,"version":1,"format":"kava-zip-parts"}"""

    @Test
    fun reservedSpaceIncludesTheZipDirectoryWithoutReservingAnotherZip() {
        val gib = 1L shl 30
        val plan = portableVolumeEstimate(gib, 2500, 7)
        assertEquals(2, plan.count)
        assertTrue(plan.required in gib + 2500..gib + 4L * 1024 * 1024)
        assertTrue(runCatching { plan.checkSpace(gib) }.exceptionOrNull() is KavaError)
        plan.checkSpace(plan.required)
        plan.checkSpace(null)
        assertTrue(runCatching { portableVolumeEstimate(4096L * gib, 1200, 100) }.isFailure)
    }

    @Test
    fun descriptorIsStrictButDoesNotDependOnKeyOrder() {
        val text = header("535", row() + "," + row("14"))
        val value = parsePortableParts(text.encodeToByteArray())
        assertEquals(535L, value.bytes)
        assertEquals(listOf(521L, 14L), value.parts.map { it.bytes })
        assertEquals(value, parsePortableParts(value.encode()))
        assertEquals("kava.zip.0001", volumeName(1))
        assertEquals("kava.zip.4096", volumeName(4096))
        val boundary = header("2147483648", row("2147483648"))
        assertEquals(2147483648L, parsePortableParts(boundary.toByteArray()).bytes)
        val many = header("4096", List(4096) { row("1") }.joinToString(","))
        assertEquals(4096, parsePortableParts(many.toByteArray()).parts.size)
    }

    @Test
    fun invalidDescriptorsNeverSupplyNamesOrArbitraryLengths() {
        val valid = header()
        val oversized = " ".repeat(1024 * 1024) + valid
        for (bad in
            listOf(
                valid + "!",
                valid.replace("parts\"", "other\""),
                valid.replace("\"version\":1", "\"version\":1.0"),
                valid.replace("\"version\":1", "\"version\":1,\"version\":1"),
                valid.replace("\"format\":", "\"root\":false,\"format\":"),
                valid.replace("\"sha256\":", "\"path\":\"../wrong\",\"sha256\":"),
                valid.replace("\"sha256\":", "\"bytes\":521,\"sha256\":"),
                valid.replace("kava-zip-parts", "zip"),
                valid.replace("\"bytes\"", "'bytes'"),
                header("0", ""),
                header("0", row("0")),
                header("522"),
                header("0521", row("0521")),
                header("521", row("\"521\"")),
                header("521", row("5.21e2")),
                header("521", row(digest = hash.uppercase())),
                header("521", row(digest = hash.dropLast(1))),
                header("9", row("4") + "," + row("5")),
                header("8", row("4") + "," + row("3") + "," + row("1")),
                header("2147483649", row("2147483649")),
                header("4097", List(4097) { row("1") }.joinToString(",")),
                oversized,
            )) assertTrue(
            bad.take(90),
            runCatching { parsePortableParts(bad.toByteArray()) }.isFailure,
        )
        assertTrue(
            runCatching { parsePortableParts(byteArrayOf(0xc0.toByte()) + valid.toByteArray()) }
                .isFailure
        )
    }

    private class Folder : PortablePartFolder {
        val data = linkedMapOf<String, ByteArray>()
        val created = mutableListOf<String>()
        var fail: String? = null
        var truncate: String? = null
        var opened = 0
        var peak = 0

        override fun entries(): List<String> = data.keys.toList()

        override fun read(name: String): InputStream {
            val source = data.getValue(name).inputStream()
            peak = maxOf(peak, ++opened)
            return object : java.io.FilterInputStream(source) {
                var closed = false

                override fun close() {
                    if (!closed) opened--
                    closed = true
                    super.close()
                }
            }
        }

        override fun create(name: String): OutputStream {
            check(name !in data)
            created += name
            return object : ByteArrayOutputStream() {
                override fun write(b: ByteArray, off: Int, len: Int) {
                    if (name == fail) throw IOException("disk full")
                    super.write(b, off, len)
                }

                override fun close() {
                    data[name] =
                        if (name == truncate) toByteArray().copyOf(size() - 1) else toByteArray()
                }
            }
        }

        override fun rollback() {
            created.forEach(data::remove)
        }
    }

    private fun zip(): ByteArray {
        val output = ByteArrayOutputStream()
        ZipOutputStream(output).use { zip ->
            zip.setLevel(0)
            zip.putNextEntry(ZipEntry("kava.json"))
            zip.write(File("../../shared/kava-portable.fixture.json").readBytes())
            zip.closeEntry()
            zip.putNextEntry(ZipEntry("media/001.mp3"))
            zip.write("abc".toByteArray())
            zip.closeEntry()
            zip.putNextEntry(ZipEntry("media/002.mp4"))
            zip.write("hello".toByteArray())
            zip.closeEntry()
            // ZipInputStream stops before this comment. It still belongs to the last volume.
            zip.setComment("K".repeat(32000))
        }
        return output.toByteArray()
    }

    @Test
    fun zipSlicesRemainRawAndAllBytesAreVerifiedIncludingTheCentralDirectory() = runBlocking {
        val packed = zip()
        val folder = Folder()
        val written =
            splitPortable(folder, 521) { out ->
                out.write(packed, 0, 3)
                out.write(packed, 3, packed.size - 3)
            }
        val names = written.parts.indices.map { volumeName(it + 1) }
        assertEquals(names + "kava.parts.json", folder.created)
        assertEquals(packed.size.toLong(), written.bytes)
        assertEquals((packed.size + 520) / 521, names.size)
        assertArrayEquals(
            packed,
            ByteArrayOutputStream()
                .apply { for (name in names) write(folder.data.getValue(name)) }
                .toByteArray(),
        )
        names.forEachIndexed { index, name ->
            val bytes = folder.data.getValue(name)
            assertEquals(bytes.size.toLong(), written.parts[index].bytes)
            assertEquals(bytes.sha256(), written.parts[index].sha256)
        }
        val preview = inspectPortableParts(folder)
        assertEquals(written, preview.parts)
        assertEquals(13L, preview.peak)
        assertEquals(preview, inspectPortableParts(folder, expected = preview))
        val last = folder.data.getValue(names.last())
        last[last.lastIndex] = 0
        assertTrue(runCatching { inspectPortableParts(folder) }.exceptionOrNull() is KavaError)
        last[last.lastIndex] = 'K'.code.toByte()
        val index = folder.data.getValue("kava.parts.json")
        folder.data["kava.parts.json"] =
            index.decodeToString().replace(last.sha256(), hash).toByteArray()
        var staged = false
        assertTrue(
            runCatching {
                    inspectPortableParts(
                        folder,
                        expected = preview,
                        stage = {
                            staged = true
                            null
                        },
                    )
                }
                .isFailure
        )
        assertFalse(staged)
        folder.data["kava.parts.json"] = index
        folder.data[names.last()] = last + byteArrayOf(0)
        assertTrue(runCatching { inspectPortableParts(folder) }.isFailure)
        folder.data[names.last()] = last.copyOf(last.size - 1)
        assertTrue(runCatching { inspectPortableParts(folder) }.isFailure)
        folder.data.remove(names.last())
        assertTrue(runCatching { inspectPortableParts(folder) }.exceptionOrNull() is KavaError)
        folder.data[names.last()] = last
        folder.data["another.zip"] = byteArrayOf(1)
        assertTrue(runCatching { inspectPortableParts(folder) }.isFailure)
        assertEquals(0, folder.opened)
        assertEquals(1, folder.peak)
    }

    @Test
    fun aLargeEntryCanCrossManyBlocksWhileAProviderShortWriteIsNeverPublished() = runBlocking {
        val payload = ByteArray(1024 * 1024 + 11) { (it * 31).toByte() }
        val media =
            PortableMedia(
                "1",
                "Essai",
                "",
                1L,
                Kind.AUDIO,
                "media/test.wav",
                payload.size.toLong(),
                payload.sha256(),
            )
        val manifest = PortableManifest(listOf(PortableList("Liste", listOf("1"))), listOf(media))
        val limit = 203_567L
        suspend fun write(folder: Folder) =
            splitPortable(folder, limit) { output ->
                ZipOutputStream(output).use { zip ->
                    zip.setLevel(0)
                    zip.putNextEntry(ZipEntry("kava.json"))
                    zip.write(manifest.encode())
                    zip.closeEntry()
                    zip.putNextEntry(ZipEntry(media.file))
                    zip.write(payload)
                    zip.closeEntry()
                }
            }
        val complete = Folder()
        val result = write(complete)
        assertEquals(6, result.parts.size)
        assertTrue(result.parts.dropLast(1).all { it.bytes == limit })
        assertEquals(manifest, inspectPortableParts(complete).manifest)
        val short = Folder().apply { truncate = volumeName(5) }
        assertTrue(runCatching { write(short) }.exceptionOrNull() is KavaError)
        assertTrue(short.data.isEmpty())
        assertFalse(PARTS_DESCRIPTOR in short.created)
        assertEquals(0, short.opened)
    }

    @Test
    fun fullVolumeNeverAddsAnEmptyPartAndFailureNeverDeletesAnotherFile() = runBlocking {
        val packed = zip()
        val exact = Folder()
        assertEquals(1, splitPortable(exact, packed.size.toLong()) { it.write(packed) }.parts.size)
        val bytes = "keep".toByteArray()
        val blocked = Folder()
        blocked.data["kava.zip.0001"] = bytes
        assertTrue(runCatching { splitPortable(blocked, 521) { it.write(packed) } }.isFailure)
        assertArrayEquals(bytes, blocked.data["kava.zip.0001"])
        assertTrue(blocked.created.isEmpty())
        for (failed in listOf("kava.zip.0002", "kava.parts.json")) {
            val folder = Folder().also { it.fail = failed }
            assertTrue(runCatching { splitPortable(folder, 521) { it.write(packed) } }.isFailure)
            assertTrue(folder.data.isEmpty())
            assertEquals(0, folder.opened)
        }
        val partial = Folder()
        assertTrue(
            runCatching {
                    coroutineScope {
                        splitPortable(partial, 521) { sink ->
                            sink.write(packed, 0, 540)
                            cancel()
                            sink.write(packed, 540, packed.size - 540)
                        }
                    }
                }
                .exceptionOrNull() is CancellationException
        )
        assertTrue(partial.data.isEmpty())
    }
}
