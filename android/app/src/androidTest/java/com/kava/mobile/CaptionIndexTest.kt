package com.kava.mobile

import androidx.room.Room
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test

class CaptionIndexTest {
    @Test
    fun namedChaptersAndPersonalBookmarksRemainSearchableAfterDatabaseReopen() = runBlocking {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val name = "kava-chapters-" + java.util.UUID.randomUUID() + ".db"
        val row =
            Media(
                url = "",
                title = "Tutoriel",
                uri = "content://local/demo",
                kind = Kind.VIDEO,
                phase = Phase.READY,
                size = 44000,
                position = 35000,
            )
        fun open() = Room.databaseBuilder(context, KavaDatabase::class.java, name).build()
        try {
            val first = open()
            try {
                first.catalog().insert(listOf(row))
                first
                    .extras()
                    .addMark(Bookmark(mediaId = row.id, name = "Début du tutoriel", start = 3250))
                first
                    .extras()
                    .addMark(
                        Bookmark(mediaId = row.id, name = "Fin", note = "Rappel", start = 75000)
                    )
                first
                    .playback()
                    .store(
                        RecordingMetadata(row.id, row.size)
                            .enrich(
                                listOf(Chapter("Les étapes clés", 12000, 24000)),
                                PlaybackLevel(),
                            )
                    )
            } finally {
                first.close()
            }
            val second = open()
            try {
                val rows = second.catalog().allMedia().associateBy { it.id }
                val chapters = second.playback().observeChapters().first()
                val marks = second.extras().allMarks()
                fun find(text: String) = matchingMoments(rows, marks, chapters, text)
                assertEquals(12000, find("etap cles").single().time)
                assertEquals(3250, find("debut tutoriel").single().time)
                assertEquals(75000, find("rappel").single().time)
                assertEquals(row.position, find("etap cles").single().item.position)
                assertTrue(
                    matchingMoments(
                            mapOf(row.id to row.copy(size = 8989)),
                            marks,
                            chapters,
                            "etapes",
                        )
                        .isEmpty()
                )
            } finally {
                second.close()
            }
        } finally {
            context.deleteDatabase(name)
        }
    }

    @Test
    fun offsetsRemainLiveAndOneLongTranscriptDoesNotCrowdOutAnotherEpisode() = runBlocking {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val db = Room.inMemoryDatabaseBuilder(context, KavaDatabase::class.java).build()
        try {
            val one =
                Media(
                    id = "a",
                    url = "",
                    title = "Épisode",
                    uri = "content://local/1",
                    kind = Kind.AUDIO,
                    phase = Phase.READY,
                )
            val two = one.copy(id = "b", uri = "content://local/2")
            db.catalog().insert(listOf(one, two))
            val data = db.playback()
            val transcript =
                PersonalCaptions(
                    one.id,
                    "content://local/subs",
                    "cours.fr.vtt",
                    "fr",
                    active = true,
                )
            data.bind(transcript)
            val first = (1L..250L).map { Caption(it * 1000, it * 1000 + 750, "École") }
            data.replaceLines(one.id, first.indexed(one.id, transcript.name, transcript.language))
            data.replaceLines(
                two.id,
                listOf(Caption(500, 1100, "École")).indexed(two.id, "Piste intégrée 1", "fr"),
            )
            val query = captionsQuery("École")
            assertEquals(setOf("a", "b"), data.search(query).map { it.mediaId }.toSet())
            assertEquals(200, data.search(query).size)
            data.bind(transcript.copy(offset = -2000))
            assertEquals(0, data.search(query).first { it.mediaId == one.id }.start)
            data.bind(transcript.copy(offset = 400))
            assertEquals(1400, data.search(query).first { it.mediaId == one.id }.start)
            data.bind(transcript.copy(uri = "content://local/other"))
            assertEquals(0, data.lineCount(one.id).first())
            data.bind(transcript.copy(mediaId = two.id))
            data.unbind(two.id)
            assertEquals(1, data.lineCount(two.id).first())
            db.catalog().forget(two.id)
            assertTrue(data.search(query).isEmpty())
        } finally {
            db.close()
        }
    }

    @Test
    fun twoMediaKeepTheirOwnTimeLinksAndDeletingTheIndexPreservesTheFiles() = runBlocking {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val db = Room.inMemoryDatabaseBuilder(context, KavaDatabase::class.java).build()
        try {
            val one =
                Media(
                    url = "",
                    title = "Cours",
                    uri = "content://local/1",
                    kind = Kind.VIDEO,
                    phase = Phase.READY,
                )
            val two = one.copy(id = "other", uri = "content://local/2")
            db.catalog().insert(listOf(one, two))
            val data = db.playback()
            val first =
                listOf(
                    Caption(1210L, 1510L, "J’ai visité l’école"),
                    Caption(4410, 4450, "Ailleurs"),
                )
            val second = listOf(Caption(7230L, 8530L, "À l’école également"))
            data.replaceLines(one.id, first.indexed(one.id, "cours.fr.srt", "fr", 30))
            data.replaceLines(two.id, second.indexed(two.id, "suite.fr.srt", "fr"))
            val hits = data.search(captionsQuery("école"))
            assertEquals(2, hits.size)
            assertEquals(1240, hits.single { it.mediaId == one.id }.start)
            assertEquals(7230, hits.single { it.mediaId == two.id }.start)
            assertEquals(1, data.search(captionsQuery("ecol egal")).size)
            data.clearAllLines()
            assertEquals(0, data.totalLines().first())
            assertTrue(data.search(captionsQuery("ecole")).isEmpty())
            assertEquals(2, db.catalog().allMedia().size)
        } finally {
            db.close()
        }
    }
}
