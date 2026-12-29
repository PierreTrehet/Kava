package com.kava.mobile

import android.util.JsonReader
import android.util.JsonToken
import java.io.FilterInputStream
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.io.Writer
import org.json.JSONArray
import org.json.JSONObject

// Keep one wire row at a time. A full JSONObject tree alongside UTF-8,
// UTF-16 and the library index can exhaust small Android heaps on refresh.
internal const val NEARBY_JSON_LIMIT = 24 * 1024 * 1024
private val catalogFields = setOf("version", "updated", "policy", "items", "lists", "batches")

private class CatalogInput(source: InputStream) : FilterInputStream(source) {
    private var remaining = NEARBY_JSON_LIMIT

    override fun read(bytes: ByteArray, offset: Int, length: Int): Int {
        val n = super.read(bytes, offset, minOf(length, remaining + 1))
        if (n > remaining) throw IOException("Catalogue trop volumineux.")
        if (n > 0) remaining -= n
        return n
    }

    override fun read(): Int {
        val byte = ByteArray(1)
        return if (read(byte, 0, 1) == 1) byte[0].toInt() and 255 else -1
    }
}

// Reuse the exact validation, limits and label filtering of the existing
// wire parsers, including nested lists, playback positions and optional tags.
private fun JsonReader.value(depth: Int = 0): Any {
    require(depth <= 8)
    return when (peek()) {
        JsonToken.BEGIN_OBJECT -> JSONObject().also { row ->
            beginObject()
            while (hasNext()) {
                val key = nextName()
                require(row.length() < 128 && !row.has(key))
                row.put(key, value(depth + 1))
            }
            endObject()
        }
        JsonToken.BEGIN_ARRAY -> JSONArray().also { array ->
            beginArray()
            while (hasNext()) {
                require(array.length() < NEARBY_MAX_ITEMS)
                array.put(value(depth + 1))
            }
            endArray()
        }
        JsonToken.STRING -> nextString()
        JsonToken.NUMBER -> nextLong()
        JsonToken.BOOLEAN -> nextBoolean()
        JsonToken.NULL -> {
            nextNull()
            JSONObject.NULL
        }
        else -> throw IOException("Catalogue incomplet.")
    }
}

private inline fun JsonReader.entries(copy: Writer?, accept: (JSONObject) -> Unit) {
    var count = 0
    copy?.write("[")
    beginArray()
    while (hasNext()) {
        require(++count <= NEARBY_MAX_ITEMS)
        val row = value() as JSONObject
        accept(row)
        if (count > 1) copy?.write(",")
        copy?.write(row.toString())
    }
    endArray()
    copy?.write("]")
}

internal fun readNearbyCatalog(source: InputStream, copy: OutputStream? = null): NearbyCatalog {
    val cards = linkedMapOf<String, NearbyItem>()
    val lists = mutableListOf<NearbyList>()
    val batches = mutableListOf<NearbyBatch>()
    var updated: Long? = null
    var policy: NearbyPolicy? = null
    val seen = mutableSetOf<String>()
    // Cache each validated row separately. A playback-only page must not
    // become a persistent bookmark. Keep explicit offers and access rights.
    val cache = copy?.bufferedWriter()
    cache?.write("{")
    JsonReader(CatalogInput(source).reader(Charsets.UTF_8)).use { input ->
        input.beginObject()
        while (input.hasNext()) {
            val field = input.nextName()
            require(seen.size < 128 && seen.add(field))
            if (field !in catalogFields) {
                input.skipValue()
                continue
            }
            if (seen.count { it in catalogFields } > 1) cache?.write(",")
            cache?.write("\"$field\":")
            when (field) {
                "version" -> {
                    require(input.nextInt() == 1)
                    cache?.write("1")
                }
                "updated" -> {
                    updated = input.nextLong()
                    cache?.write(updated.toString())
                }
                "policy" -> {
                    val row = input.value() as JSONObject
                    policy = NearbyPolicy.parse(row)
                    cache?.write(row.toString())
                }
                "items" -> input.entries(cache) { row ->
                    val card = NearbyItem.parse(row)
                    require(cards.put(card.id, card) == null)
                    if (row.remove("webStream") != null && !card.file) row.remove("streaming")
                }
                "lists" -> input.entries(cache) { lists.add(NearbyList.parse(it)) }
                "batches" -> input.entries(cache) { batches.add(NearbyBatch.parse(it)) }
            }
        }
        input.endObject()
        require(input.peek() == JsonToken.END_DOCUMENT)
    }
    require(seen.containsAll(catalogFields))
    cache?.write("}")
    cache?.flush()
    return NearbyCatalog(requireNotNull(updated), requireNotNull(policy), cards, lists, batches)
}
