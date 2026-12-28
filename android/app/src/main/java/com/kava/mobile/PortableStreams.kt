package com.kava.mobile

import java.io.File
import java.io.FilterInputStream
import java.io.InputStream
import java.io.OutputStream
import java.security.MessageDigest
import kotlin.coroutines.CoroutineContext
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive

private const val BLOCK = 128 * 1024

/** One provider handle and a bounded buffer, even for a ZIP64 archive. */
private class PartInput(
    val folder: PortablePartFolder,
    val layout: PortableParts,
    val context: CoroutineContext,
    val progress: (Int, Int) -> Unit,
) : InputStream() {
    private val one = ByteArray(1)
    private val digest = MessageDigest.getInstance("SHA-256")
    private var current: InputStream? = null
    private var number = 0
    private var remaining = 0L

    private fun invalid(): Nothing =
        throw KavaError(
            "Le volume $number sur " + layout.parts.size + " est incomplet ou a été modifié."
        )

    override fun read(): Int = if (read(one, 0, 1) < 0) -1 else one[0].toInt() and 255

    override fun read(buffer: ByteArray, off: Int, len: Int): Int {
        if (len == 0) return 0
        context.ensureActive()
        if (current == null) {
            if (number == layout.parts.size) return -1
            remaining = layout.parts[number++].bytes
            progress(number, layout.parts.size)
            current = folder.read(volumeName(number))
        }
        val stream = checkNotNull(current)
        val count = stream.read(buffer, off, minOf(len.toLong(), remaining, BLOCK.toLong()).toInt())
        if (count <= 0) invalid()
        digest.update(buffer, off, count)
        remaining -= count
        if (remaining == 0L) {
            if (
                stream.read() != -1 ||
                    digest.digest().hexDigest() != layout.parts[number - 1].sha256
            )
                invalid()
            current = null
            stream.close()
        }
        return count
    }

    fun verifyRemaining() {
        val block = ByteArray(BLOCK)
        while (read(block) != -1) context.ensureActive()
    }

    override fun close() {
        val stream = current
        current = null
        stream?.close()
    }
}

private class PartOutput(
    val folder: PortablePartFolder,
    val limit: Long,
    val context: CoroutineContext,
    val progress: (Int) -> Unit,
) : OutputStream() {
    private val one = ByteArray(1)
    private val digest = MessageDigest.getInstance("SHA-256")
    private val parts = mutableListOf<PortableVolume>()
    private var current: OutputStream? = null
    private var size = 0L
    private var closed = false

    private fun finish() {
        val stream = current ?: return
        current = null
        stream.close()
        parts += PortableVolume(size, digest.digest().hexDigest())
        size = 0
    }

    override fun write(value: Int) {
        one[0] = value.toByte()
        write(one, 0, 1)
    }

    override fun write(buffer: ByteArray, off: Int, len: Int) {
        check(!closed)
        var consumed = 0
        while (consumed < len) {
            context.ensureActive()
            if (current == null) {
                if (parts.size >= MAX_PORTABLE_VOLUMES)
                    throw KavaError("Archive trop grande. Exporte moins de titres à la fois.")
                progress(parts.size + 1)
                current = folder.create(volumeName(parts.size + 1))
            }
            val n = minOf(limit - size, (len - consumed).toLong(), BLOCK.toLong()).toInt()
            current!!.write(buffer, off + consumed, n)
            digest.update(buffer, off + consumed, n)
            consumed += n
            size += n
            if (size == limit) finish()
        }
    }

    override fun close() {
        closed = true
        finish()
    }

    fun manifest() = PortableParts(parts.sumOf { it.bytes }, parts)
}

internal suspend fun splitPortable(
    folder: PortablePartFolder,
    partBytes: Long,
    writeProgress: (Int) -> Unit = {},
    verifyProgress: (Int, Int) -> Unit = { _, _ -> },
    writeZip: suspend (OutputStream) -> Unit,
): PortableParts {
    require(partBytes in 1..MAX_VOLUME_BYTES)
    val context = currentCoroutineContext()
    try {
        context.ensureActive()
        if (folder.entries().isNotEmpty())
            throw KavaError("Le dossier existe déjà. Choisis une nouvelle destination.")
        val sink = PartOutput(folder, partBytes, context, writeProgress)
        sink.use { writeZip(it) }
        context.ensureActive()
        val parts = sink.manifest()
        parts.checkNames(folder.entries(), false)
        // A provider may truncate or change a write. Publish the descriptor last.
        PartInput(folder, parts, context, verifyProgress).use { it.verifyRemaining() }
        context.ensureActive()
        folder.create(PARTS_DESCRIPTOR).use { it.write(parts.encode()) }
        if (folder.descriptor() != parts) throw KavaError("Écriture incomplète du descriptif.")
        context.ensureActive()
        return parts
    } catch (e: Exception) {
        runCatching { folder.rollback() }
        throw e
    }
}

internal suspend fun inspectPortableParts(
    folder: PortablePartFolder,
    known: Set<String> = emptySet(),
    expected: PortableReview? = null,
    stage: (PortableMedia) -> File? = { null },
    volumeProgress: (Int, Int) -> Unit = { _, _ -> },
    progress: (Int, Int) -> Unit = { _, _ -> },
): PortableReview {
    val parts = folder.descriptor()
    if (expected != null && expected.parts != parts)
        throw KavaError("Les volumes ont changé. Vérifie de nouveau le dossier.")
    return PartInput(folder, parts, currentCoroutineContext(), volumeProgress).use { stream ->
        // ZipInputStream stops at the central directory. Keep its underlying reader
        // open to verify the remaining volumes, including any comment or ZIP64 data.
        val archive =
            object : FilterInputStream(stream) {
                override fun close() = Unit
            }
        val report = inspectPortable(archive, known, expected, stage, progress)
        stream.verifyRemaining()
        if (folder.descriptor() != parts)
            throw KavaError("Les volumes ont changé. Vérifie de nouveau le dossier.")
        report.copy(parts = parts)
    }
}
