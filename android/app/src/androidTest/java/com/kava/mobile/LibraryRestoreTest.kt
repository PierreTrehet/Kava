package com.kava.mobile

import android.provider.DocumentsContract
import androidx.room.Room
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test

class LibraryRestoreTest {
    private val origin = "com.android.externalstorage.documents"

    private fun tree(path: String) = DocumentsContract.buildTreeDocumentUri(origin, "primary:$path")

    private fun item(path: String, size: Long, kind: Kind = Kind.AUDIO): Media {
        val doc =
            DocumentsContract.buildDocumentUriUsingTree(
                tree(path.substringBeforeLast('/')),
                "primary:$path",
            )
        return Media(
            url = "",
            title = "Même titre",
            fileName = path.substringAfterLast('/'),
            uri = doc.toString(),
            size = size,
            kind = kind,
            imported = true,
            phase = Phase.READY,
        )
    }

    @Test
    fun restoreBeforeEitherPermissionKeepsOrderEmptyListsAndCustomTrees() = runBlocking {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        suspend fun <T> sample(block: suspend (KavaDatabase) -> T): T {
            val db = Room.inMemoryDatabaseBuilder(context, KavaDatabase::class.java).build()
            return try {
                block(db)
            } finally {
                db.close()
            }
        }
        val archive = sample { db ->
            val cat = db.catalog()
            val audio =
                item("Music/Kava/Album/titre.mp3", 1400)
                    .copy(
                        imported = false,
                        folder = "Album",
                        uri = "content://media/external/audio/media/57",
                    )
            val video = item("Movies/Kava/Clip/titre.mp4", 1600, Kind.VIDEO)
            val other = item("Podcasts/Archives/titre.mp3", 1800)
            cat.insert(listOf(audio, video, other))
            val mix = Playlist(name = "Ordre choisi")
            cat.create(mix)
            cat.create(Playlist(name = "Vide"))
            cat.addMembers(
                listOf(
                    Member(mix.id, audio.id, 123),
                    Member(mix.id, video.id, 34),
                    Member(mix.id, other.id, 70),
                )
            )
            val saved =
                db.captureArchive(
                    "Album",
                    listOf(ArchivedFolder(tree("Podcasts/Archives").toString(), "Archives")),
                )
            readLibraryArchive(saved.encodeArchive())
        }
        sample { db ->
            val cat = db.catalog()
            val video = item("Movies/Kava/Clip/titre.mp4", 1600, Kind.VIDEO)
            val other = item("Podcasts/Archives/titre.mp3", 1800)
            val audio = item("Music/Kava/Album/titre.mp3", 1400)
            val sameName = item("Music/Kava/Autre/titre.mp3", 1400)
            cat.insert(listOf(sameName))
            assertEquals(2, db.restoreArchive(archive, emptySet()))
            assertEquals(0, db.restoreArchive(archive, emptySet()))
            assertEquals(3, cat.waitingMembers().size)
            assertEquals(2, cat.waitingFolders().size)
            assertTrue(archive.folders.contains(kavaArchiveFolder(Kind.AUDIO)))
            val id = cat.allPlaylists().single { it.name == "Ordre choisi" }.id
            cat.insert(listOf(audio))
            db.attachWaiting(emptySet())
            assertEquals(listOf(audio.id), cat.members(id).map { it.mediaId })
            assertEquals(archive, db.captureArchive("Album", emptyList()))
            cat.insert(listOf(other, video))
            val grants = archive.folders.mapTo(hashSetOf()) { it.uri }
            db.attachWaiting(grants)
            assertEquals(listOf(video.id, other.id, audio.id), cat.members(id).map { it.mediaId })
            assertEquals(0, db.restoreArchive(archive, grants))
            assertTrue(cat.waitingFolders().isEmpty())
            assertTrue(cat.waitingMembers().isEmpty())
            val empty = cat.allPlaylists().single { it.name == "Vide" }
            assertTrue(cat.members(empty.id).isEmpty())
            cat.removeMember(id, audio.id)
            db.attachWaiting(emptySet())
            assertEquals(2, cat.members(id).size)
            assertEquals(1, db.restoreArchive(archive, emptySet()))
            assertEquals(2, cat.members(id).size)
            assertTrue(cat.allPlaylists().any { it.name == "Ordre choisi (copie)" })
        }
    }
}
