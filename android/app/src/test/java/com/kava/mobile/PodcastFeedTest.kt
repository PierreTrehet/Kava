package com.kava.mobile

import org.junit.Assert.*
import org.junit.Test

class PodcastFeedTest {
    private val source = "https://example.org/feed"
    private val xml =
        """
        <rss xmlns:itunes="https://example.org/itunes">
          <channel><title>Itinéraires</title>
            <item><title>Été</title><guid>season-1.1</guid>
              <enclosure url="https://example.org/episode.mp3" type="audio/mpeg" length="1200"/>
              <itunes:duration>1:02:03</itunes:duration></item>
            <item><title>Doublon</title><guid>season-1.1</guid>
              <enclosure url="https://example.org/old.mp3"/></item>
            <item><title>Hiver</title><guid>season-2</guid>
              <enclosure url="https://cdn.test/file?token=private"/>
              <link>https://example.org/episode/2</link></item>
          </channel></rss>
        """
            .trimIndent()

    @Test
    fun repeatedRefreshUsesGuidEvenIfTheEnclosureChangesAndNeverPersistsATicket() {
        val feed = readPodcast(source, xml)
        assertEquals("Itinéraires", feed.title)
        assertEquals(listOf("Été", "Hiver"), feed.entries.map { it.title })
        assertEquals(3723L, feed.entries.first().seconds)
        assertEquals("https://example.org/episode/2", feed.entries.last().url)
        val refreshed = readPodcast(source, xml.replace("episode.mp3", "renamed.mp3"))
        assertEquals(feed.entries.map { it.id }, refreshed.entries.map { it.id })
        assertFalse("private" in feed.toString())
        assertTrue(feed.entries.newFor(feed.entries).isEmpty())
        assertTrue(refreshed.entries.newFor(feed.entries).isEmpty())
    }

    @Test
    fun rejectExternalDeclarationsAndMalformedDocuments() {
        assertThrows(Exception::class.java) {
            readPodcast(source, "<!DOCTYPE rss SYSTEM 'file:///never-read'>$xml")
        }
        assertThrows(Exception::class.java) {
            readPodcast(source, "<html><body>Unavailable</body></html>")
        }
    }
}
