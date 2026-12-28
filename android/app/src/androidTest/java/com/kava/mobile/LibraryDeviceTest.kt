package com.kava.mobile

import android.graphics.BitmapFactory
import android.media.MediaMetadataRetriever
import android.net.Uri
import android.provider.DocumentsContract
import androidx.room.withTransaction
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import java.net.URL
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test

/** Optional fixture for android-smoke.mjs. Keep synthetic data out of release builds. */
class LibraryDeviceTest {
    private val app =
        InstrumentationRegistry.getInstrumentation().targetContext.applicationContext as Kava
    private val args = InstrumentationRegistry.getArguments()
    private val video = File(app.cacheDir, "index-video.mp4")
    private val audio = File(app.cacheDir, "index-audio.m4a")

    @Test
    fun oldMp3OnlyUsesTheDeclaredTagAndRecognisedSource() {
        fun source(key: String, value: String): ByteArray {
            val text = ("\u0003$key\u0000$value").encodeToByteArray()
            check(text.size < 128)
            return "TXXX".encodeToByteArray() +
                byteArrayOf(0, 0, 0, text.size.toByte(), 0, 0) +
                text
        }
        fun id3(data: ByteArray): ByteArray {
            check(data.size < 128)
            return "ID3".encodeToByteArray() +
                byteArrayOf(4, 0, 0, 0, 0, 0, data.size.toByte()) +
                data
        }
        val videoId = "Ab-cD_12xyZ"
        val link = "https://youtu.be/$videoId"
        val tag = id3(source("comment", "https://youtu.be/KavaTest_02") + source("PURL", link))
        val stream = (tag + ByteArray(4096)).inputStream()
        assertEquals(videoId, mp3YouTubeId(stream))
        assertEquals(4096, stream.available())
        assertEquals(videoId, mp3YouTubeId(id3(source("comment", link)).inputStream()))
        assertNull(mp3YouTubeId(id3(source("other", link)).inputStream()))
        assertNull(
            mp3YouTubeId(id3(source("PURL", "https://example.com/$videoId")).inputStream())
        )
        assertNull(mp3YouTubeId(tag.copyOf(6).inputStream()))
        assertNull(mp3YouTubeId(tag.copyOf(12).inputStream()))
        assertNull(mp3YouTubeId(tag.copyOf().apply { this[6] = 1 }.inputStream()))
    }

