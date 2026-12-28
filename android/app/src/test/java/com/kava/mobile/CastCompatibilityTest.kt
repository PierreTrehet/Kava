package com.kava.mobile

import org.junit.Assert.*
import org.junit.Test

class CastCompatibilityTest {
    private val film =
        Media(
            url = "",
            title = "Film",
            kind = Kind.VIDEO,
            phase = Phase.READY,
            uri = "content://media/video/1",
            fileName = "film.mp4",
        )
    private val online =
        film.copy(savedLink = true, uri = null, url = "https://films.example.org/film.m3u8")

    @Test
    fun refuseUnsupportedItemsBeforeLookingForATv() {
        assertNotNull(castProblem(film.copy(fileName = "movie.mkv")))
        assertNotNull(castProblem(film.copy(fileName = "local.m3u8")))
        assertNotNull(castProblem(film.copy(missing = true)))
        assertNotNull(castProblem(online.copy(url = "https://films.example.org/page")))
        assertNotNull(
            castProblem(online.copy(url = "https://films.example.org/film.mp4?token=private"))
        )
        assertNotNull(castProblem(online.copy(kind = Kind.AUDIO, sourceHeight = 1080)))
    }

    @Test
    fun standaloneMp4HlsAndSharedPcMediaAreCandidates() {
        assertNull(castProblem(film))
        assertNull(castProblem(film.copy(uri = "kava-nearby://media/id/version")))
        assertNull(castProblem(online))
        assertNull(
            castProblem(online.copy(kind = Kind.AUDIO, url = "https://films.example.org/audio.mp3"))
        )
    }
}
