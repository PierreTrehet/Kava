package com.kava.mobile

internal data class HomeLabels(val title: String, val playlist: String, val selected: String?)

internal fun homeLabels(
    row: Media?,
    lists: List<Playlist>,
    selected: String,
    discreet: Boolean,
): HomeLabels {
    val pinned = lists.filter { it.pinned }
    val chosen = if (selected.isBlank()) pinned.firstOrNull() else pinned.find { it.id == selected }
    val title =
        if (discreet) "Kava" else row?.title?.takeIf { row.playable } ?: "Reprendre dans Kava"
    val list =
        when {
            chosen == null -> "Choisir une playlist"
            discreet -> "Playlist épinglée"
            else -> chosen.name
        }
    return HomeLabels(title, list, chosen?.id)
}

internal fun canAutoPicture(
    kind: Kind?,
    playing: Boolean,
    full: Boolean,
    enabled: Boolean,
    casting: Boolean,
) = kind == Kind.VIDEO && playing && full && enabled && !casting
