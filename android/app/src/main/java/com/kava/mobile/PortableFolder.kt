package com.kava.mobile

import android.content.ContentResolver
import android.net.Uri
import android.os.Build
import android.os.storage.StorageManager
import android.provider.DocumentsContract
import android.provider.DocumentsContract.Document
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.util.UUID
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

private fun Uri.rootDocument(): Uri {
    require(scheme == "content" && DocumentsContract.isTreeUri(this))
    return DocumentsContract.buildDocumentUriUsingTree(
        this,
        DocumentsContract.getTreeDocumentId(this),
    )
}

internal fun Kava.volumeFolder(tree: Uri): PortablePartFolder =
    SafPartFolder(contentResolver, tree.rootDocument(), owned = false)

private fun Kava.availableForParts(tree: Uri): Long? {
    if (tree.authority != "com.android.externalstorage.documents") return null
    val volume = DocumentsContract.getTreeDocumentId(tree).substringBefore(':')
    return runCatching {
            when {
                volume.equals("primary", true) -> getExternalFilesDir(null)?.freeForWork
                Build.VERSION.SDK_INT >= 30 ->
                    getSystemService(StorageManager::class.java)
                        .storageVolumes
                        .firstOrNull { it.uuid.equals(volume, true) }
                        ?.directory
                        ?.freeForWork
                else -> null
            }
        }
        .getOrNull()
}

internal data class SavedVolumes(val folder: String, val layout: PortableParts)

internal suspend fun Kava.writePortableParts(
    tree: Uri,
    plan: PortableExport,
    report: (String) -> Unit,
): SavedVolumes =
    withContext(Dispatchers.IO) {
        val parent = tree.rootDocument()
        val name = "Kava-" + UUID.randomUUID().toString().take(8)
        val layout =
            writePortableParts(
                plan,
                PORTABLE_VOLUME_SIZE,
                availableForParts(tree),
                {
                    val root =
                        DocumentsContract.createDocument(
                            contentResolver,
                            parent,
                            Document.MIME_TYPE_DIR,
                            name,
                        ) ?: throw IOException()
                    if (
                        DocumentsContract.getDocumentId(root) ==
                            DocumentsContract.getDocumentId(parent)
                    )
                        throw IOException()
                    SafPartFolder(contentResolver, root, owned = true)
                },
                report,
            )
        SavedVolumes(name, layout)
    }

/** Resolve only direct children by provider ID. Never construct paths from names in an archive. */
private class SafPartFolder(
    private val resolver: ContentResolver,
    private val root: Uri,
    private val owned: Boolean,
) : PortablePartFolder {
    private val created = linkedSetOf<Uri>()
    private val documents = mutableMapOf<String, Uri>()
    private val columns =
        arrayOf(
            Document.COLUMN_DOCUMENT_ID,
            Document.COLUMN_DISPLAY_NAME,
            Document.COLUMN_MIME_TYPE,
        )

    override fun entries(): List<String> {
        documents.clear()
        val seen = hashSetOf(DocumentsContract.getDocumentId(root))
        val query = DocumentsContract.buildChildDocumentsUriUsingTree(root, seen.single())
        val cursor = resolver.query(query, columns, null, null, null) ?: throw IOException()
        cursor.use {
            if (it.extras.getBoolean(DocumentsContract.EXTRA_LOADING)) {
                throw KavaError(
                    "Le dossier est encore en cours de chargement. Réessaie dans un instant."
                )
            }
            while (it.moveToNext()) {
                val id = it.getString(0) ?: throw IOException()
                val name = it.getString(1) ?: throw IOException()
                if (
                    it.getString(2) == Document.MIME_TYPE_DIR ||
                        documents.size >= MAX_PORTABLE_VOLUMES + 1 ||
                        name.length > 64 ||
                        documents.containsKey(name) ||
                        !seen.add(id)
                ) {
                    throw KavaError(
                        "Choisis un dossier contenant uniquement kava.parts.json et les volumes."
                    )
                }
                documents[name] = DocumentsContract.buildDocumentUriUsingTree(root, id)
            }
        }
        return documents.keys.toList()
    }

    override fun read(name: String): InputStream {
        val uri =
            documents[name]
                ?: throw KavaError("Un élément du dossier est introuvable. Vérifie les volumes.")
        return resolver.openInputStream(uri) ?: throw IOException()
    }

    override fun create(name: String): OutputStream {
        check(owned && name !in documents)
        val mime = if (name == PARTS_DESCRIPTOR) "application/json" else "application/octet-stream"
        val file =
            DocumentsContract.createDocument(resolver, root, mime, name) ?: throw IOException()
        if (
            DocumentsContract.getDocumentId(file) == DocumentsContract.getDocumentId(root) ||
                !created.add(file)
        )
            throw IOException()
        // Some providers append a suffix or an extension to a file's name.
        val checkName =
            resolver.query(file, arrayOf(Document.COLUMN_DISPLAY_NAME), null, null, null)
                ?: throw IOException()
        checkName.use {
            if (!it.moveToFirst() || it.getString(0) != name)
                throw KavaError(
                    "Ce dossier ne conserve pas le nom des volumes. Choisis une autre destination."
                )
        }
        documents[name] = file
        return resolver.openOutputStream(file, "w") ?: throw IOException()
    }

    override fun rollback() {
        if (!owned) return
        // Remove only documents created by this export. A user can add unrelated
        // files while the transfer is running. Never recursively delete a folder.
        for (uri in created.toList().asReversed()) {
            runCatching { DocumentsContract.deleteDocument(resolver, uri) }
        }
        if (runCatching { entries().isEmpty() }.getOrDefault(false))
            runCatching { DocumentsContract.deleteDocument(resolver, root) }
    }
}
