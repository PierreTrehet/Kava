package com.kava.mobile

import java.io.File
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test

class SharedLabelTest {
    private val labels = JSONObject(File("../../shared/kava-labels.fixture.json").readText())

    @Test
    fun nearbyDoesNotSendEncodedAddressesOrSecrets() {
        for (text in labels.getJSONArray("private").nearbyStrings()) {
            assertEquals(text, "", text.nearbyPublicText(240))
            assertFalse(
                NearbyDifference("x", "title", "v", "Test", "", "", text, true).canSend(text)
            )
        }
    }

    @Test
    fun portableLabelsAndArchiveNamesHideTheSamePrivateInformation() {
        val texts = labels.getJSONArray("private").nearbyStrings()
        val names = archiveNames(texts.mapIndexed { index, text -> index.toString() to text })
        assertEquals(texts.size, names.values.distinct().size)
        for ((index, text) in texts.withIndex()) {
            assertFalse(text, "DEMO" in text.archiveText(240))
            assertFalse(text, "DEMO" in names.getValue(index.toString()))
        }
    }

    @Test
    fun safeLabelsRemainUnchanged() {
        for (text in labels.getJSONArray("public").nearbyStrings()) {
            assertEquals(text, text.nearbyPublicText(240))
            assertEquals(text, text.archiveText(240))
        }
    }
}
