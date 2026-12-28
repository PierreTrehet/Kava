package com.kava.mobile

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class NearbyFollowPlanTest {
    private fun card(key: String) = NearbyItem.parse(JSONObject()
        .put("id", key.repeat(32)).put("version", "f".repeat(64)).put("title", "Émission $key")
        .put("kind", "video").put("size", 32000000L).put("format", "mp4").put("seconds", 600)
        .put("link", "https://example.org/episode/$key").put("shared", true))

    private val video = card("a")
    private val page = card("b")
    private val notFollowed = card("c")
    private val rss = card("d").copy(size = 0, format = "")
    private val catalog = NearbyCatalog(
        items = listOf(video, page, notFollowed, rss).associateBy { it.id },
        policy = NearbyPolicy(links = true),
        lists = listOf(
            NearbyList("trip", "En voyage", listOf(video.id, rss.id)),
            NearbyList("desk", "À voir", listOf(page.id, video.id)),
            NearbyList("unused", "Autre", listOf(notFollowed.id)),
        ),
    )
    private val prefs = NearbyPrefs(
        following = setOf("trip", "desk"), offline = setOf("trip", "unused"), links = true,
    )
    private val state = NearbyUi(catalog = catalog, local = NearbyLocal(prefs = prefs))

    @Test
    fun copiesAndLinksCanAdvanceTogetherWithoutCopyingAnyUnrequestedFile() {
        val plan = NearbyFollowPlan(state)
        assertEquals(listOf(video.id), plan.copies?.ids)
        assertEquals(listOf("trip"), plan.copies?.lists)
        assertEquals(NearbyMode.BOTH, plan.copies?.mode)
        val pages = plan.pages(copiesAccepted = true)
        assertEquals(listOf(rss.id, page.id), pages?.ids)
        assertEquals(NearbyMode.LINKS, pages?.mode)
        assertTrue(pages?.automatic == true)
    }

    @Test
    fun expiredSharesDoNotGetSavedAutomaticallyFromAnOutstandingOffer() {
        val offered = catalog.copy(items = catalog.items + (video.id to video.copy(shared = false)))
        val plan = NearbyFollowPlan(state.copy(catalog = offered))
        assertNull(plan.copies)
        assertEquals(listOf(rss.id, page.id), plan.pages(false)?.ids)
    }

    @Test
    fun resumedSelectionsRespectCurrentListsAndNeverBorrowABatchOnlyGrant() {
        val offered = catalog.copy(items = catalog.items + (video.id to video.copy(shared = false)))
        val paused = NearbySelection(listOf(video.id, page.id, rss.id), NearbyMode.BOTH)
        assertEquals(listOf(page, rss), paused.cardsIn(offered, emptyList()))
        val automatic = paused.copy(automatic = true, lists = listOf("trip"))
        assertEquals(listOf(rss), automatic.cardsIn(offered, listOf(catalog.lists.first())))
        assertTrue(automatic.cardsIn(offered, emptyList()).isEmpty())
        assertEquals(listOf(video, rss), automatic.cardsIn(catalog, listOf(catalog.lists.first())))
    }

    @Test
    fun duplicateFilesCountOnceAndBothStorageLimitsStillApply() {
        val same = video.copy(id = "7".repeat(32))
        val checksum = "9".repeat(64)
        val selected = listOf(video, same)
        val proposed = NearbyReview(
            selection = NearbySelection(selected.map { it.id }, NearbyMode.BOTH, automatic = true),
            selected = selected, lists = emptyList(), digests = selected.associate { it.id to checksum },
            existing = emptyMap(), budget = NearbyBudget(video.size, 2 * video.size, 1),
            available = 128L * 1024 * 1024, missing = 0, unsupported = 0, links = 0, duplicates = 1,
            batch = null, singleTitle = null,
        )
        fun limit(mib: Int) = NearbyFollowPlan(state.copy(local = NearbyLocal(prefs = prefs.copy(limitMiB = mib))))
        assertTrue(limit(31).canCopy(proposed))
        assertFalse(limit(30).canCopy(proposed))
        assertFalse(limit(31).canCopy(proposed.copy(available = 2 * video.size)))
    }

    @Test
    fun noSpaceForVideoDoesNotBlockPermittedPagesOrDowngradeOtherPreferences() {
        val plan = NearbyFollowPlan(state)
        val pages = plan.pages(copiesAccepted = false)
        assertEquals(listOf(video.id, rss.id, page.id), pages?.ids)
        assertEquals(NearbyMode.LINKS, pages?.mode)
        for (blocked in listOf(
            state.copy(catalog = catalog.copy(policy = NearbyPolicy(links = false))),
            state.copy(local = NearbyLocal(prefs = prefs.copy(links = false))),
        )) {
            val restricted = NearbyFollowPlan(blocked)
            assertEquals(NearbyMode.COPY, restricted.copies?.mode)
            assertNull(restricted.pages(copiesAccepted = false))
        }
    }
}
