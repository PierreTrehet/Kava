package com.kava.mobile

import java.io.DataInputStream
import java.io.File
import java.security.MessageDigest

// Keep filenames opaque. Even if a PC accidentally reuses an artwork key,
// neither a different pairing, title nor file edition may see these pixels.
internal fun NearbyItem.artworkFile(peer: String): String? {
    if (!artwork || !nearbyDigest.matches(peer)) return null
    val revision = artworkKey?.takeIf(nearbyDigest::matches) ?: return null
    return "$peer-" + nearbyHash("$playbackId/$revision")
}

private val filename = Regex("[a-f0-9]{64}-[a-f0-9]{64}")
private const val CHECKSUM = 32
internal const val NEARBY_ART_DIR = "nearby-art-v1"

private fun checksum(name: String, bytes: ByteArray): ByteArray =
    MessageDigest.getInstance("SHA-256").apply { update(name.toByteArray()) }.digest(bytes)

internal class NearbyArtworkCache(
    private val cache: File,
    private val maxCount: Int = 512,
    private val maxBytes: Long = 32L * 1024 * 1024,
    private val decode: (ByteArray) -> Boolean,
) {
    private val entries = LinkedHashMap<String, Long>(16, 0.75f, true)
    private var total = 0L
    private var scanned = false

    // One index for all peers. Android may evict any file while we run.
    private fun folder(): File {
        val root = File(cache.canonicalFile, NEARBY_ART_DIR)
        check(root.canonicalFile == root)
        if (!scanned) {
            root.listFiles()?.sortedBy { it.lastModified() }?.forEach { file ->
                val size = file.length()
                if (file.canonicalFile == file && filename.matches(file.name) && file.isFile &&
                    size in (CHECKSUM + 1L)..(NEARBY_CHUNK + CHECKSUM).toLong()) {
                    entries[file.name] = size
                    total += size
                } else file.delete()
            }
            trim(root)
            scanned = true
        }
        return root
    }

    private fun remove(root: File, name: String) {
        total -= entries.remove(name) ?: 0
        File(root, name).delete()
    }

    private fun trim(root: File) {
        while (entries.isNotEmpty() && (entries.size > maxCount || total > maxBytes))
            remove(root, entries.keys.first())
    }

    @Synchronized
    fun read(name: String): ByteArray? {
        if (!filename.matches(name)) return null
        return try {
            val root = folder()
            val size = entries[name] ?: return null
            val file = File(root, name)
            try {
                check(file.canonicalFile == file && file.length() == size)
                val digest = ByteArray(CHECKSUM)
                val image = ByteArray(size.toInt() - CHECKSUM)
                DataInputStream(file.inputStream()).use {
                    it.readFully(digest)
                    it.readFully(image)
                }
                check(digest.contentEquals(checksum(name, image)))
                file.setLastModified(System.currentTimeMillis())
                image
            } catch (_: Exception) {
                remove(root, name)
                null
            }
        } catch (_: Exception) { null }
    }

    fun write(name: String, bytes: ByteArray, allowed: () -> Boolean) {
        if (!filename.matches(name) || bytes.size !in 1..NEARBY_CHUNK) return
        try {
            val size = bytes.size + CHECKSUM.toLong()
            // Decoding a new poster should not block an unrelated cache hit.
            if (size > maxBytes || !decode(bytes)) return
            synchronized(this) {
                val root = folder()
                if (!allowed()) return
                root.mkdirs()
                val pending = File.createTempFile("art-", ".tmp", root)
                try {
                    pending.outputStream().use {
                        it.write(checksum(name, bytes))
                        it.write(bytes)
                    }
                    if (!allowed() || !pending.renameTo(File(root, name))) return
                    total += size - (entries.put(name, size) ?: 0)
                    trim(root)
                } finally { pending.delete() }
            }
        } catch (_: Exception) {
            // No space or an unavailable cache must not interrupt the library.
        }
    }

    @Synchronized
    private fun discard(predicate: (String) -> Boolean) {
        try {
            val root = folder()
            entries.keys.filter(predicate).forEach { remove(root, it) }
        } catch (_: Exception) { /* Access is independently checked on every read. */ }
    }

    fun keepDevices(peers: Set<String>) = discard { it.substringBefore('-') !in peers }

    fun keepTitles(peer: String, catalog: NearbyCatalog) {
        // Bound the working set by the cache, not the size of the PC library.
        // On the first connection there are no old keys to compute or remove.
        val retired = synchronized(this) {
            try { folder() } catch (_: Exception) { return }
            entries.keys.filterTo(hashSetOf()) { it.startsWith("$peer-") }
        }
        if (retired.isEmpty()) return
        val offered = catalog.batches.flatMapTo(hashSetOf()) { it.ids }
        for (item in catalog.items.values) {
            if (!item.canShowPoster(false) { item.id in offered }) continue
            item.artworkFile(peer)?.let(retired::remove)
            if (retired.isEmpty()) return
        }
        discard { it in retired }
    }
}