    @Test
    fun restoringBothFoldersKeepsEachPhysicalDownloadOnlyOnce() = runBlocking {
        assumeTrue(BuildConfig.DEBUG && args.getString("kavaRecovery") == "yes")
        app.recovered.await()
        val roots = app.files.kavaFolders()
        assertEquals(setOf(Kind.AUDIO, Kind.VIDEO), roots.keys)
        val existing = app.catalog.observeMedia().first()
        val unique = "KavaQA-" + java.util.UUID.randomUUID()
        val created = mutableListOf<Media>()
        try {
            for (kind in listOf(Kind.AUDIO, Kind.VIDEO)) {
                val ext = if (kind == Kind.AUDIO) "mp3" else "mp4"
                val fixture = File(app.cacheDir, "recovery-fixture.$ext")
                check(fixture.length() in 1000..5_000_000)
                val item = Candidate("https://example.test/sample.$ext", unique)
                val entry =
                    Media.queued(
                        item,
                        DownloadChoice(kind),
                        "KavaRecoveryQA",
                        System.currentTimeMillis(),
                    )
                val dir = app.files.directory(entry.id)
                check(dir.mkdirs())
                created.add(entry)
                val file = fixture.copyTo(File(dir, "media.$ext"))
                app.catalog.insert(listOf(entry))
                check(app.catalog.claim(entry.id) == 1)
                app.files.publish(entry, file, item)
                app.catalog.toggleFavorite(entry.id)
            }
            val paths = roots.values.toList()
            app.files.importDocuments(paths, true)
            val after = app.catalog.observeMedia().first()
            assertEquals(2, after.count { it.fileName.substringBeforeLast('.') == unique })
            assertTrue(created.all { row -> after.single { it.id == row.id }.favorite })
            val references = created.map { it.id }.toSet()
            val recovered = created.map { app.catalog.get(it.id)!! }
            // Drop only the temporary DB rows to mimic an uninstall with the files left in place.
            references.forEach { app.catalog.forget(it) }
            assertEquals(2 to 0, app.files.importDocuments(paths, true))
            assertEquals(0 to 0, app.files.importDocuments(paths, true))
            val all = app.catalog.observeMedia().first()
            assertTrue(all.containsAll(existing))
            val linked = all.filter { it.fileName.substringBeforeLast('.') == unique }
            assertEquals(2, linked.size)
            for (row in recovered) {
                val found = linked.single { it.kind == row.kind }
                assertEquals(row.size, found.size)
                assertTrue(found.imported && found.ready && found.hidden)
            }
            // An older picker could see a file before the write completed. The next
            // scan must repair the same row, including its links and playback state.
            val original = linked.single { it.kind == Kind.AUDIO }
            val placeholder =
                original.copy(
                    title = original.fileName,
                    creator = "",
                    seconds = 0,
                    size = 0,
                    favorite = true,
                    position = 1500,
                )
            app.catalog.forget(original.id)
            app.catalog.insert(listOf(placeholder))
            assertEquals(0 to 0, app.files.importDocuments(paths, true))
            assertEquals(
                original.copy(favorite = true, position = 1500),
                app.catalog.get(original.id),
            )
            val playlist = Playlist(name = unique)
            val members = linked.mapIndexed { i, row -> Member(playlist.id, row.id, i.toLong()) }
            try {
                app.catalog.create(playlist)
                app.catalog.addMembers(members)
                val before =
                    linked.associate { row ->
                        row.id to
                            app.contentResolver.openInputStream(Uri.parse(row.uri))!!.use {
                                it.readBytes().sha256()
                            }
                    }
                // The same tree grant becomes valid again. The selected path must not create
                // another card, erase a correction or discard an existing byte comparison.
                val edited = requireNotNull(app.catalog.get(original.id)).copy(
                    customTitle = "Correction locale", missing = true,
                    fileDigest = before.getValue(original.id),
                )
                var review = 0 to 0
                // An external edit can replace a recording at exactly the same URI,
                // without a prior playback error to mark the card as missing.
                val replaced = edited.copy(missing = false, fileDigest = "0".repeat(64))
                try {
                    app.catalog.update(replaced)
                    app.files.importDocuments(paths, true, verifyKnown = false)
                    assertEquals(replaced, app.catalog.get(edited.id))
                    app.files.importDocuments(paths, true) { restored, conflicts ->
                        review = restored to conflicts
                    }
                    assertEquals(0 to 1, review)
                    assertEquals(replaced.copy(missing = true), app.catalog.get(edited.id))
                    val selected = app.files.inspectDocument(Uri.parse(edited.uri))
                    assertTrue(runCatching { app.files.relink(replaced, selected) }.isFailure)
                    app.files.relink(replaced, selected, acceptReplacement = true)
                    assertEquals(edited.fileDigest, app.catalog.get(edited.id)?.fileDigest)
                    assertEquals(members, app.catalog.members(playlist.id))
                } finally {
                    app.catalog.update(edited)
                }
                assertEquals(0 to 0, app.files.importDocuments(paths, true) { restored, conflicts ->
                    review = restored to conflicts
                })
                assertEquals(1 to 0, review)
                val linkedAgain = edited.copy(missing = false)
                assertEquals(linkedAgain, app.catalog.get(edited.id))
                assertEquals(members, app.catalog.members(playlist.id))
                app.catalog.update(edited.copy(size = edited.size + 1))
                app.files.importDocuments(paths, true) { restored, conflicts -> review = restored to conflicts }
                assertEquals(0 to 1, review)
                assertTrue(requireNotNull(app.catalog.get(edited.id)).missing)
                // Relinking a missing saved edition to a user-owned document must never turn
                // the newly selected original into a disposable offline download.
                val broken = edited.copy(
                    uri = "content://media/external/audio/media/0",
                    imported = false,
                    savedLink = true,
                    url = "https://example.org/tutorial",
                )
                app.catalog.update(broken)
                try {
                    app.files.relink(broken, linkedAgain)
                    val protected = requireNotNull(app.catalog.get(broken.id))
                    assertTrue(protected.imported && protected.savedLink && protected.availableLocally)
                    assertTrue(runCatching { app.files.remove(protected, keepLink = true) }.isFailure)
                    assertEquals(protected, app.catalog.get(broken.id))
                    val afterRelink =
                        app.contentResolver.openInputStream(Uri.parse(protected.uri))!!.use {
                            it.digestBytes()
                        }
                    assertEquals(before.getValue(original.id), afterRelink)
                    assertEquals(members, app.catalog.members(playlist.id))
                } finally {
                    app.catalog.update(linkedAgain)
                }
                val moved = app.files.moveSelection(linked, "KavaClassifiedQA")
                assertTrue(moved.errors.toString(), moved.errors.isEmpty())
                assertEquals(2, moved.done.size)
                for (row in moved.done) {
                    assertEquals(row, app.catalog.get(row.id))
                    assertEquals("KavaClassifiedQA", row.folder)
                    val uri = Uri.parse(row.uri)
                    assertEquals(
                        "primary:" + mediaPath(row.kind, row.folder) + row.fileName,
                        DocumentsContract.getDocumentId(uri),
                    )
                    assertEquals(
                        before[row.id],
                        app.contentResolver.openInputStream(uri)!!.use { it.readBytes().sha256() },
                    )
                }
                assertTrue(app.catalog.get(original.id)!!.favorite)
                assertEquals(members, app.catalog.members(playlist.id))
                assertEquals(0 to 0, app.files.importDocuments(paths, true))
                assertEquals(
                    2,
                    app.database
                        .captureArchive("", emptyList())
                        .playlists
                        .single { it.name == unique }
                        .files
                        .count { "/KavaClassifiedQA/" in it.key },
                )
            } finally {
                app.catalog.removePlaylist(playlist.id)
            }
        } finally {
            app.catalog
                .observeMedia()
                .first()
                .filter { row ->
                    row.fileName.substringBeforeLast('.') == unique ||
                        created.any { it.id == row.id }
                }
                .forEach { row ->
                    if (row.ready) app.files.remove(row) else app.catalog.cancel(row.id)
                }
            created.forEach { app.files.directory(it.id).deleteRecursively() }
        }
    }

