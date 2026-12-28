package com.kava.mobile

// Keep the user's two choices distinct. A downloaded copy requires the
// per-playlist offline grant even when saving public links is enabled.
internal class NearbyFollowPlan(state: NearbyUi) {
    private val prefs = state.local.prefs
    private val linksAllowed = prefs.links && state.catalog.policy.links
    private val lists = state.catalog.lists.filter { it.id in prefs.following }.map { list ->
        // An item retained for a one-off batch is not a continuing grant.
        list.copy(ids = list.ids.filter { state.catalog.items[it]?.shared == true })
    }
    private val offline = lists.filter { it.id in prefs.offline }
    private val requested = offline.flatMap { it.ids }.distinct()
    private val missing = requested.filter {
        state.catalog.items[it]?.file == true && state.matches[it]?.availableLocally != true
    }
    private val fresh = if (linksAllowed)
        lists.flatMap { it.ids }.distinct().filter {
            state.catalog.items[it]?.candidate != null && it !in state.matches
        } else emptyList()

    private val stored = requested.mapNotNull { state.matches[it] }
        .filter { it.availableLocally }.distinctBy { it.id }.sumOf { it.size.coerceAtLeast(0) }

    val copies: NearbySelection? = if (missing.isEmpty()) null else NearbySelection(
        missing, if (linksAllowed) NearbyMode.BOTH else NearbyMode.COPY,
        offline.map { it.id }, automatic = true,
    )

    fun pages(copiesAccepted: Boolean): NearbySelection? {
        val received = if (copiesAccepted) missing.toHashSet() else emptySet()
        val ids = fresh.filterNot { it in received }
        if (ids.isEmpty()) return null
        return NearbySelection(ids, NearbyMode.LINKS, lists.map { it.id }, automatic = true)
    }

    fun canCopy(plan: NearbyReview): Boolean {
        if (!plan.possible) return false
        val additional = plan.selected.filter { it.id in plan.digests }
            .distinctBy { it.kind to plan.digests[it.id] }
            .filterNot { (it.kind to plan.digests[it.id]) in plan.existing }
            .sumOf { it.size }
        return additional == 0L || stored + additional <= prefs.limitMiB * 1024L * 1024L
    }
}
