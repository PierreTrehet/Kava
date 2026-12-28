package com.kava.mobile

import androidx.room.*
import kotlinx.coroutines.flow.Flow
import org.json.JSONArray
import org.json.JSONObject

@Entity(
    tableName = "recording_metadata",
    foreignKeys =
        [
            ForeignKey(
                entity = Media::class,
                parentColumns = ["id"],
                childColumns = ["mediaId"],
                onDelete = ForeignKey.CASCADE,
            )
        ],
)
data class RecordingMetadata(
    @PrimaryKey val mediaId: String,
    val bytes: Long,
    val chapters: String = "[]",
    val mean: Double? = null,
    val peak: Double? = null,
    val trackGain: Double? = null,
    val albumGain: Double? = null,
    val albumPeak: Double? = null,
) {
    internal fun level() = PlaybackLevel(mean, peak, trackGain, albumGain, albumPeak)

    internal fun sections(): List<Chapter> {
        val data = JSONArray(chapters)
        return List(data.length()) {
            val row = data.getJSONObject(it)
            Chapter(row.getString("name"), row.getLong("from"), row.getLong("to"))
        }
    }
}

internal fun RecordingMetadata.enrich(chapters: List<Chapter>, level: PlaybackLevel) =
    copy(
        chapters =
            JSONArray()
                .apply {
                    chapters.forEach {
                        put(
                            JSONObject()
                                .put("name", it.title)
                                .put("from", it.start)
                                .put("to", it.end)
                        )
                    }
                }
                .toString(),
        mean = level.mean ?: mean,
        peak = level.peak ?: peak,
        trackGain = level.trackGain ?: trackGain,
        albumGain = level.albumGain ?: albumGain,
        albumPeak = level.albumPeak ?: albumPeak,
    )

@Entity(
    tableName = "personal_captions",
    foreignKeys =
        [
            ForeignKey(
                entity = Media::class,
                parentColumns = ["id"],
                childColumns = ["mediaId"],
                onDelete = ForeignKey.CASCADE,
            )
        ],
)
data class PersonalCaptions(
    @PrimaryKey val mediaId: String,
    val uri: String = "",
    val name: String = "",
    val language: String = "",
    val offset: Long = 0,
    val size: Int = 18,
    val contrast: Boolean = true,
    val active: Boolean = false,
)

@Entity(
    tableName = "caption_lines",
    indices = [Index("mediaId")],
    foreignKeys =
        [
            ForeignKey(
                entity = Media::class,
                parentColumns = ["id"],
                childColumns = ["mediaId"],
                onDelete = ForeignKey.CASCADE,
            )
        ],
)
data class CaptionLine(
    @PrimaryKey(autoGenerate = true) val rowid: Long = 0,
    val mediaId: String,
    val name: String,
    val language: String,
    val start: Long,
    val text: String,
    val searchable: String,
)

@Fts4(contentEntity = CaptionLine::class, tokenizer = FtsOptions.TOKENIZER_UNICODE61)
@Entity(tableName = "caption_words")
data class IndexedWords(val searchable: String)

data class AlbumLevel(@Embedded val profile: RecordingMetadata, val seconds: Long)

private const val CAPTION_RESULTS =
    """
    SELECT c.rowid AS rowid, c.mediaId, c.name, c.language, c.text, c.searchable,
        MAX(0, c.start + COALESCE(p.offset, 0)) AS start
    FROM caption_lines c
    LEFT JOIN personal_captions p ON p.mediaId=c.mediaId AND p.name=c.name AND p.language=c.language
"""

@Dao
interface PlaybackData {
    @Query("SELECT * FROM recording_metadata WHERE mediaId=:id")
    fun observeMetadata(id: String): Flow<RecordingMetadata?>

    @Query("SELECT * FROM recording_metadata WHERE mediaId=:id")
    suspend fun metadata(id: String): RecordingMetadata?

    @Query("SELECT * FROM recording_metadata WHERE chapters != '[]'")
    fun observeChapters(): Flow<List<RecordingMetadata>>

