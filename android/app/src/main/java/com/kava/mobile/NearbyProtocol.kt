package com.kava.mobile

import java.io.InputStream
import java.net.InetAddress
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Locale

internal const val NEARBY_SCHEME = "kava-nearby"
internal const val NEARBY_CHUNK = 2 * 1024 * 1024
internal const val NEARBY_MAX_ITEMS = 12_000
internal const val NEARBY_MAX_BYTES = 128L * 1024 * 1024 * 1024
internal val nearbyDigest = Regex("[a-f0-9]{64}")
internal val nearbyId = Regex("[a-f0-9]{32}")

internal class NearbyProblem(message: String) : java.io.IOException(message)

internal fun ByteArray.nearbyHex(): String {
    val digits = "0123456789abcdef"
    val text = StringBuilder(size * 2)
    for (b in this) {
        text.append(digits[(b.toInt() and 255) shr 4])
        text.append(digits[b.toInt() and 15])
    }
    return text.toString()
}

internal fun nearbyHash(bytes: ByteArray) =
    MessageDigest.getInstance("SHA-256").digest(bytes).nearbyHex()

internal fun nearbyHash(text: String) = nearbyHash(text.toByteArray())

internal fun nearbyRandom(size: Int = 16) = ByteArray(size).also(SecureRandom()::nextBytes).nearbyHex()

internal fun InputStream.nearbyHash(check: () -> Unit = {}): String {
    val digest = MessageDigest.getInstance("SHA-256")
    val buffer = ByteArray(256 * 1024)
    while (true) {
        check()
        val count = read(buffer)
        if (count < 0) break
        digest.update(buffer, 0, count)
    }
    return digest.digest().nearbyHex()
}

// Parse a canonical, private IPv4 literal. Never resolve a QR-provided host via DNS.
internal data class NearbyAddress(val host: String, val port: Int) {
    val ip: InetAddress

    init {
        val octets = host.split('.').map { value ->
            val n = value.toIntOrNull() ?: -1
            require(n in 0..255 && n.toString() == value)
            n
        }
        require(octets.size == 4)
        require(
            octets[0] == 10 ||
                (octets[0] == 192 && octets[1] == 168) ||
                (octets[0] == 172 && octets[1] in 16..31)
        )
        require(port in 1024..65535)
        ip = InetAddress.getByAddress(ByteArray(4) { octets[it].toByte() })
    }

    override fun toString() = "$host:$port"

    companion object {
        fun parse(text: String): NearbyAddress {
            val (host, port) = text.trim().split(':', limit = 2).also { require(it.size == 2) }
            return NearbyAddress(host, port.toInt()).also { require(it.toString() == text.trim()) }
        }
    }
}

internal class NearbyInvitation(
    val address: NearbyAddress,
    val pin: String,
    val token: String,
    val expires: Long,
) {
    companion object {
        fun parse(text: String, now: Long = System.currentTimeMillis()): NearbyInvitation {
            require(text.length in 120..180)
            val parts = text.split('|')
            require(parts.size == 5 && parts[0] == "KAVA1")
            require(nearbyDigest.matches(parts[2]) && nearbyId.matches(parts[3]))
            val expires = parts[4].toLong()
            if (expires <= now || expires > now + 180_000L)
                throw NearbyProblem("Invitation expirée. Vérifie l’heure et renouvelle le QR sur le PC.")
            return NearbyInvitation(NearbyAddress.parse(parts[1]), parts[2], parts[3], expires)
        }

        fun manual(address: String, fingerprint: String, digits: String): NearbyInvitation {
            val pin = fingerprint.filterNot { it.isWhitespace() }.lowercase(Locale.ROOT)
            val code = digits.filterNot { it.isWhitespace() }
            require(Regex("[0-9a-f]{24}").matches(pin) && Regex("[0-9]{8}").matches(code))
            return NearbyInvitation(NearbyAddress.parse(address), pin, code, System.currentTimeMillis() + 120_000L)
        }
    }
}

internal data class NearbyBlob(val digest: String, val size: Long, val staged: Long = 0L)

internal data class NearbyBudget(val remaining: Long, val peak: Long, val copies: Int) {
    fun fits(available: Long, reserve: Long = 32L * 1024 * 1024): Boolean =
        copies == 0 || (available >= reserve && peak <= available - reserve)
}

internal fun nearbyBudget(items: List<NearbyBlob>, present: Set<String>): NearbyBudget {
    require(items.size <= NEARBY_MAX_ITEMS)
    val missing = items.filter { it.digest !in present }.distinctBy { it.digest }
    val remaining = missing.sumOf {
        require(it.size in 1L..NEARBY_MAX_BYTES && it.staged in 0L..it.size)
        it.size - it.staged
    }
    return NearbyBudget(remaining, remaining + (missing.maxOfOrNull { it.size } ?: 0L), missing.size)
}

internal fun nearbyRangeValid(
    code: Int,
    etag: String?,
    contentRange: String?,
    contentLength: Long,
    version: String,
    start: Long,
    end: Long,
    size: Long,
) = code == 206 && etag == "\"$version\"" && start in 0L..end && end < size &&
    contentRange == "bytes $start-$end/$size" && contentLength == end - start + 1

internal enum class NearbyChange { SAME, PHONE, PC, CONFLICT }

internal fun nearbyChange(base: String?, pc: String, phone: String) =
    when {
        pc == phone -> NearbyChange.SAME
        base == pc -> NearbyChange.PHONE
        base == phone -> NearbyChange.PC
        else -> NearbyChange.CONFLICT
    }