    @Test
    fun newYouTubeAudioKeepsThePictureInsideThePublishedFile() = runBlocking {
        assumeTrue(BuildConfig.DEBUG && args.getString("kavaArtwork") == "yes")
        app.recovered.await()
        val sample = File(app.cacheDir, "recovery-fixture.mp3")
        check(sample.length() in 1000..1_000_000)
        val videoId = checkNotNull(sample.inputStream().use(::mp3YouTubeId)) {
            "Provide a synthetic MP3 with an authorized public YouTube PURL"
        }
        for (ext in listOf("mp3", "m4a")) {
            val choice = DownloadChoice(Kind.AUDIO, audioExt = ext)
            val item =
                Candidate(
                    "https://www.youtube.com/watch?v=$videoId",
                    "Kava QA ${java.util.UUID.randomUUID()}",
                    creator = "Atelier Kava",
                )
            val media = Media.queued(item, choice, "KavaArtworkTest", System.currentTimeMillis())
            val dir = app.files.directory(media.id)
            check(dir.mkdirs())
            try {
                val file = File(dir, "media.$ext")
                app.engine.encodeAudio(sample, file, choice)
                app.catalog.insert(listOf(media))
                check(app.catalog.claim(media.id) == 1)
                app.files.publish(media, file, item)
                val published = requireNotNull(app.catalog.get(media.id))
                assertTrue(published.ready)
                val metadata = MediaMetadataRetriever()
                try {
                    metadata.setDataSource(app, Uri.parse(published.uri))
                    val bytes = metadata.embeddedPicture
                    assertNotNull("Missing embedded picture in $ext", bytes)
                    assertTrue(BitmapFactory.decodeByteArray(bytes, 0, bytes!!.size).width >= 320)
                    val ms =
                        metadata
                            .extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)!!
                            .toLong()
                    assertTrue("Changed duration for $ext", ms in 19_900..20_200)
                } finally {
                    metadata.release()
                }
            } finally {
                app.catalog.get(media.id)?.let {
                    if (it.ready) app.files.remove(it) else app.catalog.cancel(it.id)
                }
                dir.deleteRecursively()
            }
        }
    }

    @Test
    fun previouslyImportedMp3RecoversItsOriginalCoverAndKeepsItOffline() = runBlocking {
        assumeTrue(BuildConfig.DEBUG && args.getString("kavaArtwork") == "yes")
        // Synthetic recording with the same PURL and comment tags as a Kava 0.2 MP3.
        val file = File(app.cacheDir, "recovery-fixture.mp3")
        check(file.length() in 1000..1_000_000) {
            "Provide the tagged fixture in the debug app cache"
        }
        val media =
            Media(
                url = "",
                title = "Horizon",
                kind = Kind.AUDIO,
                phase = Phase.READY,
                imported = true,
                fileName = file.name,
                uri = Uri.fromFile(file).toString(),
            )
        val before = file.readBytes()
        try {
            val art = app.files.localArt(media)
            assertNotNull("Missing cover for an existing imported MP3 with a YouTube PURL", art)
            val picture = BitmapFactory.decodeFile(art!!.path)
            assertTrue(picture.width >= 320 && picture.height >= 180)
            assertArrayEquals(before, file.readBytes())
            val noSource =
                media.copy(uri = Uri.fromFile(File(app.cacheDir, "unavailable.mp3")).toString())
            assertEquals(art, app.files.localArt(noSource))
        } finally {
            File(app.cacheDir, "covers/${media.id}.jpg").delete()
        }
        Unit
    }

    @Test
    fun automaticRefreshIsRestrictedToTheTwoKavaTrees() {
        fun tree(id: String, provider: String = "com.android.externalstorage.documents") =
            DocumentsContract.buildTreeDocumentUri(provider, id)
        assertEquals(Kind.AUDIO, kavaRoot(tree("primary:Music/Kava")))
        assertEquals(Kind.VIDEO, kavaRoot(tree("primary:Movies/Kava")))
        assertNull(kavaRoot(tree("primary:Music")))
        assertNull(kavaRoot(tree("primary:Music/Kava-other")))
        assertNull(kavaRoot(tree("primary:Music/Kava/Album")))
        assertNull(kavaRoot(tree("primary:Movies/Kava", "other.provider")))
        assertNull(kavaRoot(tree("card:Music/Kava")))
        assertNull(kavaRoot(kavaPickerStart(Kind.AUDIO)))
        assertEquals(
            "primary:Music/Kava",
            DocumentsContract.getDocumentId(kavaPickerStart(Kind.AUDIO)),
        )
        assertEquals(
            "primary:Movies/Kava",
            DocumentsContract.getDocumentId(kavaPickerStart(Kind.VIDEO)),
        )
    }

    @Test
    fun aPublishedFileIsNotImportedAgainThroughTheFolderPicker() {
        val authority = "com.android.externalstorage.documents"
        val tree = DocumentsContract.buildTreeDocumentUri(authority, "primary:Music/Kava")
        val doc =
            DocumentsContract.buildDocumentUriUsingTree(tree, "primary:Music/Kava/Mix/Été.mp3")
        val existing = PublishedLocation(Kind.AUDIO, "Mix", "Été.mp3")
        assertEquals(documentIdentity(doc), existing.asDocument())
        assertNotEquals(documentIdentity(doc), existing.copy(folder = "Autre").asDocument())
        assertNotEquals(documentIdentity(doc), existing.copy(kind = Kind.VIDEO).asDocument())
    }

    @Test
    fun directAndFolderGrantsIdentifyOnlyTheSameFile() {
        val authority = "com.android.externalstorage.documents"
        val original = "primary:Music/Album/Disque.mp3"
        val directly = DocumentsContract.buildDocumentUri(authority, original)
        val tree = DocumentsContract.buildTreeDocumentUri(authority, "primary:Music")
        val viaFolder = DocumentsContract.buildDocumentUriUsingTree(tree, original)
        val other =
            DocumentsContract.buildDocumentUriUsingTree(tree, "primary:Music/Second/Disque.mp3")
        val remote = DocumentsContract.buildDocumentUri("another.provider", original)
        assertNotNull(documentIdentity(directly))
        assertEquals(documentIdentity(directly), documentIdentity(viaFolder))
        assertNotEquals(documentIdentity(directly), documentIdentity(other))
        assertNotEquals(documentIdentity(directly), documentIdentity(remote))
        assertNull(documentIdentity(tree))
        assertNull(documentIdentity(Uri.fromFile(video)))
    }

    @Test
    fun sampleLibrary() = runBlocking {
        val url = args.getString("kavaLibrary").orEmpty()
        assumeTrue(
            "Dedicated debug emulator only",
            BuildConfig.DEBUG &&
                (url == "clean" ||
                    url.matches(Regex("http://127[.]0[.]0[.]1:[0-9]+/Kava-[a-z0-9]+[.]mp4"))),
        )
        val catalog = app.catalog
        val existing = catalog.observeMedia().first()
        if (url == "clean") {
            val samples = existing.filter { it.id.startsWith("kava-index-sample-") }
            app.database.withTransaction { samples.forEach { catalog.forget(it.id) } }
            samples.forEach { File(app.cacheDir, "covers/${it.id}.jpg").delete() }
            audio.delete()
            video.delete()
            return@runBlocking
        }
        check(existing.isEmpty()) { "Use an empty debug emulator" }
        URL(url).openStream().use { input -> video.outputStream().use { input.copyTo(it) } }
        app.engine.encodeAudio(video, audio, DownloadChoice(Kind.AUDIO, audioExt = "m4a"))
        val titles =
            listOf(
                "Aube",
                "Balade",
                "Ciel ouvert",
                "Dans le vent",
                "Éclipse",
                "Falaise",
                "Grand large",
                "Horizon",
                "Ici",
                "Jour de fête",
                "Kiosque",
                "Lune claire",
                "Marée haute",
                "Nuit bleue",
                "Œil du cyclone",
                "Parallèles",
                "Quai des brumes",
                "Rivages",
                "Soleil",
                "Traversée",
                "Un été",
                "Voyage",
                "Weekend",
                "Xylophone",
                "Ylang",
                "Zénith",
                "42 degrés",
            )
        val artists =
            listOf(
                "Adèle",
                "Basile",
                "Célia",
                "Dune",
                "Élodie",
                "Félix",
                "Gabrielle",
                "Halo",
                "Iris",
                "Jean",
                "Katia",
                "Léa",
                "Mélodie",
                "Noé",
                "Orion",
                "Pierre",
                "Quentin",
                "Rose",
                "Sarah",
                "Théo",
                "Ulysse",
                "Violette",
                "Will",
                "Xavier",
                "Yara",
                "Zoé",
                "7e ciel",
            )
        val items =
            List(5000) { i ->
                val sample = i % titles.size
                val number = (i / titles.size + 1).toString().padStart(3, '0')
                val isVideo = i % 5 == 1
                val file = if (isVideo) video else audio
                val title = "${titles[sample]} · $number"
                Media(
                    id = "kava-index-sample-$i",
                    url = "",
                    title = title,
                    creator = artists[(i + 4) % artists.size],
                    kind = if (isVideo) Kind.VIDEO else Kind.AUDIO,
                    seconds = 36,
                    uri =
                        Uri.fromFile(file)
                            .buildUpon()
                            .appendQueryParameter("i", i.toString())
                            .build()
                            .toString(),
                    fileName = "$title.${file.extension}",
                    size = file.length(),
                    imported = true,
                    hidden = true,
                    phase = Phase.READY,
                    completed = 5000L - i,
                    favorite = i in 0..2,
                )
            }
        catalog.insert(items)
        assertEquals(5000, catalog.observeMedia().first().size)
    }
}
