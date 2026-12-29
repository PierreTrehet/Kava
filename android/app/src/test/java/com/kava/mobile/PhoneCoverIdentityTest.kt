package com.kava.mobile

import java.io.File
import org.junit.Assert.*
import org.junit.Test

class PhoneCoverIdentityTest {
    private val media = Media(
        id = "fixture", url = "", title = "Titre privé", phase = Phase.READY,
        uri = "content://test/music", fileName = "fixture.mp3", size = 700,
        kind = Kind.AUDIO, thumbnail = "https://example.org/art.jpg",
    )
    private val stamp = NearbyPhoneStamp(12, 32, 700, 345, 567)

    @Test
    fun reconnectsReuseOnlyTheSamePictureAndPairingWithoutLeakingTheSource() {
        val pc = "a".repeat(32)
        val source = NearbyPhoneFile(media, stamp, "first")
        val next = NearbyPhoneFile(media.copy(position = 200, title = "Correction"), stamp, "next")
        assertNotEquals(source.version, next.version)
        val key = source.coverIdentity(pc, null)
        assertTrue(nearbyDigest.matches(key))
        assertEquals(key, next.coverIdentity(pc, null))
        assertNotEquals(key, source.coverIdentity("b".repeat(32), null))
        val newFile = NearbyPhoneFile(media, stamp.copy(modified = 876), "first")
        assertNotEquals(key, newFile.coverIdentity(pc, null))
        val newImage = NearbyPhoneFile(media.copy(thumbnail = ""), stamp, "first")
        assertNotEquals(key, newImage.coverIdentity(pc, null))
    }

    @Test
    fun aReplacedLocalCoverInvalidatesOnlyItsImage() {
        val local = File.createTempFile("kava-index", ".jpg")
        try {
            val source = NearbyPhoneFile(media, stamp, "first")
            val first = source.coverIdentity("pc", null)
            local.writeBytes(ByteArray(123))
            val second = source.coverIdentity("pc", local)
            assertNotEquals(first, second)
            assertEquals(second, source.coverIdentity("pc", local))
            local.writeBytes(ByteArray(241))
            assertNotEquals(second, source.coverIdentity("pc", local))
        } finally {
            local.delete()
        }
    }
}
