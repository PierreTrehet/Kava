package com.kava.mobile

import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.io.OutputStream
import org.json.JSONArray
import org.json.JSONObject

internal const val PORTABLE_VOLUME_SIZE = 1L shl 30
internal const val MAX_PORTABLE_VOLUMES = 4096
internal const val PARTS_DESCRIPTOR = "kava.parts.json"
internal const val MAX_VOLUME_BYTES = 2 * PORTABLE_VOLUME_SIZE
private const val MAX_DESCRIPTOR_BYTES = 1024 * 1024
private const val FORMAT = "kava-zip-parts"
private val digestPattern = Regex("[0-9a-f]{64}")

internal data class PortableVolumeEstimate(val count: Int, val required: Long) {
    fun checkSpace(free: Long?) {
        if (free != null && free < required)
            throw KavaError(
                "Espace insuffisant dans ce dossier. Prévois environ " + fileSize(required) + "."
            )
    }
}

// One pass directly to the destination. Allow for uncompressed Deflate blocks,
// ZIP64 headers, the directory, the descriptor and the last partial volume.
internal fun portableVolumeEstimate(
    bytes: Long,
    metadata: Int,
    files: Int,
    limit: Long = PORTABLE_VOLUME_SIZE,
): PortableVolumeEstimate {
    require(bytes >= 0 && limit in 1..MAX_VOLUME_BYTES)
    if (bytes > limit * MAX_PORTABLE_VOLUMES - metadata)
        throw KavaError("Archive trop grande. Exporte moins de titres à la fois.")
    val payload = bytes + metadata
    val estimate = payload + payload / 1024 + 512L * (files + 1) + 128
    val count = ((estimate + limit - 1) / limit).coerceIn(1, MAX_PORTABLE_VOLUMES.toLong()).toInt()
    return PortableVolumeEstimate(count, estimate + count * 128L + 1024)
}

internal fun volumeName(index: Int): String {
    require(index in 1..MAX_PORTABLE_VOLUMES)
    return "kava.zip." + index.toString().padStart(4, '0')
}

internal data class PortableVolume(val bytes: Long, val sha256: String)

internal data class PortableParts(val bytes: Long, val parts: List<PortableVolume>) {
    init {
        require(parts.size in 1..MAX_PORTABLE_VOLUMES)
        val full = parts.first().bytes
        require(full in 1..MAX_VOLUME_BYTES)
        parts.forEachIndexed { i, part ->
            require(part.bytes in 1..full && (i == parts.lastIndex || part.bytes == full))
            require(digestPattern.matches(part.sha256))
        }
        require(bytes == parts.sumOf { it.bytes })
    }

    fun encode(): ByteArray {
        val entries = JSONArray()
        for (part in parts) entries.put(
            JSONObject().put("bytes", part.bytes).put("sha256", part.sha256)
        )
        return JSONObject()
            .put("format", FORMAT)
            .put("version", 1)
            .put("bytes", bytes)
            .put("parts", entries)
            .toString()
            .encodeToByteArray()
            .also { require(it.size <= MAX_DESCRIPTOR_BYTES) }
    }
}

/**
 * Android's JSONTokener accepts duplicate fields, comments and non-decimal integers. These
 * descriptors allow only fixed field names, lower-case digests and positive decimal integers. Parse
 * that small grammar without trusting names as paths.
 */
private class VolumeDescriptor(private val text: String) {
    private var at = 0

    private fun space() {
        while (at < text.length && text[at] in " \n\r\t") at++
    }

    private fun eat(c: Char): Boolean {
        space()
        if (text.getOrNull(at) != c) return false
        at++
        return true
    }

    private fun word(): String {
        require(eat('"'))
        return buildString {
            while (text[at] != '"') {
                require(length < 64)
                val c = text[at++]
                if (c == '\\') {
                    // No other JSON escape can encode one of the allowed characters.
                    require(text[at++] == 'u')
                    val hex = text.substring(at, at + 4)
                    require(hex.all { it in '0'..'9' || it in 'a'..'f' || it in 'A'..'F' })
                    append(hex.toInt(16).toChar())
                    at += 4
                } else append(c)
            }
            at++
        }
    }

    private fun number(): Long {
        space()
        require(text[at] in '1'..'9')
        val start = at++
        while (at < text.length && text[at] in '0'..'9') at++
        return text.substring(start, at).toLong()
    }

    private fun fields(read: (String) -> Unit) {
        require(eat('{'))
        val seen = hashSetOf<String>()
        do {
            val name = word()
            require(seen.add(name) && eat(':'))
            read(name)
        } while (eat(','))
        require(eat('}'))
    }

    private fun part(): PortableVolume {
        var bytes = 0L
        var digest = ""
        fields {
            when (it) {
                "bytes" -> bytes = number()
                "sha256" -> digest = word()
                else -> error("Champ de volume inconnu")
            }
        }
        return PortableVolume(bytes, digest)
    }

    fun parse(): PortableParts {
        var size = 0L
        var format = ""
        var version = 0L
        val parts = mutableListOf<PortableVolume>()
        fields {
            when (it) {
                "format" -> format = word()
                "version" -> version = number()
                "bytes" -> size = number()
                "parts" -> {
                    require(eat('['))
                    do {
                        require(parts.size < MAX_PORTABLE_VOLUMES)
                        parts.add(part())
                    } while (eat(','))
                    require(eat(']'))
                }
                else -> error("Champ d’archive inconnu")
            }
        }
        space()
        require(at == text.length && version == 1L && format == FORMAT)
        return PortableParts(size, parts)
    }
}

private fun badDescriptor(): Nothing =
    throw KavaError("Descriptif kava.parts.json invalide. Demande une nouvelle copie du dossier.")

internal fun parsePortableParts(bytes: ByteArray): PortableParts =
    try {
        require(bytes.size in 1..MAX_DESCRIPTOR_BYTES)
        VolumeDescriptor(bytes.decodeToString(throwOnInvalidSequence = true)).parse()
    } catch (_: Exception) {
        badDescriptor()
    }

/** Receive only documents directly inside the selected directory. */
internal interface PortablePartFolder {
    fun entries(): List<String>

    fun read(name: String): InputStream

    fun create(name: String): OutputStream

    fun rollback()
}

internal fun PortableParts.checkNames(names: List<String>, index: Boolean) {
    val actual = names.toHashSet()
    for (number in 1..parts.size) {
        if (volumeName(number) !in actual)
            throw KavaError(
                "Volume $number sur " +
                    parts.size +
                    " manquant. Réunis tous les volumes dans le même dossier."
            )
    }
    if (names.size != actual.size || actual.size != parts.size + (if (index) 1 else 0))
        throw KavaError("Le dossier doit contenir uniquement les volumes et kava.parts.json.")
}

internal fun PortablePartFolder.descriptor(): PortableParts {
    val names = entries()
    if (PARTS_DESCRIPTOR !in names)
        throw KavaError(
            "Fichier kava.parts.json absent. Choisis le dossier qui contient les volumes."
        )
    val bytes =
        read(PARTS_DESCRIPTOR).use { stream ->
            val out = ByteArrayOutputStream()
            val block = ByteArray(16 * 1024)
            while (true) {
                val count = stream.read(block)
                if (count < 0) break
                if (count == 0 || out.size() + count > MAX_DESCRIPTOR_BYTES) badDescriptor()
                out.write(block, 0, count)
            }
            out.toByteArray()
        }
    return parsePortableParts(bytes).also { it.checkNames(names, true) }
}
