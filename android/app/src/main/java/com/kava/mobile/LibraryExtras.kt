package com.kava.mobile

import androidx.room.*
import java.util.UUID
import kotlinx.coroutines.flow.Flow

@Entity(tableName = "playlist_groups", indices = [Index("name", unique = true)])
data class PlaylistGroup(
    @PrimaryKey val id: String = UUID.randomUUID().toString(),
    val name: String,
    val description: String = "",
    val color: Int = 0,
    val cover: String = "",
)

/** A point has end zero. The same instant can also be part of different saved passages. */
@Entity(
    tableName = "bookmarks",
    indices = [Index(value = ["mediaId", "start", "end", "name"], unique = true)],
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
data class Bookmark(
    @PrimaryKey val id: String = UUID.randomUUID().toString(),
    val mediaId: String,
    val start: Long,
    val end: Long = 0,
    val name: String,
    val note: String = "",
)

@Entity(tableName = "waiting_states")
data class WaitingState(@PrimaryKey val location: String, val json: String)

@Dao
interface LibraryExtras {
    @Query("SELECT * FROM playlist_groups ORDER BY name COLLATE NOCASE")
    fun observeGroups(): Flow<List<PlaylistGroup>>

    @Query("SELECT * FROM playlist_groups ORDER BY name COLLATE NOCASE")
    suspend fun groups(): List<PlaylistGroup>

    @Insert suspend fun createGroup(group: PlaylistGroup)

    @Update suspend fun editGroup(group: PlaylistGroup)

    @Query("UPDATE playlists SET groupId=:groupId WHERE id=:listId")
    suspend fun movePlaylist(listId: String, groupId: String)

    @Query("UPDATE playlists SET groupId='' WHERE groupId=:groupId")
    suspend fun clearGroup(groupId: String)

    @Query("DELETE FROM playlist_groups WHERE id=:id") suspend fun removeGroup(id: String)

    @Transaction
    suspend fun dissolveGroup(id: String) {
        clearGroup(id)
        removeGroup(id)
    }

    @Query("SELECT * FROM bookmarks ORDER BY start, name") fun observeMarks(): Flow<List<Bookmark>>

    @Query("SELECT * FROM bookmarks WHERE mediaId=:mediaId ORDER BY start, name")
    fun marks(mediaId: String): Flow<List<Bookmark>>

    @Query("SELECT * FROM bookmarks ORDER BY start, name") suspend fun allMarks(): List<Bookmark>

    @Insert(onConflict = OnConflictStrategy.IGNORE) suspend fun putMarks(rows: List<Bookmark>)

    @Insert suspend fun addMark(row: Bookmark)

    @Update suspend fun editMark(row: Bookmark)

    @Query("DELETE FROM bookmarks WHERE id=:id") suspend fun forgetMark(id: String)

    @Query("SELECT * FROM waiting_states ORDER BY location")
    suspend fun waitingStates(): List<WaitingState>

    @Insert(onConflict = OnConflictStrategy.IGNORE) suspend fun waitFor(rows: List<WaitingState>)

    @Delete suspend fun clearStates(rows: List<WaitingState>)
}
