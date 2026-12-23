package com.kava.mobile

import org.junit.Assert.*
import org.junit.Test

class PlaylistIndexTest {
    private fun song(name: String, kind: Kind, seconds: Long, creator: String = "") =
        Media(
            id = name,
            title = name,
            creator = creator,
            kind = kind,
            url = "",
            seconds = seconds,
            phase = Phase.READY,
            uri = "content://test/$name",
        )

    private val a = song("02 Cœurs", Kind.AUDIO, 180, "Émilie Joli")
    private val b = song("01 Été", Kind.AUDIO, 40)
    private val v = song("Le départ", Kind.VIDEO, 62)
    private val v2 = song("Au retour", Kind.VIDEO, 80)

    private fun mix(
        name: String,
        date: Long,
        vararg tracks: Media,
        missing: Int = 0,
        pin: Boolean = false,
    ) =
        PlaylistSummary(
            Playlist(id = name, name = name, pinned = pin, modifiedAt = date),
            tracks.toList(),
            missing,
        )

    private val audio = mix("Été", 14, a, b)
    private val video = mix("Films", 11, v2)
    private val both = mix("À écouter", 12, v, a, v2, b)
    private val empty = mix("123", 10)
    private val waiting = mix("À relier", 13, v, missing = 1)
    private val catalog = listOf(audio, video, both, waiting, empty)

    @Test
    fun filtersAreExclusiveAndUnknownContentRemainsReachable() {
        fun listed(scope: PlaylistScope) =
            PlaylistBrowse(scope = scope).applyTo(catalog).map { it.summary }
        assertEquals(listOf(audio), listed(PlaylistScope.AUDIO))
        assertEquals(listOf(video), listed(PlaylistScope.VIDEO))
        assertEquals(listOf(both), listed(PlaylistScope.MIXED))
        assertEquals(listOf(audio, waiting, both, video, empty), listed(PlaylistScope.ALL))
        assertEquals(2, waiting.size)
        assertTrue(waiting.detail.contains("à retrouver"))
        assertTrue(both.detail.contains("2 vidéos"))
        assertTrue(both.detail.contains("2 audio"))
    }

    @Test
    fun matchingAnArtistOpensTheFirstMatchingTrackNotTheFirstRow() {
        val hit =
            PlaylistBrowse(query = "  EMILIE    coeuRS ", scope = PlaylistScope.MIXED)
                .applyTo(catalog)
                .single()
        assertEquals(both, hit.summary)
        assertEquals(a, hit.match)
        assertNull(PlaylistBrowse(query = "a ecouter").applyTo(catalog).single().match)
        assertTrue(PlaylistBrowse(query = "Cœurs départ").applyTo(catalog).isEmpty())
    }

    @Test
    fun everySortKeepsPinnedFirstAndNeverChangesTrackOrder() {
        val pin = mix("Za", 1, pin = true)
        fun listed(by: PlaylistSort) =
            PlaylistBrowse(sort = by).applyTo(catalog + pin).map { it.summary }
        assertEquals(listOf(pin, both, waiting, audio, video, empty), listed(PlaylistSort.NAME))
        assertEquals(listOf(pin, both, audio, video, waiting, empty), listed(PlaylistSort.DURATION))
        assertEquals(listOf(pin, both, waiting, audio, video, empty), listed(PlaylistSort.SIZE))
        assertEquals(listOf(pin, audio, waiting, both, video, empty), listed(PlaylistSort.RECENT))
        assertEquals(listOf(v, a, v2, b), both.entries)
    }

    @Test
    fun letterPositionsCountPinnedRowsAndSkipPinnedDuplicates() {
        val pinned = mix("Zoo", 2, pin = true)
        val lists = PlaylistBrowse(sort = PlaylistSort.NAME).applyTo(catalog + pinned)
        val sections = playlistLetters(lists)
        assertEquals(listOf('A', 'E', 'F', '#'), sections.map { it.letter })
        assertEquals(listOf(1, 3, 4, 5), sections.map { it.first })
        assertEquals(listOf(2, 1, 1, 1), sections.map { it.count })
    }

    @Test
    fun filteredQueuePreservesOrderSkipsUnavailableAndRestrictsEditing() {
        val downloading = v2.copy(phase = Phase.RUNNING, uri = null)
        val songs = listOf(v, a, downloading, b)
        val filtered = TrackFilter(kind = Kind.VIDEO).applyTo(songs)
        assertEquals(listOf(v, downloading), filtered.visible)
        assertEquals(listOf(v), filtered.playable)
        assertFalse(filtered.canReorder)
        assertFalse(TrackFilter(query = "Été").applyTo(songs).canReorder)
        assertTrue(TrackFilter(query = " ").applyTo(songs).canReorder)
        assertEquals(listOf(a, b), TrackFilter(kind = Kind.AUDIO).applyTo(songs).playable)
        assertEquals(listOf(a), TrackFilter(query = "emilie coeurs").applyTo(songs).visible)
        assertEquals(listOf(v, a, b), TrackFilter().applyTo(songs).playable)
    }

    @Test
    fun oldAndNewArchivesRoundTripPinnedAndModificationTime() {
        val old = LibraryArchive("", emptyList(), listOf(ArchivedList("Ancienne", emptyList())))
        val new =
            old.copy(playlists = listOf(old.playlists.first().copy(pinned = true, modifiedAt = 42)))
        assertEquals(new, readLibraryArchive(new.encodeArchive()))
        assertEquals(
            old,
            readLibraryArchive(
                """{"format":"Kava.Library","version":1,"folder":"","folders":[],"playlists":[{"name":"Ancienne","files":[],"manualOrder":false}]}"""
                    .encodeToByteArray()
            ),
        )
    }
}
