package com.kava.mobile

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.*

private class DocumentTask(private val scope: CoroutineScope) {
    var job by mutableStateOf<Job?>(null)
        private set

    var status by mutableStateOf("")
        private set

    val working
        get() = job != null

    fun update(text: String) {
        status = text
    }

    fun run(message: String, error: String, block: suspend () -> Unit) {
        if (working) return
        status = message
        val next =
            scope.launch(start = CoroutineStart.LAZY) {
                try {
                    block()
                } catch (e: CancellationException) {
                    status = "Opération interrompue."
                    throw e
                } catch (e: KavaError) {
                    status = e.message ?: error
                } catch (_: Exception) {
                    status = error
                } finally {
                    job = null
                }
            }
        job = next
        next.start()
    }
}

@Composable
private fun rememberDocumentTask(): DocumentTask {
    val scope = rememberCoroutineScope()
    return remember(scope) { DocumentTask(scope) }
}

@Composable
private fun DocumentStatus(task: DocumentTask) {
    if (task.status.isNotBlank())
        Text(
            task.status,
            Modifier.padding(vertical = 6.dp).semantics { liveRegion = LiveRegionMode.Polite },
            style = type(14, 700),
            color = Green,
        )
    if (task.working) {
        LinearProgressIndicator(Modifier.fillMaxWidth())
        TextAction("Arrêter", Icons.Outlined.Stop) { task.job?.cancel() }
    }
}

