package com.kava.mobile

import android.content.ContentResolver
import android.net.Uri
import android.provider.DocumentsContract
import android.provider.DocumentsContract.Document
import androidx.core.net.toUri
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext

internal data class FolderResult(val done: List<Media>, val errors: Map<String, String>)

// All operations use a grant on an actual directory. Never emulate moves by copying
// and deleting the original, or infer a file's identity from its title.
private class DocumentMoves(private val app: Kava, private val folder: String) {
    private val resolver = app.contentResolver
    private val writable =
        resolver.persistedUriPermissions
            .filter {
                it.isWritePermission && it.isReadPermission && DocumentsContract.isTreeUri(it.uri)
            }
            .map { it.uri }
            .filter { it.authority == "com.android.externalstorage.documents" }
    private val destinations = mutableMapOf<Kind, Uri>()

    private fun directory(kind: Kind): Uri {
        val root =
            writable.firstOrNull { kavaRoot(it) == kind }
                ?: throw KavaError(
                    "Autorise ${mediaPath(kind,"").trimEnd('/')} dans « Retrouver mes médias »."
                )
        val id = DocumentsContract.getTreeDocumentId(root)
        val parent = DocumentsContract.buildDocumentUriUsingTree(root, id)
        val path = "$id/$folder"
        val children = DocumentsContract.buildChildDocumentsUriUsingTree(root, id)
        resolver
            .query(
                children,
                arrayOf(Document.COLUMN_DOCUMENT_ID, Document.COLUMN_MIME_TYPE),
                null,
                null,
                null,
            )
            ?.use {
                while (it.moveToNext()) {
                    val child = it.getString(0)
                    if (child.equals(path, true)) {
                        if (child != path || it.getString(1) != Document.MIME_TYPE_DIR)
                            throw KavaError("Ce nom est déjà utilisé. Choisis un autre nom.")
                        return DocumentsContract.buildDocumentUriUsingTree(root, child)
                    }
                }
            } ?: throw KavaError("Impossible de lire le dossier de destination.")
        val created =
            DocumentsContract.createDocument(resolver, parent, Document.MIME_TYPE_DIR, folder)
                ?: throw KavaError("Impossible de créer le dossier.")
        check(DocumentsContract.getDocumentId(created) == path)
        return created
    }

    suspend fun move(row: Media) {
        val original = requireNotNull(row.uri)
        val (provider, id) =
            documentIdentity(original.toUri())
                ?: throw KavaError(
                    "Ajoute le dossier contenant ce fichier pour pouvoir le déplacer."
                )
        if (provider != "com.android.externalstorage.documents" || !id.startsWith("primary:")) {
            throw KavaError(
                "Seul le stockage interne permet ce déplacement. Le fichier reste à son emplacement."
            )
        }
        require(
            id.substringAfterLast('/') == row.fileName &&
                id.split('/').none { it == ".." || it == "." }
        )
        val sourceFolder = id.substringBeforeLast('/', "")
        val sourceTree =
            writable.firstOrNull {
                val treeId = DocumentsContract.getTreeDocumentId(it)
                sourceFolder == treeId || sourceFolder.startsWith("$treeId/")
            }
                ?: throw KavaError(
                    "Autorise le dossier d’origine dans la bibliothèque pour déplacer ce fichier."
                )
        val source = DocumentsContract.buildDocumentUriUsingTree(sourceTree, id)
        val parent = DocumentsContract.buildDocumentUriUsingTree(sourceTree, sourceFolder)
        val targetId = "primary:" + mediaPath(row.kind, folder) + row.fileName
        if (id == targetId) return
        app.requireOriginal(row, source)
        resolver
            .query(source, arrayOf(Document.COLUMN_FLAGS, Document.COLUMN_SIZE), null, null, null)
            ?.use {
                if (!it.moveToFirst() || (it.getInt(0) and Document.FLAG_SUPPORTS_MOVE) == 0)
                    throw KavaError("Android n’autorise pas le déplacement de ce fichier.")
                if (row.size > 0 && it.getLong(1) != row.size)
                    throw KavaError("Ce fichier a changé. Actualise son dossier.")
            } ?: throw KavaError("Le dossier d’origine est inaccessible.")
        val target = destinations.getOrPut(row.kind) { directory(row.kind) }
        if (resolver.childExists(target, row.fileName))
            throw KavaError("Un fichier du même nom existe déjà dans le dossier.")
        val newUri = DocumentsContract.buildDocumentUriUsingTree(target, targetId)
        check(app.catalog.byUri(newUri.toString()) == null)
        val moved =
            DocumentsContract.moveDocument(resolver, source, parent, target)
                ?: throw KavaError("Android a refusé le déplacement.")
        val result =
            DocumentsContract.buildDocumentUriUsingTree(
                target,
                DocumentsContract.getDocumentId(moved),
            )
        try {
            check(result == newUri)
            check(app.catalog.movedDocument(row.id, original, result.toString(), folder) == 1)
        } catch (failure: Exception) {
            // A database failure must never cause the source or an unrelated file to be deleted.
            if (!resolver.childExists(parent, row.fileName)) {
                DocumentsContract.moveDocument(resolver, result, target, parent)
            }
            throw failure
        }
    }
}

private fun ContentResolver.childExists(parent: Uri, name: String): Boolean {
    val children =
        DocumentsContract.buildChildDocumentsUriUsingTree(
            parent,
            DocumentsContract.getDocumentId(parent),
        )
    return query(children, arrayOf(Document.COLUMN_DISPLAY_NAME), null, null, null)?.use {
        while (it.moveToNext()) if (name.equals(it.getString(0), true)) return true
        false
    } ?: error("Unreadable directory")
}

internal suspend fun moveFiles(app: Kava, items: List<Media>, folder: String): FolderResult =
    withContext(Dispatchers.IO) {
        require(folder.isNotBlank() && safeName(folder, 80) == folder)
        val moves = DocumentMoves(app, folder)
        val done = mutableListOf<Media>()
        val errors = linkedMapOf<String, String>()
        for (item in items.distinctBy { it.id }) {
            currentCoroutineContext().ensureActive()
            try {
                withContext(NonCancellable) {
                    val row = requireNotNull(app.catalog.get(item.id))
                    check(row.ready && row.uri == item.uri && row.fileName == item.fileName)
                    if (row.imported) moves.move(row)
                    else if (row.folder != folder) app.files.move(row, folder)
                    done.add(requireNotNull(app.catalog.get(row.id)))
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                errors[item.id] =
                    (e as? KavaError)?.message ?: "Vérifie l’accès aux dossiers et réessaie."
            }
        }
        if (done.isNotEmpty()) app.backups.changed()
        FolderResult(done, errors)
    }
