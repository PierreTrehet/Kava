package com.kava.mobile

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.AtomicFile
import java.io.File
import java.io.InputStream
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import kotlinx.coroutines.flow.MutableStateFlow
import org.json.JSONArray
import org.json.JSONObject

private fun AtomicFile.save(data: ByteArray) {
    val stream = startWrite()
    try {
        stream.write(data)
        finishWrite(stream)
    } catch (error: Exception) {
        failWrite(stream)
        throw error
    }
}

private fun JSONObject.nearbyMap(key: String): Map<String, String> {
    val map = optJSONObject(key) ?: return emptyMap()
    return map.keys().asSequence().associateWith { map.getString(it) }
}

private const val KEY = "com.kava.mobile.nearby.v1"

internal class NearbyVault(app: Kava) {
    private val root = File(app.noBackupFilesDir, "nearby-v1").also { it.mkdirs() }
    private val identities = AtomicFile(File(root, "devices.enc"))

    private fun key(create: Boolean): SecretKey {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (store.getKey(KEY, null) as? SecretKey)?.let { return it }
        check(create)
        val spec = KeyGenParameterSpec.Builder(
            KEY, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
        ).setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).setKeySize(256).build()
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
            .apply { init(spec) }.generateKey()
    }

    @Synchronized
    fun load(): List<NearbyDevice> {
        val encrypted = try { identities.readFully() } catch (_: java.io.FileNotFoundException) {
            return emptyList()
        }
        require(encrypted.size in 28..64 * 1024)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, key(false), GCMParameterSpec(128, encrypted, 0, 12))
        val plain = cipher.doFinal(encrypted, 12, encrypted.size - 12)
        try {
            return JSONArray(String(plain, Charsets.UTF_8)).nearbyEntries { item ->
                NearbyDevice(
                    item.getString("id"), item.nearbyText("name"),
                    NearbyAddress.parse(item.getString("address")), item.getString("pin"),
                    item.getString("secret"), true,
                )
            }
        } finally { plain.fill(0) }
    }

    @Synchronized
    fun save(devices: List<NearbyDevice>) {
        val saved = devices.filter { it.remember }
        if (saved.isEmpty()) {
            identities.delete()
            return
        }
        require(saved.size <= 16)
        val data = JSONArray()
        for (device in saved) data.put(
            JSONObject().put("id", device.id).put("name", device.name)
                .put("address", device.address.toString()).put("pin", device.pin)
                .put("secret", device.secret)
        )
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key(true))
        check(cipher.iv.size == 12)
        val plain = data.toString().toByteArray()
        try { identities.save(cipher.iv + cipher.doFinal(plain)) } finally { plain.fill(0) }
    }

    fun profile(device: NearbyDevice): NearbyProfile {
        require(nearbyId.matches(device.id))
        return NearbyProfile(File(root, device.id), device.remember)
    }

    // Only this component's own private scratch directories. Published files
    // and the Room index live outside this root and are never touched on revoke.
    fun clean(keep: Set<String>) {
        root.listFiles()?.filter {
            nearbyId.matches(it.name) && it.name !in keep && it.canonicalFile.parentFile == root.canonicalFile
        }?.forEach { it.deleteRecursively() }
    }

    fun forgetCredentials() {
        identities.delete()
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        if (store.containsAlias(KEY)) store.deleteEntry(KEY)
    }
}

internal data class NearbyRef(val local: String, val version: String, val digest: String) {
    fun toJson() = JSONObject().put("local", local).put("version", version).put("digest", digest)
}

internal data class NearbyEntry(val time: Long, val text: String)

