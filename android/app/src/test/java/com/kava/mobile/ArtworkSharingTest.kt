package com.kava.mobile

import java.io.File
import java.util.Base64
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

// Synthetic 16 x 12 JPEG with no EXIF or embedded URL.
internal fun testCoverBytes(): ByteArray = Base64.getDecoder().decode(
    "/9j/4AAQSkZJRgABAgAAAQABAAD/2wBDAAgEBAQEBAUFBQUFBQYGBgYGBgYGBgYGBgYHBwcICAgHBwcGBgcH" +
        "CAgICAkJCQgICAgJCQoKCgwMCwsODg4RERT/xABLAAEBAAAAAAAAAAAAAAAAAAAABQEBAAAAAAAAAAAAAAAA" +
        "AAAABxABAAAAAAAAAAAAAAAAAAAAABEBAAAAAAAAAAAAAAAAAAAAAP/AABEIAAwAEAMBIgACEQADEQD/2gAM" +
        "AwEAAhEDEQA/AJABUNb/2Q=="
)

class ArtworkSharingTest {
    @get:Rule val cache = TemporaryFolder()
    private val audio = Media(
        id = "song-1", url = "", title = "Audio", kind = Kind.AUDIO,
        uri = "content://media/audio/1", phase = Phase.READY, fileName = "audio.mp3", size = 352,
    )

    private fun jpeg(file: File): File {
        file.parentFile!!.mkdirs()
        file.writeBytes(testCoverBytes())
        return file
    }

    @Test
    fun oldImportedAudioWithNoEmbeddedPictureReusesTheActualDisplayedJpeg() {
        val local = jpeg(File(cache.root, "covers/song-1.jpg"))
        val image = audio.phoneArtworkFile(cache.root)?.readBytes()
        assertNotNull("The displayed cover was missing from phone artwork", image)
        assertArrayEquals(testCoverBytes(), image)
        assertEquals(local, audio.phoneArtworkFile(cache.root))
    }

    @Test
    fun theChosenCoverThenLocalArtThenAnAlreadyShownWebImageTakePrecedence() {
        val linked = audio.copy(thumbnail = "https://example.invalid/cover.jpg")
        val selected = linked.copy(customCover = "content://images/specific/33")
        assertNull(linked.phoneArtworkFile(cache.root))
        val shown = jpeg(linked.shownArtworkFile(cache.root)!!)
        assertEquals(shown, linked.phoneArtworkFile(cache.root))
        assertNull(linked.copy(thumbnail = "https://example.invalid/new.jpg").phoneArtworkFile(cache.root))
        assertNull(linked.copy(uri = "content://other").phoneArtworkFile(cache.root))
        val local = jpeg(File(cache.root, "covers/song-1.jpg"))
        assertEquals(local, linked.phoneArtworkFile(cache.root))
        val custom = jpeg(selected.shownArtworkFile(cache.root)!!)
        assertEquals(custom, selected.phoneArtworkFile(cache.root) { it == selected.customCover })
        assertEquals(local, selected.phoneArtworkFile(cache.root) { false })
        assertEquals(local, selected.copy(customCover = "").phoneArtworkFile(cache.root))
        assertFalse(custom.path.contains("specific"))
        local.delete()
        assertNull(selected.phoneArtworkFile(cache.root) { false })
        assertTrue(custom.exists())
    }

    @Test
    fun onlyAllowedLocalMediaCanUseARegularBoundedCoverFromTheirOwnCache() {
        jpeg(File(cache.root, "secret.jpg"))
        jpeg(File(cache.root, "covers/song-1.jpg"))
        for (row in listOf(audio.copy(id = "../secret"), audio.copy(missing = true),
            audio.copy(uri = "file:///secret"), audio.copy(phase = Phase.QUEUED))) {
            assertNull(row.phoneArtworkFile(cache.root))
        }
        assertNull(audio.copy(thumbnail = "file:///secret.jpg").shownArtworkFile(cache.root))
        assertNull(audio.copy(thumbnail = "content://other/secret.jpg").shownArtworkFile(cache.root))
        val file = File(cache.root, "covers/song-1.jpg")
        file.writeBytes(byteArrayOf())
        assertNull(audio.phoneArtworkFile(cache.root))
        file.writeBytes(ByteArray(2 * 1024 * 1024 + 1))
        assertNull(audio.phoneArtworkFile(cache.root))
    }
}
