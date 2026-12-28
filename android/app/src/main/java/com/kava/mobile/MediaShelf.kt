package com.kava.mobile

/** Build secondary views once per Room emission, never in a screen's recomposition. */
internal class MediaShelf(
    val all: List<Media> = emptyList(),
    val library: List<Media> = emptyList(),
    val byId: Map<String, Media> = emptyMap(),
    val transfers: List<Media> = emptyList(),
    val active: Int = 0,
    val resume: List<Media> = emptyList(),
    val labels: Set<String> = emptySet(),
) {
    companion object {
        fun from(rows: List<Media>, previous: MediaShelf? = null): MediaShelf {
            val all = ArrayList<Media>(rows.size)
            val byId = HashMap<String, Media>(rows.size * 4 / 3 + 1)
            val transfers = ArrayList<Media>()
            val library = ArrayList<Media>()
            val resume = ArrayList<Media>()
            val labels = sortedSetOf<String>()
            var active = 0
            var unchanged = previous != null && previous.all.size == rows.size
            for (row in rows) {
                val readable = row.withReadableTags()
                val item = previous?.byId?.get(readable.id)?.takeIf { it == readable } ?: readable
                if (unchanged && previous?.all?.get(all.size) !== item) unchanged = false
                byId[item.id] = item
                all.add(item)
                if (!item.hidden) transfers.add(item)
                if (item.active || item.phase == Phase.SAVING) active++
                if (!item.inLibrary) continue
                library.add(item)
                if (item.tags != "[]") labels.addAll(item.labels)
                if (item.position > 0 && !item.finished && !item.resumeHidden && item.playable)
                    resume.add(item)
            }
            if (unchanged) return requireNotNull(previous)
            library.sortByDescending { it.completed }
            resume.sortByDescending { it.lastPlayed }
            return MediaShelf(all, library, byId, transfers, active, resume.take(12), labels)
        }
    }
}