@Composable
internal fun ExchangeM3u(
    model: KavaModel,
    selected: PlaylistSummary?,
    media: List<Media>,
    choose: @Composable () -> Unit,
    back: () -> Unit,
    close: () -> Unit,
) {
    val task = rememberDocumentTask()
    var name by rememberSaveable { mutableStateOf("") }
    var review by remember { mutableStateOf<M3uReview?>(null) }
    var preview by remember { mutableStateOf<M3uExport?>(null) }
    var pending by remember { mutableStateOf<M3uExport?>(null) }
    val reader =
        rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
            if (uri != null)
                task.run(
                    "Lecture de la liste…",
                    "Fichier illisible. Choisis une liste M3U8 en UTF-8.",
                ) {
                    val text = readLocalText(model.app, uri, MAX_ARCHIVE_BYTES)
                    val parsed = withContext(Dispatchers.Default) { inspectM3u(text, media) }
                    val matched = parsed.entries.mapNotNull { it.media }
                    val checked =
                        model.app
                            .checkLocations(matched) { i, count ->
                                task.update("Vérification des fichiers · $i sur $count")
                            }
                            .associateBy { it.id }
                    review =
                        withContext(Dispatchers.Default) {
                            inspectM3u(text, media.map { checked[it.id] ?: it })
                        }
                    task.update("")
                }
        }
    val writer =
        rememberLauncherForActivityResult(
            ActivityResultContracts.CreateDocument("audio/x-mpegurl")
        ) { uri ->
            val offer = pending
            pending = null
            if (uri != null && offer != null)
                task.run("Écriture…", "Enregistrement impossible. Vérifie la destination.") {
                    val text = withContext(Dispatchers.Default) { offer.text() }
                    writeLocalText(model.app, uri, text)
                    model.message("Liste M3U8 enregistrée.")
                    close()
                }
        }
    val incoming = review
    val offer = preview
    val rows = offer?.entries ?: incoming?.entries.orEmpty()
    val previous = {
        when {
            incoming != null -> review = null
            offer != null -> preview = null
            else -> back()
        }
        task.update("")
    }
    StudioSheet("Playlists M3U8", if (task.working) back else previous) {
        LazyColumn(Modifier.weight(1f, false)) {
            item {
                DocumentStatus(task)
                if (!task.working && incoming == null && offer == null) {
                    SheetAction(
                        Icons.Outlined.FileOpen,
                        "Vérifier une liste",
                        "M3U ou M3U8, en UTF-8",
                    ) {
                        reader.launch(arrayOf("*/*"))
                    }
                    StudioHelp(
                        "Les chemins relatifs sont comparés à ta bibliothèque. Les adresses réseau et les chemins absolus sont ignorés."
                    )
                    HorizontalDivider(Modifier.padding(vertical = 8.dp), color = Rule)
                    choose()
                    if (selected != null)
                        SheetAction(
                            Icons.Outlined.SaveAlt,
                            "Prévisualiser l’export",
                            selected.list.name,
                        ) {
                            task.run("Vérification…", "Impossible de vérifier la sélection.") {
                                val local =
                                    model.app.checkLocations(selected.entries) { i, count ->
                                        task.update("Vérification des fichiers · $i sur $count")
                                    }
                                preview = withContext(Dispatchers.Default) { prepareM3u(local) }
                                task.update("")
                            }
                        }
                }
                if (incoming != null) {
                    ItemText(
                        countLabel(
                            rows.size - incoming.missing,
                            "fichier reconnu",
                            "fichiers reconnus",
                        ),
                        countLabel(incoming.missing, "à retrouver", "à retrouver") +
                            " · " +
                            incoming.duplicates +
                            " doublons · " +
                            incoming.skipped +
                            " ignorés",
                    )
                    StudioHelp(
                        "Les références absentes ou ambiguës resteront en attente. La première occurrence d’un fichier donne sa place dans la liste."
                    )
                    OutlinedTextField(
                        name,
                        { name = it.take(80) },
                        label = { Text("Nom de la playlist") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth(),
                        shape = Round,
                    )
                }
                if (offer != null && selected != null) {
                    ItemText(
                        countLabel(rows.size, "fichier local", "fichiers locaux"),
                        countLabel(selected.size - rows.size, "titre exclu", "titres exclus"),
                    )
                    StudioHelp(
                        "Le document contient des chemins relatifs et les titres. Il ne contient aucun média ni adresse réseau."
                    )
                    if (offer.privatePaths > 0)
                        StudioHelp(
                            countLabel(
                                offer.privatePaths,
                                "chemin privé exclu",
                                "chemins privés exclus",
                            ) +
                                " · Une adresse ou un identifiant pourrait être visible dans le fichier.",
                            warning = true,
                        )
                    if (rows.isEmpty()) StudioHelp("Aucun fichier local à exporter.", true)
                }
            }
            items(rows) { row ->
                ItemText(
                    row.path,
                    row.media?.title ?: "En attente",
                    Modifier.padding(vertical = 7.dp),
                )
                HorizontalDivider(color = Rule)
            }
        }
        if (!task.working && incoming != null)
            MainButton(
                "Importer la liste",
                Icons.Outlined.FileDownload,
                name.isNotBlank() && rows.isNotEmpty(),
                Modifier.fillMaxWidth(),
            ) {
                task.run("Classement…", "Import impossible. Vérifie la liste puis réessaie.") {
                    val list = withContext(Dispatchers.Default) { incoming.list(name) }
                    val count =
                        model.app.database.restoreArchive(
                            LibraryArchive("", emptyList(), listOf(list)),
                            emptySet(),
                        )
                    model.message(
                        if (count > 0) "Playlist importée." else "Playlist déjà présente."
                    )
                    close()
                }
            }
        if (!task.working && offer != null && selected != null)
            MainButton(
                "Exporter la liste",
                Icons.Outlined.Save,
                rows.isNotEmpty(),
                Modifier.fillMaxWidth(),
            ) {
                if (offer.entries.isNotEmpty()) {
                    pending = offer
                    writer.launch(m3uFileName(selected.list.name))
                }
            }
    }
}