    @Query(
        """SELECT r.*, m.seconds FROM recording_metadata r JOIN media m ON m.id=r.mediaId
        WHERE m.album=:album AND m.size=r.bytes AND m.phase='READY' AND m.kind='AUDIO'"""
    )
    suspend fun album(album: String): List<AlbumLevel>

    @Upsert suspend fun store(row: RecordingMetadata)

    @Query("SELECT * FROM personal_captions WHERE mediaId=:id")
    fun captions(id: String): Flow<PersonalCaptions?>

    @Query("SELECT * FROM personal_captions WHERE mediaId=:id")
    suspend fun attachment(id: String): PersonalCaptions?

    @Upsert suspend fun storeAttachment(captions: PersonalCaptions)

    @Query("DELETE FROM caption_lines WHERE mediaId=:id AND name=:name AND language=:language")
    suspend fun clearAttachmentLines(id: String, name: String, language: String)

    @Query("DELETE FROM personal_captions WHERE mediaId=:id")
    suspend fun removeAttachment(id: String)

    @Transaction
    suspend fun bind(captions: PersonalCaptions) {
        val previous = attachment(captions.mediaId)
        if (
            previous != null &&
                (previous.uri != captions.uri ||
                    previous.name != captions.name ||
                    previous.language != captions.language)
        ) {
            clearAttachmentLines(previous.mediaId, previous.name, previous.language)
        }
        storeAttachment(captions)
    }

    @Transaction
    suspend fun unbind(id: String) {
        val previous = attachment(id) ?: return
        clearAttachmentLines(id, previous.name, previous.language)
        removeAttachment(id)
    }

    @Query("SELECT COUNT(*) FROM caption_lines WHERE mediaId=:id")
    fun lineCount(id: String): Flow<Int>

    @Query("SELECT COUNT(*) FROM caption_lines") fun totalLines(): Flow<Int>

    @Query("DELETE FROM caption_lines WHERE mediaId=:id") suspend fun clearLines(id: String)

    @Query("DELETE FROM caption_lines") suspend fun clearAllLines()

    @Insert suspend fun addLines(rows: List<CaptionLine>)

    @Transaction
    suspend fun replaceLines(id: String, rows: List<CaptionLine>) {
        require(rows.all { it.mediaId == id })
        clearLines(id)
        rows.chunked(500).forEach { addLines(it) }
    }

    @Query(
        CAPTION_RESULTS +
            """ JOIN caption_words ON caption_words.rowid=c.rowid
        WHERE caption_words.searchable MATCH :text ORDER BY c.mediaId, c.start LIMIT 200"""
    )
    suspend fun firstMatches(text: String): List<CaptionLine>

    // Room inserts each transcript chronologically. Pick its first hit on long transcripts
    // too, using SQLite features already present on Android 10.
    @Query(
        CAPTION_RESULTS +
            """ WHERE c.rowid IN (
        SELECT MIN(lines.rowid) FROM caption_lines lines JOIN caption_words ON caption_words.rowid=lines.rowid
        WHERE caption_words.searchable MATCH :text GROUP BY lines.mediaId LIMIT 200
    ) ORDER BY c.mediaId"""
    )
    suspend fun episodeMatches(text: String): List<CaptionLine>

    @Transaction
    suspend fun search(text: String): List<CaptionLine> {
        if (text.isBlank()) return emptyList()
        val results = firstMatches(text)
        if (results.size < 200) return results
        return (episodeMatches(text) + results).distinctBy { it.rowid }.take(200)
    }
}

internal fun captionsQuery(input: String): String =
    Regex("""[\p{L}\p{N}]+""")
        .findAll(input.searchKey())
        .take(10)
        .map { it.value.take(64) + "*" }
        .joinToString(" ")

internal fun List<Caption>.indexed(mediaId: String, name: String, lang: String, offset: Long = 0) =
    map {
        CaptionLine(
            mediaId = mediaId,
            name = name,
            language = lang,
            start = (it.start + offset).coerceAtLeast(0),
            text = it.text,
            searchable = it.text.searchKey(),
        )
    }
