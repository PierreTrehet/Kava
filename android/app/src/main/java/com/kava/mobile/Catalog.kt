package com.kava.mobile

import androidx.room.AutoMigration
import androidx.room.ColumnInfo
import androidx.room.Dao
import androidx.room.Database
import androidx.room.Entity
import androidx.room.ForeignKey
import androidx.room.Index
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.PrimaryKey
import androidx.room.Query
import androidx.room.RoomDatabase
import androidx.room.Transaction
import java.util.UUID
import kotlinx.coroutines.flow.Flow

enum class Phase(val label: String) {
    QUEUED("En attente"),
    RUNNING("Téléchargement"),
    SAVING("Enregistrement"),
    PAUSED("En pause"),
    ERROR("Échec"),
    READY("Terminé"),
}

@Entity(tableName = "media", indices = [Index("phase"), Index("uri", unique = true)])
data class Media(
    @PrimaryKey val id: String = UUID.randomUUID().toString(),
    val url: String,
    val title: String,
    val creator: String = "",
    val thumbnail: String = "",
    val seconds: Long = 0L,
    val kind: Kind,
    val quality: Quality = Quality.MEDIUM,
    val audioExt: String = "mp3",
    val videoTrack: String = "",
    val audioTrack: String = "",
    val playlistIndex: Int = 0,
    val phase: Phase = Phase.QUEUED,
    val created: Long = System.currentTimeMillis(),
    val completed: Long = 0L,
    val error: String = "",
    val progress: Int = -1,
    val uri: String? = null,
    val fileName: String = "",
    val size: Long = 0L,
    val folder: String = "",
    val imported: Boolean = false,
    val hidden: Boolean = false,
    val favorite: Boolean = false,
    val position: Long = 0L,
    val lastPlayed: Long = 0L,
    @ColumnInfo(defaultValue = "0") val progressive: Boolean = false,
    @ColumnInfo(defaultValue = "-1") val trackNumber: Int = -1,
    @ColumnInfo(defaultValue = "0") val savedLink: Boolean = false,
    @ColumnInfo(defaultValue = "''") val sourcePart: String = "",
    @ColumnInfo(defaultValue = "0") val missing: Boolean = false,
    @ColumnInfo(defaultValue = "''") val fileDigest: String = "",
    @ColumnInfo(defaultValue = "''") val artist: String = "",
    @ColumnInfo(defaultValue = "''") val album: String = "",
    @ColumnInfo(defaultValue = "0") val discNumber: Int = 0,
    @ColumnInfo(defaultValue = "'[]'") val tags: String = "[]",
    @ColumnInfo(defaultValue = "0") val estimatedBytes: Long = 0L,
    @ColumnInfo(defaultValue = "0") val sourceHeight: Int = 0,
    @ColumnInfo(defaultValue = "0") val sourceBitrate: Int = 0,
    @ColumnInfo(defaultValue = "-1") val sourceSound: Int = -1,
    @ColumnInfo(defaultValue = "0") val actualHeight: Int = 0,
    @ColumnInfo(defaultValue = "0") val actualBitrate: Int = 0,
    @ColumnInfo(defaultValue = "-1") val actualSound: Int = -1,
    @ColumnInfo(defaultValue = "0") val queueRank: Long = 0L,
    @ColumnInfo(defaultValue = "0") val scheduled: Boolean = false,
    @ColumnInfo(defaultValue = "''") val customTitle: String = "",
    @ColumnInfo(defaultValue = "''") val customArtist: String = "",
    @ColumnInfo(defaultValue = "''") val customCover: String = "",
    @ColumnInfo(defaultValue = "0") val finished: Boolean = false,
    @ColumnInfo(defaultValue = "0") val resumeHidden: Boolean = false,
    @ColumnInfo(defaultValue = "''") val category: String = "",
) {
    // A seek produces a new row for the current item. Keep the other rows' derived text
    // with their immutable instance. Room ignores these process-local, recomputable fields.
    @Transient @Volatile private var searchable: String? = null
    @Transient @Volatile private var sortable: Pair<String, String>? = null

    internal fun searchableText(): String = searchable ?: run {
        val file = if (fromPc) format else fileName
        "$title $creator $artist $album $file $folder $source $tags".searchKey().also { searchable = it }
    }

    internal fun orderKeys(): Pair<String, String> = sortable ?: run {
        val artistKey = performer.trim().searchKey().takeUnless { it == "inconnu" }.orEmpty()
        (title.trim().searchKey() to artistKey).also { sortable = it }
    }

    fun candidate() =
        Candidate(url, title, creator, thumbnail, seconds, playlistIndex = playlistIndex,
            sourcePart = sourcePart, estimatedBytes = estimatedBytes, sourceHeight = sourceHeight,
            sourceBitrate = sourceBitrate, sourceSound = sourceSound)

    fun choice() = DownloadChoice(kind, quality, audioExt, videoTrack, audioTrack)

    val source: String
        get() = when {
            fromPc -> "PC"
            url.isBlank() -> "Local"
            else -> Links.source(url)
        }

    val format: String
        get() =
            fileName.substringAfterLast('.', "").uppercase().ifBlank {
                if (kind == Kind.AUDIO) audioExt.uppercase() else kind.label
            }

    val active: Boolean
        get() = phase == Phase.RUNNING || phase == Phase.QUEUED

    val ready: Boolean
        get() = phase == Phase.READY

    val inLibrary: Boolean
        get() = ready || savedLink

    val availableLocally: Boolean
        get() = ready && uri != null && !missing && !fromPc

    val onlineOnly: Boolean
        get() = !imported && uri == null && (savedLink || ready) && url.isNotEmpty()

    val playable: Boolean
        get() = (ready && uri != null && !missing) || onlineOnly || savedLink && !missing

    val detail: String
        get() =
            listOfNotNull(
                    performer.ifEmpty { source },
                    if (missing) "À relier" else if (onlineOnly) "En ligne" else format,
                    if (seconds > 0) duration(seconds) else null,
                )
                .joinToString(" · ")

    companion object {
        fun queued(item: Candidate, choice: DownloadChoice, folder: String, whenAdded: Long) =
            Media(
                url = item.url,
                title = item.title,
                creator = item.creator,
                thumbnail = Links.stable(item.thumbnail).orEmpty(),
                sourcePart = item.sourcePart,
                estimatedBytes = item.estimatedBytes,
                sourceHeight = item.sourceHeight,
                sourceBitrate = item.sourceBitrate,
                sourceSound = item.sourceSound,
                seconds = item.seconds,
                playlistIndex = item.playlistIndex,
                kind = choice.kind,
                quality = choice.quality,
                audioExt = choice.audioExt,
                videoTrack = choice.videoTrack,
                audioTrack = choice.audioTrack,
                folder = folder,
                created = whenAdded,
            )
    }
}

