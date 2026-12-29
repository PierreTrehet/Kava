package com.kava.mobile

import java.io.File

internal fun MediaFiles.phoneArtworkKey(peer: String, file: NearbyPhoneFile): String =
    file.coverIdentity(peer, phoneArtworkFile(file.media))

// Media IDs and read tokens rotate at each publication. Only this digest
// survives a reconnect, and it is never accepted as a read capability.
// Inspect file metadata only. Large libraries must not decode thousands
// of pictures to send the initial list.
internal fun NearbyPhoneFile.coverIdentity(peer: String, image: File?): String {
    val art = image?.let { "${it.name}:${it.length()}:${it.lastModified()}" }.orEmpty()
    return nearbyHash(
        listOf("art1", peer, media.id, page?.edition(media) ?: stamp.toString(), media.fileDigest, media.uri,
            media.kind.name, media.customCover, media.thumbnail, art).joinToString("\u0000")
    )
}
