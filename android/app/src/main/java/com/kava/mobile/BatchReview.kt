package com.kava.mobile

import android.content.Context
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

internal suspend fun readLocalText(context: Context, uri: Uri, limit: Int): String =
    withContext(Dispatchers.IO) {
        if (uri.scheme != "content") throw KavaError("Sélectionne un document du téléphone.")
        val input =
            context.contentResolver.openInputStream(uri)
                ?: throw KavaError("Document inaccessible.")
        input.bufferedReader(Charsets.UTF_8).use { reader ->
            val value = StringBuilder()
            val buffer = CharArray(8192)
            while (true) {
                val read = reader.read(buffer)
                if (read < 0) break
                if (value.length + read > limit)
                    throw KavaError("Document trop long. Sépare-le en plusieurs fichiers.")
                value.append(buffer, 0, read)
            }
            value.toString().removePrefix("\uFEFF")
        }
    }

internal suspend fun writeLocalText(context: Context, uri: Uri, text: String) =
    withContext(Dispatchers.IO) {
        require(uri.scheme == "content")
        val output =
            context.contentResolver.openOutputStream(uri, "wt")
                ?: throw KavaError("Écriture impossible.")
        output.bufferedWriter(Charsets.UTF_8).use { it.write(text) }
    }

@Composable
fun BatchDialog(model: KavaModel, initial: String) {
    var input by remember(initial) { mutableStateOf(initial) }
    val review = remember(input) { reviewBatch(input) }
    val group = review.groups.firstOrNull().orEmpty()
    val later = review.valid.drop(group.size)
    val scope = rememberCoroutineScope()
    var running by remember { mutableStateOf<Job?>(null) }
    var problems by remember(input) { mutableStateOf<Map<Int, String>>(emptyMap()) }
    var analyzed by remember(input) { mutableStateOf<Map<String, Candidate>>(emptyMap()) }
    var excluded by remember(input) { mutableStateOf<Set<Int>>(emptySet()) }
    var details by remember(input) { mutableStateOf(false) }
    val picked = group.filter { it.number !in excluded }
    val load =
        rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
            if (uri != null) model.action { input = readLocalText(model.app, uri, 512 * 1024) }
        }
    val save =
        rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("text/plain")) {
            uri ->
            if (uri != null)
                model.action {
                    writeLocalText(model.app, uri, review.report(problems))
                    model.message("Bilan enregistré sans les adresses.")
                }
        }
    fun close() {
        running?.cancel()
        model.batch = null
    }
    KavaSheet(::close) {
        SectionTitle("Plusieurs liens") {
            ActionIcon(
                Icons.Outlined.FileOpen,
                "Importer un fichier texte",
                enabled = running == null,
            ) {
                load.launch(arrayOf("text/plain", "text/*"))
            }
            ActionIcon(Icons.Outlined.Close, "Fermer", onClick = ::close)
        }
        LazyColumn(
            Modifier.weight(1f, fill = false),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            item {
                Text(
                    "Un lien par ligne. Vérifie et confirme chaque groupe de 50 titres séparément.",
                    style = type(14),
                    color = Muted,
                )
                OutlinedTextField(
                    input,
                    { input = it },
                    enabled = running == null,
                    modifier = Modifier.fillMaxWidth().padding(vertical = 8.dp),
                    minLines = 3,
                    maxLines = 6,
                    placeholder = { Text("https://…") },
                    shape = Round,
                    textStyle = type(14),
                )
                Text(
                    countLabel(review.valid.size, "lien valide", "liens valides") +
                        " · " +
                        countLabel(review.duplicates.size, "doublon") +
                        " · " +
                        review.invalid.size +
                        " invalides",
                    style = type(13, 650),
                    color = Green,
                )
                if (review.invalid.isNotEmpty())
                    Text(
                        "Lignes invalides · " + review.invalid.joinToString(),
                        style = type(13),
                        color = Danger,
                        maxLines = 4,
                        overflow = TextOverflow.Ellipsis,
                    )
                if (review.duplicates.isNotEmpty())
                    Text(
                        "Lignes répétées · " + review.duplicates.joinToString(),
                        style = type(13),
                        color = Muted,
                        maxLines = 4,
                        overflow = TextOverflow.Ellipsis,
                    )
                if (group.isNotEmpty()) {
                    SectionTitle("Groupe de " + group.size) {
                        TextAction(if (details) "Réduire" else "Vérifier") { details = !details }
                    }
                    if (later.isNotEmpty())
                        Text(
                            countLabel(later.size, "lien à suivre", "liens à suivre") +
                                " après ce groupe.",
                            style = type(13),
                            color = Muted,
                        )
                    if (running != null) {
                        LinearProgressIndicator(Modifier.fillMaxWidth())
                        TextAction("Interrompre l’analyse") { running?.cancel() }
                    } else
                        TextAction("Analyser le groupe", Icons.Outlined.Search) {
                            details = true
                            running =
                                scope.launch {
                                    try {
                                        for (row in group) {
                                            if (row.url in analyzed) continue
                                            try {
                                                val result = model.app.engine.analyze(row.url)
                                                if (result.playlist || result.items.size != 1)
                                                    throw KavaError(
                                                        "Collection à ouvrir séparément."
                                                    )
                                                analyzed =
                                                    analyzed + (row.url to result.items.single())
                                                if (row.number in problems)
                                                    excluded = excluded - row.number
                                                problems = problems - row.number
                                            } catch (e: CancellationException) {
                                                throw e
                                            } catch (e: Exception) {
                                                problems =
                                                    problems + (row.number to e.userMessage())
                                                excluded = excluded + row.number
                                            }
                                        }
                                    } finally {
                                        running = null
                                    }
                                }
                        }
                    if (analyzed.isNotEmpty() || problems.isNotEmpty())
                        Text(
                            analyzed.size.toString() + " reconnus · " + problems.size + " à revoir",
                            style = type(13),
                            color = if (problems.isEmpty()) Green else Danger,
                        )
                }
                if (
                    problems.isNotEmpty() ||
                        review.duplicates.isNotEmpty() ||
                        review.invalid.isNotEmpty()
                )
                    TextAction("Exporter les erreurs sans les liens", Icons.Outlined.SaveAlt) {
                        save.launch("Kava-bilan.txt")
                    }
            }
            if (details)
                items(group, key = { it.number }) { row ->
                    val error = problems[row.number]
                    val active = row.number !in excluded
                    SheetAction(
                        if (active) Icons.Outlined.CheckBox
                        else Icons.Outlined.CheckBoxOutlineBlank,
                        row.number.toString() +
                            " · " +
                            (analyzed[row.url]?.title ?: Links.source(row.url)),
                        error ?: if (row.url in analyzed) "Reconnu" else "Non analysé",
                        if (error != null) Danger else Green,
                    ) {
                        if (running == null)
                            excluded = if (active) excluded + row.number else excluded - row.number
                    }
                }
        }
        Text(
            countLabel(picked.size, "titre sélectionné", "titres sélectionnés"),
            Modifier.semantics { liveRegion = LiveRegionMode.Polite }.padding(vertical = 8.dp),
            style = type(14, 700),
            color = Ink,
        )
        MainButton(
            "Choisir le format",
            enabled = picked.isNotEmpty() && running == null,
            modifier = Modifier.fillMaxWidth(),
        ) {
            model.confirmBatch(
                picked.joinToString("\n") { it.url },
                later.takeIf { it.isNotEmpty() }?.joinToString("\n") { it.url },
                analyzed,
            )
        }
    }
}