internal data class NearbyLocal(
    val prefs: NearbyPrefs = NearbyPrefs(),
    val refs: Map<String, NearbyRef> = emptyMap(),
    val lists: Map<String, String> = emptyMap(),
    val bases: Map<String, String> = emptyMap(),
    val playback: Map<String, String> = emptyMap(),
    val lastSync: Long = 0,
    val journal: List<NearbyEntry> = emptyList(),
    val sending: String = "",
    val receiving: String = "",
    val receipts: Map<String, String> = emptyMap(),
    val streaming: NearbyPhoneSelection = NearbyPhoneSelection.initial,
) {
    fun logged(text: String): NearbyLocal = copy(
        journal = listOf(NearbyEntry(System.currentTimeMillis(), text.take(160))) + journal.take(59)
    )

    fun withPlayback(id: String, position: Long, time: Long): NearbyLocal {
        if ((playback["$id|date"]?.toLongOrNull() ?: 0) > time) return this
        val next = (playback + (id to position.toString()) + ("$id|date" to time.toString()))
        if (next.size <= 400) return copy(playback = next)
        val keep = next.keys.filter { it.endsWith("|date") }
            .sortedByDescending { next[it]?.toLongOrNull() ?: 0L }
            .take(200).mapTo(hashSetOf()) { it.removeSuffix("|date") }
        return copy(playback = next.filterKeys { it.removeSuffix("|date") in keep })
    }

    fun toJson(): JSONObject {
        val references = JSONObject()
        for ((id, value) in refs) references.put(id, value.toJson())
        val history = JSONArray()
        journal.forEach { history.put(JSONObject().put("time", it.time).put("text", it.text)) }
        return JSONObject().put("prefs", prefs.toJson()).put("refs", references)
            .put("lists", JSONObject(lists)).put("bases", JSONObject(bases))
            .put("playback", JSONObject(playback)).put("lastSync", lastSync)
            .put("journal", history).put("sending", sending).put("receiving", receiving)
            .put("receipts", JSONObject(receipts)).put("streaming", streaming.toJson())
    }

    companion object {
        fun parse(obj: JSONObject): NearbyLocal {
            val refs = obj.optJSONObject("refs") ?: JSONObject()
            return NearbyLocal(
                NearbyPrefs.parse(obj.optJSONObject("prefs")),
                refs.keys().asSequence().associateWith { id ->
                    val item = refs.getJSONObject(id)
                    NearbyRef(item.getString("local"), item.getString("version"), item.getString("digest"))
                },
                obj.nearbyMap("lists"), obj.nearbyMap("bases"), obj.nearbyMap("playback"),
                obj.optLong("lastSync"), obj.optJSONArray("journal")?.nearbyEntries {
                    NearbyEntry(it.getLong("time"), it.getString("text"))
                }.orEmpty(),
                obj.optString("sending"), obj.optString("receiving"), obj.nearbyMap("receipts"),
                NearbyPhoneSelection.parse(obj.optJSONObject("streaming")),
            )
        }
    }
}

internal class NearbyProfile(private val dir: File, private val remembered: Boolean) {
    private val records = AtomicFile(File(dir, "library.json"))
    private val remote = AtomicFile(File(dir, "catalog.json"))

    init { dir.mkdirs() }

    val local = MutableStateFlow(
        if (remembered) runCatching {
            NearbyLocal.parse(JSONObject(String(records.readFully(), Charsets.UTF_8)))
        }.getOrElse { NearbyLocal() } else NearbyLocal()
    )

    @Synchronized
    fun update(action: (NearbyLocal) -> NearbyLocal) {
        val value = action(local.value)
        if (value == local.value) return
        if (remembered) records.save(value.toJson().toString().toByteArray())
        local.value = value
    }

    fun readCatalog(): NearbyCatalog = synchronized(remote) {
        if (remembered) runCatching {
            remote.openRead().use { readNearbyCatalog(it) }
        }.getOrElse { NearbyCatalog() } else NearbyCatalog()
    }

    // Keep the previous snapshot until the whole response has passed
    // validation. Do not lock receipt and playback updates on the network.
    fun receiveCatalog(source: InputStream): NearbyCatalog = synchronized(remote) {
        if (!remembered) return readNearbyCatalog(source)
        val stream = remote.startWrite()
        try {
            val catalog = readNearbyCatalog(source, stream)
            remote.finishWrite(stream)
            catalog
        } catch (error: Exception) {
            remote.failWrite(stream)
            throw error
        }
    }

    fun part(digest: String, ext: String): File {
        require(nearbyDigest.matches(digest) && Regex("[a-z0-9]{2,5}").matches(ext))
        return File(dir, "$digest.$ext")
    }

    // Never budget for automatic eviction of the user's other cached media.
    fun available() = android.os.StatFs(dir.path).availableBytes

    fun removeParts() {
        dir.listFiles()?.filter { it.isFile && nearbyDigest.matches(it.nameWithoutExtension) }
            ?.forEach { it.delete() }
    }
}