@Entity(tableName = "playlists", indices = [Index("name", unique = true)])
data class Playlist(
    @PrimaryKey val id: String = UUID.randomUUID().toString(),
    val name: String,
    @ColumnInfo(defaultValue = "''") val sourceKey: String = "",
    @ColumnInfo(defaultValue = "''") val sourceUrl: String = "",
    @ColumnInfo(defaultValue = "''") val rule: String = "",
    @ColumnInfo(defaultValue = "''") val groupId: String = "",
    @ColumnInfo(defaultValue = "0") val manualOrder: Boolean = false,
    @ColumnInfo(defaultValue = "0") val pinned: Boolean = false,
    @ColumnInfo(defaultValue = "0") val modifiedAt: Long = System.currentTimeMillis(),
)

@Entity(
    tableName = "members",
    primaryKeys = ["playlistId", "mediaId"],
    indices = [Index("mediaId")],
    foreignKeys =
        [
            ForeignKey(
                entity = Playlist::class,
                parentColumns = ["id"],
                childColumns = ["playlistId"],
                onDelete = ForeignKey.CASCADE,
            ),
            ForeignKey(
                entity = Media::class,
                parentColumns = ["id"],
                childColumns = ["mediaId"],
                onDelete = ForeignKey.CASCADE,
            ),
        ],
)
data class Member(
    val playlistId: String,
    val mediaId: String,
    val rank: Long,
    @ColumnInfo(defaultValue = "''") val downloadKey: String = "",
)

// Entries whose original files have not yet been authorised after a reinstall.
@Entity(
    tableName = "waiting_members",
    primaryKeys = ["playlistId", "location"],
    foreignKeys =
        [
            ForeignKey(
                entity = Playlist::class,
                parentColumns = ["id"],
                childColumns = ["playlistId"],
                onDelete = ForeignKey.CASCADE,
            )
        ],
)
data class WaitingMember(
    val playlistId: String,
    val location: String,
    val size: Long,
    val rank: Long,
    val downloadKey: String = "",
)

