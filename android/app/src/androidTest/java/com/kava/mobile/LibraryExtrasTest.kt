package com.kava.mobile

import androidx.room.Room
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test

class LibraryExtrasTest {
    private suspend fun <T> sample(block: suspend (KavaDatabase) -> T): T {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val db = Room.inMemoryDatabaseBuilder(context, KavaDatabase::class.java).build()
        return try {
            block(db)
        } finally {
            db.close()
        }
    }

    private val local =
        Media(
            url = "",
            title = "A",
            fileName = "Été.mp3",
            uri = "content://media/external/audio/media/7",
            folder = "Cours",
            kind = Kind.AUDIO,
            phase = Phase.READY,
            size = 2345,
        )

    @Test
    fun favoritesPositionsMarkersRulesAndGroupsReattachOnceEvenAfterDelayedImport() = runBlocking {
        val archive = sample { db ->
            val cat = db.catalog()
            val extras = db.extras()
            val a = PlaylistGroup(name = "Sport", description = "Archives", color = 3)
            val b = PlaylistGroup(name = "Cours")
            extras.createGroup(a)
            extras.createGroup(b)
            val media =
                local.copy(
                    favorite = true,
                    position = 2040,
                    lastPlayed = 64,
                    customTitle = "Leçon 1",
                )
            cat.insert(listOf(media))
            extras.putMarks(
                listOf(
                    Bookmark(mediaId = media.id, start = 2000, name = "Départ"),
                    Bookmark(mediaId = media.id, start = 5000, end = 6500, name = "Passage"),
                )
            )
            val list = Playlist(name = "Été", sourceKey = "a".repeat(64), groupId = a.id)
            cat.create(list)
            cat.addMembers(listOf(Member(list.id, media.id, 0L)))
            extras.movePlaylist(list.id, b.id)
            extras.dissolveGroup(a.id)
            assertEquals(1, cat.members(list.id).size)
            assertEquals(list.sourceKey, cat.allPlaylists().single().sourceKey)
            val rule = LibraryFilter(Order.entries.first(), favorites = true).encodeRule(list.id)
            cat.create(Playlist(name = "Cours favoris", rule = rule))
            val saved = db.captureArchive("", emptyList())
            assertEquals(saved, readLibraryArchive(saved.encodeArchive()))
            saved
        }
        sample { db ->
            val cat = db.catalog()
            val extras = db.extras()
            assertEquals(2, db.restoreArchive(archive, emptySet()))
            assertEquals(0, db.restoreArchive(archive, emptySet()))
            assertEquals(1, extras.waitingStates().size)
            cat.insert(listOf(local.copy(id = "new")))
            db.attachWaiting(emptySet())
            assertTrue(extras.waitingStates().isEmpty())
            val found = requireNotNull(cat.get("new"))
            assertEquals("Leçon 1", found.customTitle)
            assertTrue(found.favorite)
            assertEquals(2040L, found.position)
            val lists = cat.allPlaylists()
            val plain = lists.single { it.name == "Été" }
            val rule = lists.single { it.rule.isNotBlank() }
            assertEquals(plain.id, decodeRule(rule.rule).second)
            assertEquals(
                listOf("new"),
                viewTracks(rule.rule, cat.allMedia(), cat.allMembers()).map { it.id },
            )
            assertEquals(0, db.restoreArchive(archive, emptySet()))
            assertEquals(2, extras.allMarks().size)
            extras.dissolveGroup(plain.groupId)
            assertEquals(2, cat.allPlaylists().size)
            assertTrue(cat.allPlaylists().all { it.groupId.isBlank() })
        }
    }

    @Test
    fun editingAndRenamingLabelsPreserveOriginalsAndFollowRuleReferences() = runBlocking {
        sample { db ->
            val dao = db.catalog()
            val a = local.copy(imported = true, creator = "Créateur", title = "Premier")
            val b =
                a.copy(id = "b", title = "Deuxième", uri = "content://media/external/audio/media/8")
            dao.insert(listOf(a, b))
            val edits =
                listOf(a, b).associate {
                    it.id to
                        Overrides(it)
                            .copy(
                                title = "Cours",
                                labels = setOf("Cours", "Été"),
                                category = "Parole",
                            )
                }
            val undo = db.applyOverrides(edits)
            assertEquals("Premier", dao.get(a.id)?.title)
            assertEquals("Cours", dao.get(a.id)?.withReadableTags()?.title)
            assertEquals("Créateur", dao.get(a.id)?.creator)
            db.applyOverrides(undo)
            assertEquals(listOf(a, b).toSet(), dao.allMedia().toSet())
            db.applyOverrides(edits)
            val view =
                Playlist(
                    name = "Filtre",
                    rule = LibraryFilter(Order.TITLE, labels = setOf("Été")).encodeRule(null),
                )
            dao.create(view)
            db.renameLabel("Été", "Vacances")
            assertTrue(
                dao.allMedia().all {
                    it.labels == setOf("Cours", "Vacances") && it.folder == "Cours"
                }
            )
            assertEquals(
                setOf("Vacances"),
                decodeRule(dao.allPlaylists().single().rule).first.labels,
            )
            db.renameLabel("Vacances", null)
            assertTrue(dao.allMedia().all { it.labels == setOf("Cours") && it.size == local.size })
            assertTrue(decodeRule(dao.allPlaylists().single().rule).first.labels.isEmpty())
        }
    }

