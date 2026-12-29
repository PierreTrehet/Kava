package com.kava.mobile

import android.util.JsonReader
import android.util.JsonToken
import java.io.FilterInputStream
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import org.json.JSONArray
import org.json.JSONObject

// Keep one wire row at a time. A full JSONObject tree alongside UTF-8,
// UTF-16 and the library index can exhaust small Android heaps on refresh.
internal const val NEARBY_JSON_LIMIT = 24 * 1024 * 1024

private class CatalogInput(source: InputStream, private val copy: OutputStream?) : FilterInputStream(source) {
    private var remaining = NEARBY_JSON_LIMIT

    override fun read(bytes: ByteArray, offset: Int, length: Int): Int {
        val n = super.read(bytes, offset, minOf(length, remaining + 1))
        if (n > remaining) throw IOException("Catalogue trop volumineux.")
        if (n > 0) {
            remaining -= n
            copy?.write(bytes, offset, n)
        }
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

private inline fun JsonReader.entries(accept: (JSONObject) -> Unit) {
    var count = 0
    beginArray()
    while (hasNext()) {
        require(++count <= NEARBY_MAX_ITEMS)
        accept(value() as JSONObject)
    }
    endArray()
}

internal fun readNearbyCatalog(source: InputStream, copy: OutputStream? = null): NearbyCatalog {
    val cards = linkedMapOf<String, NearbyItem>()
    val lists = mutableListOf<NearbyList>()
    val batches = mutableListOf<NearbyBatch>()
    var updated: Long? = null
    var policy: NearbyPolicy? = null
    val seen = mutableSetOf<String>()
    JsonReader(CatalogInput(source, copy).reader(Charsets.UTF_8)).use { input ->
        input.beginObject()
        while (input.hasNext()) {
            val field = input.nextName()
            require(seen.size < 128 && seen.add(field))
            when (field) {
                "version" -> require(input.nextInt() == 1)
                "updated" -> updated = input.nextLong()
                "policy" -> policy = NearbyPolicy.parse(input.value() as JSONObject)
                "items" -> input.entries { row ->
                    val card = NearbyItem.parse(row)
                    require(cards.put(card.id, card) == null)
                }
                "lists" -> input.entries { lists.add(NearbyList.parse(it)) }
                "batches" -> input.entries { batches.add(NearbyBatch.parse(it)) }
                else -> input.skipValue()
            }
        }
        input.endObject()
        require(input.peek() == JsonToken.END_DOCUMENT)
    }
    require(seen.containsAll(listOf("version", "items", "lists", "batches")))
    return NearbyCatalog(requireNotNull(updated), requireNotNull(policy), cards, lists, batches)
}