@Entity(tableName = "waiting_folders")
data class WaitingFolder(@PrimaryKey val uri: String, val name: String)

data class LibraryLocation(
    val id: String,
    val uri: String,
    val kind: Kind,
    val fileName: String,
    val folder: String,
    val size: Long,
    val imported: Boolean,
    val title: String,
    val trackNumber: Int,
)

data class ImportedLocation(val id: String, val uri: String, val size: Long)

data class PublishedLocation(val kind: Kind, val folder: String, val fileName: String, val id: String = "")

@Dao
interface Catalog {
    @Query("SELECT * FROM media ORDER BY created DESC, rowid") fun observeMedia(): Flow<List<Media>>

    @Query("SELECT * FROM media WHERE id = :id") suspend fun get(id: String): Media?

    @Query("SELECT * FROM media WHERE missing=1 AND phase='READY' AND uri IS NOT NULL")
    suspend fun missingFiles(): List<Media>

    @Query("""UPDATE media SET missing=0, uri=:newUri, imported=:imported
        WHERE id=:id AND uri=:oldUri AND phase='READY' AND missing=1""")
    suspend fun recoverAccess(id: String, oldUri: String, newUri: String, imported: Boolean): Int

    @Query("UPDATE media SET missing=:missing WHERE id=:id AND phase='READY' AND uri=:uri AND missing!=:missing")
    suspend fun markMissing(id: String, uri: String, missing: Boolean)

    @Query("UPDATE media SET fileDigest=:digest WHERE id=:id AND phase='READY' AND uri=:uri")
    suspend fun setDigest(id: String, uri: String, digest: String)

    @Query("SELECT * FROM media WHERE phase != 'READY' ORDER BY COALESCE(NULLIF(queueRank,0),created), created, rowid")
    suspend fun pending(): List<Media>

    @Query("SELECT * FROM media WHERE phase = 'QUEUED' ORDER BY COALESCE(NULLIF(queueRank,0),created), created, rowid LIMIT 1")
    suspend fun next(): Media?

    @Query("SELECT COUNT(*) FROM media WHERE phase = 'QUEUED'") suspend fun waiting(): Int

    @Query("SELECT * FROM media WHERE uri = :uri") suspend fun byUri(uri: String): Media?

    @Query("SELECT * FROM media WHERE imported = 1") suspend fun imported(): List<Media>

    @Query("SELECT id, uri, size FROM media WHERE imported = 1 AND uri IS NOT NULL")
    suspend fun importedLocations(): List<ImportedLocation>

    // Repair a placeholder in place. REPLACE would also remove its playlist memberships.
    @Query(
        """UPDATE media SET size=:bytes,
           title=COALESCE(NULLIF(:title, ''), title),
           creator=COALESCE(NULLIF(:artist, ''), creator),
           seconds=MAX(seconds, :seconds), trackNumber=:trackNumber
           WHERE id=:id AND uri=:uri AND imported=1 AND phase='READY' AND size=0"""
    )
    suspend fun repairImport(
        id: String,
        uri: String,
        bytes: Long,
        title: String,
        artist: String,
        seconds: Long,
        trackNumber: Int,
    )

    @Query(
        "SELECT kind, folder, fileName, id FROM media WHERE imported = 0 AND phase IN ('READY', 'SAVING') AND uri IS NOT NULL"
    )
    suspend fun publishedLocations(): List<PublishedLocation>

    @Query(
        "SELECT DISTINCT kind FROM media WHERE imported = 0 AND phase = 'READY' AND uri IS NOT NULL"
    )
    suspend fun publishedKinds(): List<Kind>

    @Insert suspend fun insert(media: List<Media>)

    @androidx.room.Update suspend fun updateNearby(media: Media)

    @androidx.room.Update suspend fun update(media: Media)

    @Query("SELECT * FROM media ORDER BY created DESC, rowid") suspend fun allMedia(): List<Media>

    @Query("SELECT * FROM media WHERE kind='AUDIO' AND phase='READY' AND missing=0 AND uri LIKE 'content://%' ORDER BY completed DESC, rowid")
    suspend fun carAudio(): List<Media>

    @Query("UPDATE media SET phase='RUNNING', error='' WHERE id=:id AND phase='QUEUED'")
    suspend fun claim(id: String): Int

    @Query("UPDATE media SET phase='QUEUED', error='', scheduled=0 WHERE id=:id AND phase IN ('PAUSED','ERROR')")
    suspend fun resume(id: String): Int