@Composable
internal fun PackPlaylists(
    model: KavaModel,
    selected: List<PlaylistSummary>,
    choose: @Composable () -> Unit,
    back: () -> Unit,
    close: () -> Unit,
) {
    val task = rememberDocumentTask()
    val ids = selected.map { it.list.id }
    var plan by remember(ids) { mutableStateOf<PortableExport?>(null) }
    var allowed by remember(ids) { mutableStateOf(false) }
    var split by rememberSaveable { mutableStateOf(false) }
    val writer =
        rememberLauncherForActivityResult(
            ActivityResultContracts.CreateDocument("application/zip")
        ) { uri ->
            val prepared = plan
            if (uri != null && prepared != null && allowed)
                task.run(
                    "Création du ZIP…",
                    "La copie est incomplète. Vérifie l’espace de destination et crée une nouvelle archive.",
                ) {
                    model.app.writePortable(uri, prepared, task::update)
                    model.message("Archive Kava enregistrée.")
                    close()
                }
        }
    val folderWriter =
        rememberLauncherForActivityResult(ActivityResultContracts.OpenDocumentTree()) { tree ->
            val prepared = plan
            if (tree != null && prepared != null && allowed)
                task.run(
                    "Préparation des volumes…",
                    "Copie interrompue. Vérifie l’espace et les droits du dossier de destination.",
                ) {
                    val saved = model.app.writePortableParts(tree, prepared, task::update)
                    model.message(
                        saved.folder +
                            " · " +
                            countLabel(saved.layout.parts.size, "volume") +
                            " · " +
                            fileSize(saved.layout.bytes)
                    )
                    close()
                }
        }
    val ready = plan
    val estimate =
        remember(ready) { ready?.let { runCatching { it.volumeEstimate() }.getOrNull() } }
    StudioSheet("Emporter les fichiers", back) {
        LazyColumn(Modifier.weight(1f, false)) {
            item {
                if (!task.working) choose()
                StudioHelp(
                    "Kava réunit les playlists et leurs fichiers locaux dans un ZIP. Un même fichier n’est copié qu’une fois. Les liens en ligne et les fichiers inaccessibles restent sur cet appareil."
                )
                DocumentStatus(task)
                if (!task.working && selected.isNotEmpty() && ready == null)
                    MainButton(
                        "Vérifier les fichiers",
                        Icons.Outlined.FindInPage,
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        task.run(
                            "Vérification…",
                            "Impossible d’ouvrir ces fichiers. Vérifie les droits et les noms.",
                        ) {
                            val all = selected.flatMap { it.entries }
                            val verified =
                                model.app.checkLocations(all, hash = true) { i, count ->
                                    task.update("Comparaison des fichiers · $i sur $count")
                                }
                            plan =
                                withContext(Dispatchers.Default) {
                                    preparePortable(selected, verified.associateBy { it.id })
                                }
                            task.update("")
                        }
                    }
                if (ready != null) {
                    ItemText(
                        countLabel(ready.manifest.media.size, "fichier") +
                            " · " +
                            fileSize(ready.bytes),
                        countLabel(ready.manifest.playlists.size, "playlist") +
                            " · " +
                            if (ready.excluded == 0) "Aucun titre exclu"
                            else countLabel(ready.excluded, "titre exclu", "titres exclus"),
                    )
                    if (ready.manifest.media.isNotEmpty()) {
                        if (!task.working)
                            OptionSwitch(
                                "Découper en volumes de 1 Gio",
                                split,
                                "Pour les gros fichiers. Kava crée un nouveau dossier dans l’emplacement choisi.",
                            ) {
                                split = it
                            }
                        if (split && estimate != null) {
                            StudioHelp(
                                "Environ " +
                                    countLabel(estimate.count, "volume") +
                                    " · " +
                                    fileSize(estimate.required) +
                                    " à prévoir. Conserve tous les volumes avec kava.parts.json. Garde cette fenêtre ouverte jusqu’à la fin."
                            )
                        } else if (split) {
                            StudioHelp(
                                "Archive trop grande. Exporte moins de titres à la fois.",
                                true,
                            )
                        } else
                            StudioHelp(
                                "Prévois cet espace et une marge pour le manifeste. Garde cette fenêtre ouverte jusqu’à la fin. Après une interruption, supprime le ZIP incomplet."
                            )
                        if (!task.working)
                            OptionSwitch(
                                "Je peux copier ces fichiers",
                                allowed,
                                "Les fichiers gardent leur contenu et leurs métadonnées d’origine.",
                            ) {
                                allowed = it
                            }
                    }
                }
            }
            if (ready != null)
                items(ready.manifest.media, key = { it.id }) { row ->
                    ItemText(
                        row.title,
                        row.extension.uppercase() + " · " + fileSize(row.bytes),
                        Modifier.padding(vertical = 7.dp),
                    )
                }
        }
        if (ready != null && ready.manifest.media.isNotEmpty() && !task.working)
            MainButton(
                if (split) "Choisir où créer les volumes" else "Créer l’archive ZIP",
                Icons.Outlined.FolderZip,
                allowed && (!split || estimate != null),
                Modifier.fillMaxWidth(),
            ) {
                if (split) folderWriter.launch(null)
                else
                    writer.launch(
                        "Kava-" + safeName(ready.manifest.playlists.first().name, 80) + ".zip"
                    )
            }
    }
}

