package com.kava.mobile

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class InstagramTest {
    private val story = "https://www.instagram.com/stories/kava_demo/1234567890123456789/"

    @Test
    fun sharedStoryKeepsOnlyTheSelectedItem() {
        assertEquals(listOf(story), Links.shared("Regarde ${story.trimEnd('/')}?utm_source=ig_story_item_share&fqnt=abc"))
        assertTrue(Links.instagramStory(story))
        assertFalse(Links.instagramStory("https://www.instagram.com/stories/highlights/42"))
        assertTrue(Links.instagramMedia("https://instagram.com/reel/A-b_c/?igsh=123"))
        for (url in listOf(
            "http://www.instagram.com/stories/demo/123/",
            "https://instagram.com.evil.example/p/42",
            "https://user@www.instagram.com/p/42",
            "https://www.instagram.com:8443/p/42",
            "https://www.instagram.com/stories/name/123/extra",
            "https://www.instagram.com/accounts/login/",
            "https://example.org/?story=$story",
        )) assertFalse(url, Links.instagramMedia(url))

        val result = parsePreview(story, JSONObject("""{"title":"Test","formats":[{"format_id":"sd","ext":"mp4","vcodec":"avc1"}]}"""))
        assertFalse(result.playlist)
        assertEquals(story, result.items.single().url)
        assertThrows(KavaError::class.java) { parsePreview(story, JSONObject("""{"entries":[{"title":"Wrong story"}]}""")) }
        assertThrows(KavaError::class.java) { parsePreview(story, JSONObject("""{"formats":[{"format_id":"x","ext":"jpg"}]}""")) }
    }

    @Test
    fun noAudioStoriesAreNotSentToTheQueue() {
        val collection = checkNotNull(Links.storyCollection(story))
        val entries = JSONObject("""{"entries":[
            {"id":"A-","title":"A","kava_audio_issue":"missing"},
            {"id":"A_","title":"B"}
        ]}""")
        val preview = parsePreview(collection, entries)
        assertEquals(StoryAudioIssue.MISSING, preview.items.first().audioIssue)
        assertEquals(listOf(2), preview.selectable.map { it.index })
        assertEquals(Kind.VIDEO, preview.defaultKind(collection, Kind.AUDIO))
        val muted = JSONObject("""{"formats":[{"format_id":"video","ext":"mp4","vcodec":"avc1","acodec":"none"}]}""")
        assertThrows(KavaError::class.java) { parsePreview(story, muted) }
        assertFalse(parsePreview("https://example.com/file.mp4", muted).allowsAudio)
        val message = engineError("ERROR: KAVA_AUDIO_UNAVAILABLE", true).message
        assertTrue(message.orEmpty().contains("piste audio"))
        assertEquals(message, engineError("Unable to obtain file audio codec with ffprobe", true).message)
    }

    @Test
    fun soundCheckRejectsEmptyAndSilentTracks() {
        assertTrue(hasStorySound("[Parsed_volumedetect_0 @ 0x01] max_volume: -17.8 dB"))
        assertFalse(hasStorySound("[Parsed_volumedetect_0 @ 0x01] max_volume: -91.0 dB"))
        assertFalse(hasStorySound("title: fake max_volume: -12.0 dB"))
        assertFalse(hasStorySound("max_volume: -inf dB"))
    }

    @Test
    fun aCollectionKeepsTheSelectedStoryEvenIfAnEarlierOneExpires() {
        val collection = checkNotNull(Links.storyCollection(story))
        assertEquals("https://www.instagram.com/stories/kava_demo/", collection)
        assertTrue(Links.instagramMedia(collection))
        assertFalse(Links.instagramStory(collection))
        assertNull(Links.storyLink(collection, "malformed-code-that-is-too-long"))
        val entries = JSONObject("""{"title":"Stories","entries":[
            {"id":"B-","title":"A","url":"https://example.org/temporary"},
            {"id":"B_","title":"B","webpage_url":"$collection"}
        ]}""")
        val result = parsePreview(collection, entries)
        assertTrue(result.playlist)
        assertEquals(listOf("${collection}126/", "${collection}127/"), result.items.map { it.url })
        assertTrue(result.items.all { it.playlistIndex == 0 })
        assertEquals(listOf(1, 2), result.items.map { it.index })
        assertFalse(result.hasMore)
        assertTrue(result.defaultPlaylist(emptyList()) != null)
    }

    @Test
    fun highlightUsesItsOwnTitleAndPinsEachVideoById() {
        val highlight = "https://www.instagram.com/stories/highlights/456/"
        assertEquals(highlight, Links.normalize("https://instagram.com/stories/highlights/456?igsh=xyz"))
        assertTrue(Links.instagramCollection(highlight))
        assertFalse(Links.instagramStory(highlight))
        assertNull(Links.storyCollection(highlight))
        val result = parsePreview(highlight, JSONObject("""{"title":"Été","entries":[
            {"id":"B-x","title":"A"},{"id":"B_y","title":"B"}
        ]}"""))
        assertEquals("Été", result.title)
        val (first, second) = result.items
        assertNotEquals(Links.key(first.url), Links.key(second.url))
        assertEquals(highlight, Links.normalize(second.url))
        assertEquals("B_y", Links.highlightItem(second.url))
        val args = DownloadChoice().arguments(java.io.File("download"), 0, Links.highlightItem(second.url))
        assertTrue("--yes-playlist" in args)
        assertEquals("!is_live & id~=^B_y$", args[args.indexOf("--match-filters") + 1])
        assertNull(Links.highlightItem("${highlight}#kava-story=B.*"))
        assertNull(Links.highlightItem("https://example.org/#kava-story=B_y"))
        assertThrows(IllegalArgumentException::class.java) {
            DownloadChoice().arguments(java.io.File("download"), 0, ".*")
        }
    }

    @Test
    fun onlySecureInstagramCookiesAndNoDiagnosticSecrets() {
        assertNull(instagramJar("foo=123; csrftoken=abc"))
        assertNull(instagramJar("sessionid=first\nsecond"))
        val jar = checkNotNull(instagramJar("sessionid=fake%3D; unrelated=private; csrftoken=test"))
        assertEquals(
            "# Netscape HTTP Cookie File\n.instagram.com\tTRUE\t/\tTRUE\t0\tsessionid\tfake%3D\n.instagram.com\tTRUE\t/\tTRUE\t0\tcsrftoken\ttest\n",
            jar,
        )
        assertFalse(engineError("ERROR: sessionid=fake%3D", true).message.orEmpty().contains("fake"))
        assertTrue(engineError("Please log in", true).message.orEmpty().contains("Instagram"))
    }
}