    @Query(
        "UPDATE media SET phase='PAUSED', error=:reason,scheduled=0 WHERE id=:id AND phase IN ('QUEUED','RUNNING')"
    )
    suspend fun pause(id: String, reason: String = ""): Int

    @Query("UPDATE media SET phase='PAUSED' WHERE id=:id AND phase='RUNNING'")
    suspend fun interrupted(id: String)

    @Query("""UPDATE media SET phase='PAUSED',error=:reason,
        scheduled=CASE WHEN :reason='' THEN 0 ELSE scheduled END
        WHERE phase IN ('QUEUED','RUNNING') OR (:reason='' AND phase='PAUSED' AND scheduled=1)""")
    suspend fun pauseAll(reason: String = "")

    @Query("UPDATE media SET phase='PAUSED',error=:reason,scheduled=1 WHERE phase IN ('QUEUED','RUNNING') OR (phase='PAUSED' AND scheduled=1)")
    suspend fun defer(reason: String): Int

    @Query("UPDATE media SET phase='QUEUED',error='' WHERE phase='PAUSED' AND scheduled=1")
    suspend fun resumeScheduled(): Int

    @Query("SELECT COUNT(*) FROM media WHERE phase='PAUSED' AND scheduled=1")
    suspend fun deferredCount(): Int

    @Query("UPDATE media SET queueRank=:rank WHERE id=:id AND (phase='QUEUED' OR (phase='PAUSED' AND scheduled=1))")
    suspend fun rankTransfer(id: String, rank: Long)

    @Query("UPDATE media SET phase='PAUSED',error=:reason WHERE scheduled=1 AND phase IN ('QUEUED','RUNNING','PAUSED')")
    suspend fun deferInterruptedJob(reason: String)

    @Query("UPDATE media SET scheduled=0,error='' WHERE id=:id AND scheduled=1")
    suspend fun unschedule(id: String)

    @Query("UPDATE media SET progress=:percent WHERE id=:id AND phase='RUNNING'")
    suspend fun progress(id: String, percent: Int)

    @Query(
        "UPDATE media SET phase='ERROR', error=:reason, uri=NULL, scheduled=0 WHERE id=:id AND phase IN ('RUNNING','SAVING')"
    )
    suspend fun fail(id: String, reason: String)

    @Query(
        "UPDATE media SET phase='SAVING',scheduled=0,title=CASE WHEN savedLink=1 THEN title ELSE :title END,creator=CASE WHEN savedLink=1 AND creator!='' THEN creator ELSE :creator END,thumbnail=CASE WHEN savedLink=1 AND thumbnail!='' THEN thumbnail ELSE :thumb END,seconds=:seconds,fileName=:name,size=:bytes,trackNumber=:trackNumber WHERE id=:id AND phase='RUNNING'"
    )
    suspend fun saving(
        id: String,
        title: String,
        creator: String,
        thumb: String,
        seconds: Long,
        name: String,
        bytes: Long,
        trackNumber: Int,
    ): Int

    @Query("""UPDATE media SET sourceHeight=:height,sourceBitrate=:bitrate,sourceSound=:sound
        WHERE id=:id AND phase='SAVING'""")
    suspend fun resolved(id: String, height: Int, bitrate: Int, sound: Int)

    @Query("""UPDATE media SET actualHeight=:height,actualBitrate=:bitrate,actualSound=:sound,
        album=:album,artist=:artist,discNumber=:disc WHERE id=:id AND phase='SAVING'""")
    suspend fun verified(id: String, height: Int, bitrate: Int, sound: Int,
        album: String, artist: String, disc: Int)

    @Query("UPDATE media SET uri=:uri WHERE id=:id AND phase='SAVING'")
    suspend fun publishing(id: String, uri: String)

    @Query(
        "UPDATE media SET phase='READY', progress=100, completed=:date, fileName=:name, error='' WHERE id=:id AND phase='SAVING' AND uri IS NOT NULL"
    )
    suspend fun markComplete(id: String, name: String, date: Long)

    @Transaction
    suspend fun complete(id: String, name: String, date: Long = System.currentTimeMillis()) {
        val item = get(id) ?: return
        if (item.phase != Phase.SAVING || item.uri == null) return
        val stable = Links.stable(item.url).takeIf { item.identity != null }.orEmpty()
        update(item.copy(url = stable, savedLink = stable.isNotEmpty(), scheduled = false))
        markComplete(id, name, date)
    }

