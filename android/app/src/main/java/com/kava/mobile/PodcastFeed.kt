package com.kava.mobile

import androidx.room.Dao
import androidx.room.Entity
import androidx.room.ForeignKey
import androidx.room.Index
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.PrimaryKey
import androidx.room.Query
import androidx.room.Upsert
import java.io.StringReader
import javax.xml.parsers.SAXParserFactory
import kotlinx.coroutines.flow.Flow
import org.xml.sax.Attributes
import org.xml.sax.InputSource
import org.xml.sax.helpers.DefaultHandler

@Entity(tableName = "feeds")
data class Feed(
    @PrimaryKey val url: String,
    val title: String,
    val channel: Boolean,
    val checked: Long = 0L,
    val automatic: Boolean = false,
    val limit: Int = 0,
    val error: String = "",
)

@Entity(
    tableName = "episodes",
    indices = [Index("feed")],
    foreignKeys =
        [
            ForeignKey(
                entity = Feed::class,
                parentColumns = ["url"],
                childColumns = ["feed"],
                onDelete = ForeignKey.CASCADE,
            )
        ],
)
data class Episode(
    @PrimaryKey val id: String,
    val feed: String,
    val url: String,
    val title: String,
    val creator: String,
    val seconds: Long,
    val kind: Kind,
    val added: Long,
    val read: Boolean = false,
    val bytes: Long = 0,
    val thumbnail: String = "",
) {
    fun candidate() = Candidate(url, title, creator, thumbnail, seconds, estimatedBytes = bytes)
}

@Dao
interface FeedDao {
    @Query("SELECT * FROM feeds ORDER BY title COLLATE NOCASE") fun observe(): Flow<List<Feed>>

    @Query("SELECT * FROM feeds WHERE automatic=1") suspend fun automatic(): List<Feed>

    @Query("SELECT * FROM feeds WHERE url=:url") suspend fun get(url: String): Feed?

    @Upsert suspend fun put(feed: Feed)

    @Query("DELETE FROM feeds WHERE url=:url") suspend fun remove(url: String)

    @Query("SELECT * FROM episodes ORDER BY added DESC, rowid") fun inbox(): Flow<List<Episode>>

    @Query("SELECT * FROM episodes WHERE feed=:url") suspend fun entries(url: String): List<Episode>

    @Insert(onConflict = OnConflictStrategy.IGNORE) suspend fun add(episodes: List<Episode>)

    @Query("UPDATE episodes SET read=:seen WHERE id=:id")
    suspend fun seen(id: String, seen: Boolean)

    @Query("UPDATE feeds SET error=:message WHERE url=:url")
    suspend fun error(url: String, message: String)
}

internal data class PodcastPage(val title: String, val entries: List<Episode>)

internal fun List<Episode>.newFor(existing: List<Episode>): List<Episode> {
    val known = existing.mapTo(hashSetOf()) { it.id }
    return filter { known.add(it.id) }
}

private fun feedDuration(text: String): Long {
    val parts = text.split(':')
    if (parts.size !in 1..3) return 0
    return parts.fold(0L) { time, part ->
        time * 60 + (part.toLongOrNull()?.coerceIn(0, 1_000_000) ?: return 0)
    }
}

/** A feed is text, never a source of external entities, scripts or implicit requests. */
internal fun readPodcast(url: String, xml: String): PodcastPage {
    require(
        xml.length <= 4 * 1024 * 1024 &&
            !xml.contains("<!DOCTYPE", ignoreCase = true) &&
            !xml.contains("<!ENTITY", ignoreCase = true)
    )
    val episodes = mutableListOf<Episode>()
    var name = ""
    var inItem = false
    var title = ""
    var guid = ""
    var enclosure = ""
    var link = ""
    var image = ""
    var length = 0L
    var seconds = 0L
    var kind = Kind.AUDIO
    val text = StringBuilder()
    val instant = System.currentTimeMillis()
    val parser = SAXParserFactory.newInstance().apply { isNamespaceAware = true }.newSAXParser()
    val handler =
        object : DefaultHandler() {
            override fun resolveEntity(publicId: String?, systemId: String?) =
                InputSource(StringReader(""))

            override fun startElement(
                uri: String,
                localName: String,
                qName: String,
                attributes: Attributes,
            ) {
                text.clear()
                val tag = localName.ifBlank { qName.substringAfter(':') }.lowercase()
                if (tag == "item" || tag == "entry") {
                    inItem = true
                    title = ""
                    guid = ""
                    enclosure = ""
                    link = ""
                    image = ""
                    seconds = 0L
                    length = 0L
                    kind = Kind.AUDIO
                } else if (inItem) {
                    if (
                        tag == "enclosure" ||
                            tag == "link" && attributes.getValue("rel") == "enclosure"
                    ) {
                        enclosure =
                            attributes.getValue("url") ?: attributes.getValue("href").orEmpty()
                        length =
                            attributes.getValue("length")?.toLongOrNull()?.coerceAtLeast(0) ?: 0
                        if (attributes.getValue("type").orEmpty().startsWith("video/"))
                            kind = Kind.VIDEO
                    } else if (tag == "image") image = attributes.getValue("href").orEmpty()
                    else if (tag == "link") link = attributes.getValue("href").orEmpty()
                }
            }

            override fun characters(chars: CharArray, start: Int, length: Int) {
                if (text.length < 8192)
                    text.append(chars, start, length.coerceAtMost(8192 - text.length))
            }

            override fun endElement(uri: String, localName: String, qName: String) {
                val value = text.toString().trim()
                when (localName.ifBlank { qName.substringAfter(':') }.lowercase()) {
                    "title" ->
                        if (inItem) title = value.take(400)
                        else if (name.isEmpty()) name = value.take(200)
                    "guid",
                    "id" -> if (inItem) guid = value
                    "link" -> if (inItem && value.isNotBlank()) link = value
                    "duration" -> if (inItem) seconds = feedDuration(value)
                    "item",
                    "entry" -> {
                        inItem = false
                        val page = Links.stable(enclosure) ?: Links.stable(link) ?: return
                        val key = (url + "\n" + guid.ifBlank { page }).encodeToByteArray().sha256()
                        episodes +=
                            Episode(
                                key,
                                url,
                                page,
                                title.ifBlank { Links.source(page) },
                                name,
                                seconds,
                                kind,
                                instant,
                                bytes = length,
                                thumbnail = Links.stable(image).orEmpty(),
                            )
                    }
                }
                text.clear()
            }
        }
    parser.parse(InputSource(StringReader(xml)), handler)
    if (episodes.isEmpty()) throw KavaError("Aucun épisode avec une adresse stable dans ce flux.")
    return PodcastPage(name.ifBlank { Links.source(url) }, episodes.distinctBy { it.id })
}
