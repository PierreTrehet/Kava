package com.kava.mobile

internal data class OfflineReview(
    val selection: List<Media>,
    val ready: List<Media>,
    val downloads: List<Media>,
    val access: List<Media>,
    val excluded: List<Media>,
) {
    val estimate = estimateTransfer(downloads.map { it.candidate() })
}

internal fun offlineReview(
    rows: List<Media>,
    seconds: Long? = null,
    bytes: Long? = null,
): OfflineReview {
    val selection = mutableListOf<Media>()
    val excluded = mutableListOf<Media>()
    val access = mutableListOf<Media>()
    var left = seconds ?: Long.MAX_VALUE
    var space = bytes ?: Long.MAX_VALUE
    for (row in rows.distinctBy { it.id }) {
        if (!row.availableLocally && !(row.onlineOnly && row.ready)) {
            access.add(row)
            continue
        }
        val weight = if (row.availableLocally) row.size else row.estimatedBytes
        if (seconds != null && row.seconds !in 1..left || bytes != null && weight !in 1..space) {
            excluded.add(row)
            continue
        }
        selection.add(row)
        if (seconds != null) left -= row.seconds
        if (bytes != null) space -= weight
    }
    return OfflineReview(
        selection,
        selection.filter { it.availableLocally },
        selection.filter { it.onlineOnly },
        access,
        excluded,
    )
}
