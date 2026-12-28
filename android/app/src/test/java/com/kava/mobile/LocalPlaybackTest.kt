package com.kava.mobile

import org.junit.Assert.*
import org.junit.Test

class LocalPlaybackTest {
    @Test
    fun ffprobeChaptersAreOrderedInMillisecondsAndReplayGainIsLimited() {
        val data =
            """{"chapters":[
            {"start_time":"12.750","end_time":"18.900","tags":{"title":"Fin"}},
            {"start_time":"0.000","end_time":"12.750","tags":{"title":"Début"}},
            {"start_time":"-2","end_time":"0"}],
            "format":{"tags":{"REPLAYGAIN_TRACK_GAIN":"+8.00 dB","replaygain_track_peak":"0.5","REPLAYGAIN_ALBUM_GAIN":"-1.50 dB"}}}"""
        val parsed = parsePlaybackMetadata(data)
        assertEquals("Début", parsed.chapters.first().title)
        assertEquals(12750L, parsed.chapters.last().start)
        assertEquals("Fin", parsed.chapters.chapterAt(12750)?.title)
        assertNull(parsed.chapters.chapterAt(18900))
        assertEquals(5.02, parsed.level.gain(false), .01)
        assertEquals(-1.50, parsed.level.gain(true), .01)
    }

    @Test
    fun measuredLevelsSurviveAChapterOnlyRefresh() {
        val measured =
            parseVolume(
                listOf(
                    "[Parsed_volumedetect_0 @ 0] mean_volume: -17.4 dB",
                    "[Parsed_volumedetect_0 @ 0] max_volume: -1.0 dB",
                )
            )
        assertEquals(-17.4, requireNotNull(measured.mean), .01)
        assertEquals(-1.0, requireNotNull(measured.peak), .01)
        assertEquals(-1.6, measured.gain(false), .01)
    }

    @Test
    fun captionsHandleWebvttSrtExactBoundariesAndMalformedFiles() {
        val webvtt =
            "\uFEFFWEBVTT\n\nid\n00:01.500 --> 00:04.000 align:start\nBonjour <i>été</i>\n\n00:04.000 --> 00:06.500\nEncore"
        val words = parseCaptions(webvtt)
        assertEquals("Bonjour été", words.textAt(1500, 0))
        assertEquals("Encore", words.textAt(4000, 0))
        assertEquals("", words.textAt(4000, 3000))
        val srt = "1\r\n00:00:03,000 --> 00:00:06,250\r\nBonjour\r\nmonde\r\n"
        assertEquals("Bonjour\nmonde", parseCaptions(srt).textAt(3500, 500))
        for (value in listOf("bad", "WEBVTT\n", "00:00:04,320 --> 00:00:01,310\nSans fin")) {
            assertTrue(runCatching { parseCaptions(value) }.isFailure)
        }
    }

    @Test
    fun sidecarLanguageUsesTheLastRecognisedSuffixAndUnderstandsAliases() {
        assertEquals("fr", sidecarLanguage("Cours.intro.FRE.sdh.SRT"))
        assertEquals("en-US", sidecarLanguage("Titre.en_US.forced.vtt"))
        assertEquals("", sidecarLanguage("Cours.final.srt"))
        assertTrue(languageMatches("fra", "fr-CA"))
        assertTrue(languageMatches("deu", "ger"))
        assertFalse(languageMatches("fr", null))
        assertFalse(languageMatches("es", "en"))
    }

    @Test
    fun excerptsAndActiveLinesRemainUsefulForImportedTranscripts() {
        val text =
            "Première partie. ".repeat(40) + "Début du tutoriel. " + "Dernière partie. ".repeat(40)
        val excerpt = captionExcerpt(text, "debut tutoriel")
        assertTrue(excerpt.length <= 240)
        assertTrue(excerpt.contains("Début du tutoriel"))
        val entries = listOf(Caption(1000, 3000, "Un"), Caption(3200, 4000, "Deux"))
        assertEquals(1, entries.nearestCaption(4000, 500))
        assertEquals(0, entries.nearestCaption(600, 0))
        assertEquals(1, entries.nearestCaption(3150, -100))
    }

    @Test
    fun credentialsAndSpacedPrivatePathsAreRedactedFromNotesAndBackups() {
        val lines =
            listOf(
                "Cookie: sessionid=HIDDEN; key=MORE",
                "Authorization: Bearer HIDDEN",
                "token = HIDDEN",
                "C:\\Users\\Profil personnel\\HIDDEN",
                "/storage/emulated/0/Librairie privée/HIDDEN",
                "sessionid=HIDDEN; path=/",
                "bearer HIDDEN",
                "token%3DHIDDEN",
                "token%253DHIDDEN",
                "https%3A%2F%2Fprivate.test%2FHIDDEN",
                "Bearer%20HIDDEN",
            )
        for (line in lines) {
            val text = ("Conserver " + line).archiveText(4000)
            assertTrue(text.startsWith("Conserver"))
            assertFalse(text.contains("HIDDEN"))
            assertFalse(text.contains("MORE"))
        }
    }

    @Test
    fun notesExportNeverIncludesPrivateUrlsOrPaths() {
        val media =
            Media(
                id = "a",
                url = "https://example.invalid/private?token=SECRET",
                title = "Méditation",
                creator = "Kava",
                uri = "content://private/sound",
                kind = Kind.AUDIO,
            )
        val marks =
            listOf(
                Bookmark(
                    mediaId = "a",
                    name = "Début",
                    note = "À revoir",
                    start = 90400,
                    end = 122000,
                )
            )
        val markdown = viewingNotes(media, marks, markdown = true, addLink = true)
        assertFalse(markdown.contains("SECRET"))
        assertFalse(markdown.contains("content://"))
        assertTrue(markdown.contains("1:30"))
        assertTrue(markdown.contains("Début"))
        assertTrue(markdown.contains("À revoir"))
    }
}