    @Query("UPDATE media SET favorite=NOT favorite WHERE id=:id AND (phase='READY' OR savedLink=1)")
    suspend fun toggleFavorite(id: String)

    @Query(
        "UPDATE media SET position=:position, lastPlayed=:date, finished=CASE WHEN :position>0 THEN 0 ELSE finished END WHERE id=:id AND (phase='READY' OR progressive=1 OR savedLink=1)"
    )
    suspend fun remember(id: String, position: Long, date: Long)

    @Query("UPDATE media SET finished=:finished,position=0,resumeHidden=0 WHERE id=:id")
    suspend fun finished(id: String, finished: Boolean)

    @Query("UPDATE media SET resumeHidden=:hide WHERE id=:id")
    suspend fun hideResume(id: String, hide: Boolean)

    @Query("UPDATE media SET hidden=1 WHERE phase='READY'") suspend fun clearHistory()

    @Query("UPDATE media SET folder=:folder, fileName=:name WHERE id=:id AND phase='READY'")
    suspend fun moved(id: String, folder: String, name: String)

    @Query(
        """UPDATE media SET uri=:destination, folder=:folder WHERE id=:id
        AND uri=:source AND phase='READY' AND imported=1"""
    )
    suspend fun movedDocument(id: String, source: String, destination: String, folder: String): Int

    @Query("DELETE FROM media WHERE id=:id AND phase NOT IN ('SAVING','READY')")
    suspend fun cancelTransfer(id: String): Int

    @Query("DELETE FROM media WHERE id=:id AND phase='READY'")
    suspend fun forgetFile(id: String): Int

    @Query("SELECT playlistId FROM members WHERE mediaId=:media")
    suspend fun playlistsOf(media: String): List<String>

    // Deleting a media row also deletes its memberships through ON DELETE CASCADE.
    @Transaction
    suspend fun forget(id: String) {
        val owners = playlistsOf(id)
        if (forgetFile(id) == 1) owners.forEach { touch(it) }
    }

    @Transaction
    suspend fun cancel(id: String): Int {
        val item = get(id)
        if (item != null && item.savedLink && !item.ready && item.phase != Phase.SAVING) {
            update(item.withoutLocalCopy())
            return 1
        }
        val owners = playlistsOf(id)
        return cancelTransfer(id).also { count -> if (count == 1) owners.forEach { touch(it) } }
    }

    @Query("SELECT * FROM playlists ORDER BY name COLLATE NOCASE")
    fun observePlaylists(): Flow<List<Playlist>>

    @Query("SELECT * FROM members ORDER BY rank, rowid") fun observeMembers(): Flow<List<Member>>

    @Query("SELECT * FROM playlists ORDER BY name COLLATE NOCASE")
    suspend fun allPlaylists(): List<Playlist>

    @Query("SELECT * FROM members ORDER BY rank, rowid") suspend fun allMembers(): List<Member>

    @Query(
        """SELECT id,uri,kind,fileName,folder,size,imported,title,trackNumber FROM media
        WHERE phase='READY' AND uri IS NOT NULL AND
        (:allFiles OR id IN (SELECT mediaId FROM members))"""
    )
    suspend fun locations(allFiles: Boolean): List<LibraryLocation>

    @Query(
        """SELECT id,uri,size FROM media WHERE trackNumber<0 AND kind='AUDIO'
        AND phase='READY' AND uri IS NOT NULL AND id IN (SELECT mediaId FROM members)"""
    )
    suspend fun unprobedTracks(): List<ImportedLocation>

    @Query("UPDATE media SET trackNumber=:number WHERE id=:id AND uri=:uri AND trackNumber<0")
    suspend fun saveTrackNumber(id: String, uri: String, number: Int)

    @Query("SELECT * FROM waiting_members ORDER BY rank")
    suspend fun waitingMembers(): List<WaitingMember>

    @Query("SELECT * FROM waiting_members ORDER BY rank")
    fun observeWaiting(): Flow<List<WaitingMember>>

    @Insert(onConflict = OnConflictStrategy.IGNORE)
    suspend fun putWaiting(rows: List<WaitingMember>)

    @androidx.room.Delete suspend fun clearWaiting(rows: List<WaitingMember>)

    @Query("SELECT * FROM waiting_folders ORDER BY name COLLATE NOCASE")
    suspend fun waitingFolders(): List<WaitingFolder>

