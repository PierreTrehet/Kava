package com.kava.mobile

import java.io.InputStream
import java.security.MessageDigest
import okhttp3.OkHttpClient
import okhttp3.Request
import org.bouncycastle.openpgp.PGPObjectFactory
import org.bouncycastle.openpgp.PGPPublicKeyRingCollection
import org.bouncycastle.openpgp.PGPSignatureList
import org.bouncycastle.openpgp.PGPUtil
import org.bouncycastle.openpgp.operator.bc.BcKeyFingerprintCalculator
import org.bouncycastle.openpgp.operator.bc.BcPGPContentVerifierBuilderProvider
import org.json.JSONObject

internal val engineTag = Regex("""\d{4}\.\d{2}\.\d{2}(?:\.\d{1,6})?""")

internal fun newerEngine(candidate: String, installed: String): Boolean {
    if (!engineTag.matches(candidate) || !engineTag.matches(installed)) return false
    val date = candidate.take(10).compareTo(installed.take(10))
    fun revision(tag: String) = tag.drop(11).toIntOrNull() ?: 0
    return date > 0 || date == 0 && revision(candidate) > revision(installed)
}

internal fun ByteArray.sha256(): String =
    MessageDigest.getInstance("SHA-256").digest(this).joinToString("") { "%02x".format(it) }

/** The trust anchor is the yt-dlp project key shipped inside this signed APK. */
internal fun verifiedDigest(key: InputStream, sums: ByteArray, detached: ByteArray): String {
    val calculator = BcKeyFingerprintCalculator()
    val trusted = PGPPublicKeyRingCollection(PGPUtil.getDecoderStream(key), calculator)
    val objects = PGPObjectFactory(PGPUtil.getDecoderStream(detached.inputStream()), calculator)
    val signatures = objects.nextObject() as PGPSignatureList
    require(signatures.size() == 1)
    val signature = signatures[0]
    signature.init(
        BcPGPContentVerifierBuilderProvider(),
        requireNotNull(trusted.getPublicKey(signature.keyID)),
    )
    signature.update(sums)
    require(signature.verify())
    return sums
        .decodeToString()
        .lineSequence()
        .single { it.matches(Regex("[a-f0-9]{64}  yt-dlp")) }
        .take(64)
}

internal class EngineRelease(private val app: Kava) {
    private val client by lazy {
        OkHttpClient.Builder()
            .followSslRedirects(false)
            .callTimeout(45, java.util.concurrent.TimeUnit.SECONDS)
            .build()
    }

    private fun fetch(url: String, limit: Long): ByteArray {
        if (!app.transfers.permittedNetwork()) throw KavaError(Transfers.NETWORK_PAUSE)
        val request =
            Request.Builder()
                .url(url)
                .header("User-Agent", "Kava-Android/${BuildConfig.VERSION_NAME}")
                .build()
        client.newCall(request).execute().use { response ->
            check(response.isSuccessful)
            val body = requireNotNull(response.body)
            require(body.contentLength() <= limit)
            val source = body.source()
            require(!source.request(limit + 1))
            return source.readByteArray()
        }
    }

    fun latest(): String {
        val json = fetch("https://api.github.com/repos/yt-dlp/yt-dlp/releases/latest", 512 * 1024L)
        val release = JSONObject(json.decodeToString())
        require(!release.optBoolean("draft") && !release.optBoolean("prerelease"))
        return release.getString("tag_name").also { require(engineTag.matches(it)) }
    }

    fun digest(version: String): String {
        require(engineTag.matches(version))
        val root = "https://github.com/yt-dlp/yt-dlp/releases/download/$version"
        val sums = fetch("$root/SHA2-256SUMS", 64 * 1024L)
        val detached = fetch("$root/SHA2-256SUMS.sig", 16 * 1024L)
        return app.resources.openRawResource(R.raw.yt_dlp_release_key).use {
            verifiedDigest(it, sums, detached)
        }
    }

    fun download(version: String): ByteArray {
        val digest = digest(version)
        return fetch(
                "https://github.com/yt-dlp/yt-dlp/releases/download/$version/yt-dlp",
                16 * 1024 * 1024L,
            )
            .also { require(it.sha256() == digest) }
    }
}