    @Test
    fun explicitReassignmentKeepsBothFilesAndOneOccurrenceInEachPlaylist() = runBlocking {
        sample { db ->
            val dao = db.catalog()
            val a = local.copy(imported = true, url = "https://example.org/page", savedLink = true)
            val b =
                a.copy(id = "b", uri = "content://media/external/audio/media/8", favorite = true)
            dao.insert(listOf(a, b))
            val shared = db.staticPlaylist("Commun", listOf(a, b))
            val second = db.staticPlaylist("Autre", listOf(b))
            db.reassign(a.id, b.id)
            assertEquals(setOf(shared.id, second.id), dao.playlistsOf(a.id).toSet())
            assertEquals(2, dao.allMembers().size)
            assertEquals(2, dao.allMedia().size)
            assertTrue(requireNotNull(dao.get(a.id)).favorite)
            db.updateLink(a.id, null)
            assertEquals(a.copy(favorite = true, url = "", savedLink = false), dao.get(a.id))
            assertEquals(b, dao.get(b.id))
        }
    }

    @Test
    fun waitingM3uKeepsNamesakesSeparateBeforeAndAfterReauthorization() = runBlocking {
        sample { db ->
            val cat = db.catalog()
            val absent = local.copy(id = "A", folder = "A", missing = true)
            val present = local.copy(id = "B", folder = "B", uri = "content://media/external/audio/media/8")
            cat.insert(listOf(absent, present))
            val list = inspectM3u("Été.mp3\nA/Été.mp3\nB/Été.mp3", emptyList()).list("Essai")
            db.restoreArchive(LibraryArchive("", emptyList(), listOf(list)), emptySet())
            assertEquals(listOf("B"), cat.allMembers().map { it.mediaId })
            assertEquals(2, cat.waitingMembers().size)
            cat.markMissing("A", requireNotNull(absent.uri), false)
            db.attachWaiting(emptySet())
            assertEquals(listOf("A", "B"), cat.allMembers().sortedBy { it.rank }.map { it.mediaId })
            assertEquals("m3u|Été.mp3", cat.waitingMembers().single().location)
        }
    }

    @Test
    fun privateFileKeysRestoreOnlyTheirOwnLibraryEntryAndNeverTheMaskedName() = runBlocking {
        val first = local.copy(id = "A", folder = "token=DEMO", favorite = true, position = 2700)
        val second = local.copy(id = "B", folder = "token=DEMO2", uri = "content://media/external/audio/media/8")
        val saved = sample { db ->
            db.catalog().insert(listOf(first, second))
            db.staticPlaylist("Sélection", listOf(first, second))
            val captured = db.captureArchive(first.folder, emptyList())
            val bytes = captured.encodeArchive()
            assertFalse(bytes.decodeToString().contains("DEMO"))
            assertEquals(captured, readLibraryArchive(bytes))
            captured
        }
        sample { db ->
            val cat = db.catalog()
            val alias = first.copy(id = "wrong", folder = "[identifiant masqué]", favorite = false, position = 0)
            cat.insert(listOf(alias, second))
            assertEquals(1, db.restoreArchive(saved, emptySet()))
            assertEquals("B", cat.allMembers().single().mediaId)
            assertFalse(requireNotNull(cat.get("wrong")).favorite)
            cat.insert(listOf(first.copy(id = "new", favorite = false, position = 0, uri = "content://media/external/audio/media/9")))
            db.attachWaiting(emptySet())
            assertEquals(listOf("new", "B"), cat.allMembers().sortedBy { it.rank }.map { it.mediaId })
            assertTrue(requireNotNull(cat.get("new")).favorite)
            assertEquals(2700L, cat.get("new")?.position)
            assertEquals(0, db.restoreArchive(saved, emptySet()))
        }
    }

    @Test
    fun relativeM3uCanBeImportedBeforeFilesAreFound() = runBlocking {
        sample { db ->
            val mix = inspectM3u("#EXTM3U\nCours/Été.mp3\nCours/Été.mp3", emptyList())
            val saved = LibraryArchive("", emptyList(), listOf(mix.list("Sélection")))
            assertEquals(1, db.restoreArchive(saved, emptySet()))
            assertEquals(1, db.catalog().waitingMembers().size)
            db.catalog().insert(listOf(local))
            db.attachWaiting(emptySet())
            assertEquals(local.id, db.catalog().allMembers().single().mediaId)
        }
    }
}
