package com.kava.mobile

import android.content.ContentResolver
import android.net.Uri
import android.provider.DocumentsContract
import android.provider.DocumentsContract.Document
import java.io.IOException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive

private const val EXTERNAL_DOCUMENTS = "com.android.externalstorage.documents"

private fun rootId(kind: Kind) = "primary:" + mediaPath(kind, "").trimEnd('/')

internal fun kavaPickerStart(kind: Kind): Uri =
    DocumentsContract.buildDocumentUri(EXTERNAL_DOCUMENTS, rootId(kind))

internal fun kavaArchiveFolder(kind: Kind) = ArchivedFolder(
    DocumentsContract.buildTreeDocumentUri(EXTERNAL_DOCUMENTS, rootId(kind)).toString(),
    mediaPath(kind, "").trimEnd('/'),
)

// Only a grant on the actual public download directory opts into automatic indexing.
// A parent, a similarly named folder or a different documents provider must stay manual.
internal fun kavaRoot(tree: Uri): Kind? {
    if (
        tree.scheme != ContentResolver.SCHEME_CONTENT ||
            tree.authority != EXTERNAL_DOCUMENTS ||
            !DocumentsContract.isTreeUri(tree) ||
            tree.pathSegments.size != 2
    )
        return null
    val id = DocumentsContract.getTreeDocumentId(tree)
    return Kind.entries.find { rootId(it) == id }
}

// MediaStore and the document picker return different content URIs for the same download.
// The full primary storage path is significant, including a possible custom subfolder.
internal fun PublishedLocation.asDocument() =
    EXTERNAL_DOCUMENTS to "primary:${mediaPath(kind, folder)}$fileName"

internal data class FoundMedia(
    val uri: Uri,
    val kind: Kind,
    val name: String,
    val folder: String,
    val bytes: Long,
    val modified: Long,
)

/**
 * One cursor per directory. Files that are already indexed never require a decoder or a second
 * provider call. An interrupted or partial scan never removes an entry.
 */
internal suspend fun ContentResolver.scanKavaFolder(
    tree: Uri,
    known: Set<Pair<String, String>>,
    visit: suspend (FoundMedia) -> Unit,
) {
    requireNotNull(kavaRoot(tree))
    val columns =
        arrayOf(
            Document.COLUMN_DOCUMENT_ID,
            Document.COLUMN_DISPLAY_NAME,
            Document.COLUMN_MIME_TYPE,
            Document.COLUMN_SIZE,
            Document.COLUMN_LAST_MODIFIED,
            Document.COLUMN_FLAGS,
        )
    val queue = ArrayDeque<String>()
    val seen = hashSetOf<String>()
    val context = currentCoroutineContext()
    queue.add(DocumentsContract.getTreeDocumentId(tree))
    while (queue.isNotEmpty()) {
        context.ensureActive()
        val parent = queue.removeFirst()
        if (!seen.add(parent)) continue
        val children = DocumentsContract.buildChildDocumentsUriUsingTree(tree, parent)
        val cursor =
            query(children, columns, null, null, null) ?: throw IOException("Dossier inaccessible")
        cursor.use {
            while (it.moveToNext()) {
                context.ensureActive()
                val id = it.getString(0) ?: continue
                val name = it.getString(1) ?: continue
                val mime = it.getString(2) ?: continue
                if (name.startsWith('.') || '/' in name || id != "$parent/$name") continue
                if (mime == Document.MIME_TYPE_DIR) {
                    queue.addLast(id)
                    continue
                }
                if (
                    (EXTERNAL_DOCUMENTS to id) in known ||
                        (it.getInt(5) and Document.FLAG_PARTIAL) != 0 ||
                        it.getLong(3) <= 0L
                )
                    continue
                val kind =
                    when (mime.substringBefore('/')) {
                        "audio" -> Kind.AUDIO
                        "video" -> Kind.VIDEO
                        else -> continue
                    }
                visit(
                    FoundMedia(
                        DocumentsContract.buildDocumentUriUsingTree(tree, id),
                        kind,
                        name,
                        parent.substringAfterLast('/'),
                        it.getLong(3),
                        it.getLong(4),
                    )
                )
            }
        }
    }
}