    @Query("SELECT * FROM waiting_folders ORDER BY name COLLATE NOCASE")
    fun observeFoldersToLink(): Flow<List<WaitingFolder>>

    @Insert(onConflict = OnConflictStrategy.IGNORE)
    suspend fun putFolders(rows: List<WaitingFolder>)

    @Query("DELETE FROM waiting_folders WHERE uri = :uri") suspend fun forgetFolder(uri: String)

    @Insert suspend fun create(playlist: Playlist)

    @Query("UPDATE playlists SET name=:name, modifiedAt=:now WHERE id=:id AND name!=:name")
    suspend fun rename(id: String, name: String, now: Long = System.currentTimeMillis())

    @androidx.room.Update suspend fun updatePlaylist(playlist: Playlist)

    @Query("UPDATE playlists SET sourceUrl=:url WHERE id=:id")
    suspend fun linkPlaylist(id: String, url: String)

    @Query("UPDATE playlists SET pinned=:pinned WHERE id=:id")
    suspend fun pin(id: String, pinned: Boolean)

    @Query("UPDATE playlists SET modifiedAt=:now WHERE id=:id")
    suspend fun touch(id: String, now: Long = System.currentTimeMillis())

    @Query("DELETE FROM playlists WHERE id=:id") suspend fun removePlaylist(id: String)

    @Insert(onConflict = OnConflictStrategy.IGNORE)
    suspend fun insertMembers(members: List<Member>): List<Long>

    @Transaction
    suspend fun addMembers(members: List<Member>): Int {
        val result = insertMembers(members)
        val added = result.indices.filter { result[it] != -1L }
        added.mapTo(hashSetOf()) { members[it].playlistId }.forEach { touch(it) }
        return added.size
    }

    @Query("DELETE FROM members WHERE playlistId=:playlist AND mediaId=:media")
    suspend fun deleteMember(playlist: String, media: String): Int

    @Transaction
    suspend fun removeMember(playlist: String, media: String) {
        if (deleteMember(playlist, media) == 1) touch(playlist)
    }

    @Query("SELECT * FROM members WHERE playlistId=:playlist ORDER BY rank, rowid")
    suspend fun members(playlist: String): List<Member>

    @Query(
        """SELECT COALESCE(MAX(rank),-1)+1 FROM (
        SELECT rank FROM members WHERE playlistId=:playlist
        UNION ALL SELECT rank FROM waiting_members WHERE playlistId=:playlist)"""
    )
    suspend fun nextRank(playlist: String): Long

    // Repair and forget operations must not reserve a former source in linked playlists.
    @Query("UPDATE members SET downloadKey=:key WHERE mediaId=:id AND downloadKey!=''")
    suspend fun refreshDownloadKey(id: String, key: String)

    @Query("UPDATE members SET rank=:rank WHERE playlistId=:playlist AND mediaId=:media")
    suspend fun setRank(playlist: String, media: String, rank: Long)

    @Query("UPDATE playlists SET manualOrder=:manual, modifiedAt=:now WHERE id=:id")
    suspend fun setManualOrder(id: String, manual: Boolean, now: Long = System.currentTimeMillis())
}

class PreserveManualOrder : androidx.room.migration.AutoMigrationSpec {
    override fun onPostMigrate(db: androidx.sqlite.db.SupportSQLiteDatabase) {
        // v1/v2 additions used epoch milliseconds. Only the reorder action used small ranks.
        db.execSQL(
            "UPDATE playlists SET manualOrder=1 WHERE id IN (SELECT playlistId FROM members WHERE rank<1000000)"
        )
    }
}

@Database(
    entities =
        [Media::class, Playlist::class, Member::class, WaitingMember::class, WaitingFolder::class, Feed::class, Episode::class,
            PlaylistGroup::class, Bookmark::class, WaitingState::class,
            RecordingMetadata::class, PersonalCaptions::class, CaptionLine::class, IndexedWords::class],
    version = 5,
    autoMigrations =
        [
            AutoMigration(from = 1, to = 2),
            AutoMigration(from = 2, to = 3, spec = PreserveManualOrder::class),
            AutoMigration(from = 3, to = 4),
            AutoMigration(from = 4, to = 5),
        ],
    exportSchema = true,
)
abstract class KavaDatabase : RoomDatabase() {
    abstract fun catalog(): Catalog
    abstract fun feeds(): FeedDao
    abstract fun extras(): LibraryExtras
    abstract fun playback(): PlaybackData
}