@Composable
internal fun UnpackPlaylists(model: KavaModel, back: () -> Unit, close: () -> Unit) {
    val task = rememberDocumentTask()
    var file by remember { mutableStateOf<PortableSource?>(null) }
    var preview by remember { mutableStateOf<PortableReview?>(null) }
    var free by remember { mutableLongStateOf(0) }
    fun inspect(open: () -> PortableSource) {
        task.run(
            "Ouverture de l’archive…",
            "Archive Kava invalide ou endommagée. Demande une nouvelle copie.",
        ) {
            file = null
            preview = null
            val chosen = open()
            val report = model.app.previewPortable(chosen, task::update)
            free = withContext(Dispatchers.IO) { model.app.cacheDir.freeForWork }
            file = chosen
            preview = report
            task.update("")
        }
    }
    val reader =
        rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
            if (uri != null) inspect { PortableSource.Zip(uri) }
        }
    val folderReader =
        rememberLauncherForActivityResult(ActivityResultContracts.OpenDocumentTree()) { uri ->
            if (uri != null) inspect { PortableSource.Volumes(model.app.volumeFolder(uri)) }
        }
    val report = preview
    val source = file
    StudioSheet("Importer une archive", back) {
        LazyColumn(Modifier.weight(1f, false)) {
            item {
                if (!task.working)
                    SheetAction(
                        Icons.Outlined.FolderZip,
                        "Choisir un ZIP de Kava",
                        "Seuls les fichiers autorisés doivent être importés.",
                    ) {
                        reader.launch(
                            arrayOf(
                                "application/zip",
                                "application/x-zip-compressed",
                                "application/octet-stream",
                            )
                        )
                    }
                if (!task.working)
                    SheetAction(
                        Icons.Outlined.FolderOpen,
                        "Choisir un dossier de volumes",
                        "Sélectionne le dossier contenant kava.parts.json et tous les volumes du ZIP.",
                    ) {
                        folderReader.launch(null)
                    }
                DocumentStatus(task)
                if (report != null) {
                    report.parts?.let { parts ->
                        StudioHelp(
                            countLabel(parts.parts.size, "volume vérifié", "volumes vérifiés") +
                                " · " +
                                fileSize(parts.parts.first().bytes) +
                                " maximum par volume · " +
                                fileSize(parts.bytes) +
                                " au total"
                        )
                    }
                    Text(
                        countLabel(report.manifest.playlists.size, "playlist") +
                            " · " +
                            if (report.additions.isEmpty()) "Aucun fichier à ajouter"
                            else countLabel(
                                report.additions.size,
                                "fichier à ajouter",
                                "fichiers à ajouter",
                            ),
                        style = type(17, 800),
                    )
                    StudioHelp(report.manifest.playlists.joinToString(" · ", limit = 8) { it.name })
                    StudioHelp(
                        "Déjà présents · " +
                            report.present +
                            "\nAbsents · " +
                            report.missing +
                            "\nFormats non pris en charge · " +
                            report.incompatible
                    )
                    StudioHelp(
                        "À copier · " +
                            fileSize(report.bytes) +
                            "\nAvec la copie temporaire · " +
                            fileSize(report.peak) +
                            "\nDisponible · " +
                            fileSize(free),
                        report.peak > free,
                    )
                    if (report.peak > free)
                        StudioHelp("Espace insuffisant. Aucun fichier ne sera supprimé.", true)
                    else
                        StudioHelp(
                            "Les fichiers illisibles et les références absentes restent en attente. Si tu arrêtes, les copies déjà vérifiées sont conservées."
                        )
                }
            }
            if (report != null)
                items(report.manifest.media, key = { it.id }) { row ->
                    ItemText(
                        row.title,
                        report.status(row).label + " · " + fileSize(row.bytes),
                        Modifier.padding(vertical = 7.dp),
                    )
                }
        }
        if (report != null && source != null && !task.working)
            MainButton(
                "Importer dans Kava",
                Icons.Outlined.SaveAlt,
                report.peak <= free,
                Modifier.fillMaxWidth(),
            ) {
                task.run(
                    "Vérification de l’espace…",
                    "Import interrompu. Vérifie l’archive et l’espace disponible. Les copies vérifiées sont conservées.",
                ) {
                    val saved = model.app.importPortable(source, report, task::update)
                    model.message(
                        listOfNotNull(
                            if (saved.files > 0) countLabel(saved.files, "fichier ajouté", "fichiers ajoutés") else null,
                            if (saved.playlists > 0) countLabel(saved.playlists, "playlist créée", "playlists créées") else null,
                            if (saved.waiting > 0) "${saved.waiting} en attente" else null,
                        ).joinToString(" · ").ifEmpty { "Aucun nouveau fichier ni playlist à ajouter." }
                    )
                    close()
                }
            }
    }
}
