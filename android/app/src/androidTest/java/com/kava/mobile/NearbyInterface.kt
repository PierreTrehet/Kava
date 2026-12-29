package com.kava.mobile

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.os.Build
import android.os.Bundle
import android.os.SystemClock
import android.view.accessibility.AccessibilityNodeInfo
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.ViewRootForTest
import androidx.compose.ui.semantics.ScrollAxisRange
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.core.content.FileProvider
import androidx.lifecycle.ViewModelProvider
import androidx.media3.common.Player
import androidx.test.core.app.ActivityScenario
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import java.net.ConnectException
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * Opt-in companion of NearbyInteropTest. Exercise live streams before the first copy and
 * a synthetic catalogue after revocation, only in the isolated debug APK.
 */
internal class NearbyInterface(private val app: Kava) {
    private val automation = InstrumentationRegistry.getInstrumentation().uiAutomation

    private fun visit(
        node: AccessibilityNodeInfo, refresh: Boolean = false,
        accept: (AccessibilityNodeInfo) -> Boolean,
    ): AccessibilityNodeInfo? {
        // On older releases refresh only applies to this node instance.
        if (refresh && Build.VERSION.SDK_INT < 34 && !node.refresh()) return null
        if (accept(node)) return node
        repeat(node.childCount) { position ->
            val child = node.getChild(position) ?: return@repeat
            visit(child, refresh, accept)?.let { return it }
        }
        return null
    }

    private fun activeTree(refresh: Boolean): AccessibilityNodeInfo? {
        if (refresh && Build.VERSION.SDK_INT >= 34) automation.clearCache()
        return automation.rootInActiveWindow
    }

    private fun wait(label: String, accept: (AccessibilityNodeInfo) -> Boolean): AccessibilityNodeInfo {
        repeat(100) {
            // Compose can reuse a node for the list/grid toggle without invalidating
            // UiAutomation's cached content description. Read the current tree again.
            val refresh = it % 5 == 2
            val root = activeTree(refresh)
            if (root?.packageName == app.packageName) {
                visit(root, refresh) { it.isVisibleToUser && accept(it) }?.let { return it }
            }
            SystemClock.sleep(100)
        }
        if (BuildConfig.DEBUG && File(app.filesDir, ".kava-nearby-synthetic").isFile &&
            !app.nearby.ui.value.visible) runCatching { capture("missing-control") }
        error("Missing Android control in the lab: $label")
    }

    fun label(text: String) = wait(text) { it.text?.toString() == text || it.contentDescription?.toString() == text }

    private fun absent(vararg labels: String) {
        repeat(60) {
            val refresh = it % 5 == 2
            val root = activeTree(refresh)
            if (root?.packageName == app.packageName && visit(root, refresh) {
                    it.isVisibleToUser && (it.text?.toString() in labels || it.contentDescription?.toString() in labels)
                } == null) return
            SystemClock.sleep(80)
        }
        error("Unexpected control in the lab: ${labels.joinToString()}")
    }

    private fun grid(enabled: Boolean) {
        // Wait out keyboard and sheet transitions so that ACTION_CLICK uses the current grid.
        automation.waitForIdle(200, 5_000)
        val action = if (enabled) "Vue mosaïque" else "Vue liste"
        val after = if (enabled) "Vue liste" else "Vue mosaïque"
        tap(action)
        repeat(50) {
            if (app.options.value.grid == enabled) {
                label(after)
                return
            }
            SystemClock.sleep(100)
        }
        error("The library did not switch modes after pressing $action")
    }

    private fun ActivityScenario<MainActivity>.player(step: String, test: (Player) -> Boolean) {
        repeat(150) {
            var ready = false
            onActivity { activity ->
                val controller = ViewModelProvider(activity)[KavaModel::class.java].player
                if (controller != null) {
                    controller.playerError?.let { throw it }
                    ready = test(controller)
                }
            }
            if (ready) return
            SystemClock.sleep(100)
        }
        error("Player did not reach $step")
    }

    fun pcLink(scenario: ActivityScenario<MainActivity>, card: NearbyItem, play: Boolean) {
        tap("Bibliothèque")
        tap("PC uniquement")
        label(card.title)
        capture("phone-pc-link-grid")
        tap("Options de ${card.title}")
        label("Lien du PC · Lecture en ligne")
        absent("Modifier la fiche", "Conserver hors connexion", "Gérer les playlists")
        if (play) {
            scenario.onActivity { activity ->
                ViewModelProvider(activity)[KavaModel::class.java].player?.volume = 0f
            }
            tap("Lire maintenant")
            scenario.player("online page") {
                it.isPlaying && it.currentMediaItem?.mediaId == card.playbackId && it.currentPosition > 150
            }
            scenario.onActivity { activity ->
                val model = ViewModelProvider(activity)[KavaModel::class.java]
                model.player?.pause()
                val session = requireNotNull(app.streams.sessions[card.playbackId])
                check(session.media.fromPc && !session.retained && session.playlist == null)
            }
        }
        capture("phone-pc-link")
    }

    fun pcLinkRemoved(scenario: ActivityScenario<MainActivity>, card: NearbyItem) {
        scenario.player("revocation") { player ->
            (0 until player.mediaItemCount).none { player.getMediaItemAt(it).mediaId == card.playbackId }
                && card.playbackId !in app.streams.sessions.keys
        }
        absent(card.title)
        capture("phone-pc-link-removed")
    }

    suspend fun library(video: NearbyItem, audio: NearbyItem, device: NearbyDevice) {
        val nearby = app.nearby
        check(BuildConfig.DEBUG && File(app.filesDir, ".kava-nearby-synthetic").isFile)
        check(nearby.ui.value.device?.id == device.id && nearby.ui.value.hasLiveCatalog)
        check(app.catalog.allMedia().isEmpty())
        check(device.remember)
        val covers = listOf(video, audio)
        val images = covers.associateWith { card ->
            val bytes = checkNotNull(nearby.art(card)) { "Missing PC artwork for ${card.kind}" }
            val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
            check(bounds.outWidth >= 100 && bounds.outHeight >= 100)
            check(if (card.kind == Kind.AUDIO) bounds.outWidth == bounds.outHeight
                else bounds.outWidth > bounds.outHeight)
            bytes
        }
        // Each new JPEG is committed by an atomic rename. A second download
        // would change this inode, even if the bytes were identical.
        fun cacheFiles() = covers.associateWith { card ->
            val name = checkNotNull(card.artworkFile(device.artworkPeer))
            val file = File(app.cacheDir, "nearby-art-v1/$name")
            check(file.isFile)
            android.system.Os.stat(file.path).st_ino
        }
        val originalFiles = cacheFiles()
        val directory = File(app.cacheDir, "shared-clips").apply { mkdirs() }
        val file = File.createTempFile("phone-", ".wav", directory).apply { silentWav(24) }
        val phone = Media(
            title = "Morceau sur le téléphone", kind = Kind.AUDIO, seconds = 24, url = "",
            fileName = file.name, phase = Phase.READY, imported = true, hidden = true,
            uri = FileProvider.getUriForFile(app, app.packageName + ".clips", file).toString(),
            size = file.length(),
        )
        val options = app.options.value
        val status = app.updates.status.value
        val prefs = nearby.ui.value.local.prefs
        try {
            app.catalog.insert(listOf(phone))
            app.updates.status.value = status.copy(automatic = false)
            app.options.value = options.copy(grid = false)
            nearby.preferences(prefs.copy(reconnect = false)).join()
            nearby.select(NearbyPage.PC)
            ActivityScenario.launch(MainActivity::class.java).use { scenario ->
                label(audio.title)
                label("2 titres · 1 à recevoir")
                capture("pc-device")
                tap("Options de ${audio.title}")
                label("Lire depuis mon PC")
                absent("Copier sur ce téléphone", "Recevoir le fichier et le lien")
                nearby.close()
                tap("Bibliothèque")
                label("Sur ce téléphone")
                label(phone.title)
                label(video.title)
                label(audio.title)
                capture("library")
                tap("Sur ce téléphone")
                label("Résultats · 1")
                label(phone.title)
                absent(audio.title, video.title)
                tap("PC uniquement")
                label("Résultats · 2")
                absent(phone.title)
                tap("Audio")
                label("Résultats · 1")
                label(audio.title)
                absent(video.title)
                tap("Vidéos")
                label(video.title)
                absent(audio.title)
                tap("Tous médias")
                tap("Rechercher")
                query("ecoute windows")
                label("Résultats · 1")
                tap("Fermer la recherche")
                absent("Fermer la recherche")
                label("Résultats · 2")
                grid(true)
                capture("pc")
                tap("Options de ${audio.title}")
                label("Lecture depuis le PC · Sans copie")
                absent("Modifier la fiche", "Retirer la fiche", "Gérer les playlists", "Conserver hors connexion")
                capture("pc-menu")
                tap("Lire maintenant")
                scenario.player("PC audio") {
                    it.isPlaying && it.currentMediaItem?.mediaId == audio.playbackId && it.currentPosition > 150
                }
                tap("File de lecture")
                label("File de lecture · 1")
                absent("Enregistrer la file en playlist")
                tap("Fermer")
                tap("Réduire le lecteur")
                label("Fermer le lecteur")
                capture("mini-audio")
                tap("Fermer le lecteur")
                scenario.player("close audio") { it.mediaItemCount == 0 }
                check(nearby.media.value.isEmpty())
                grid(false)
                tap("Tout")
                label(phone.title)
                label(video.title)
                tap(phone.title)
                scenario.player("mixed queue") {
                    it.isPlaying && it.currentMediaItem?.mediaId == phone.id && it.mediaItemCount == 3
                }
                tap("Réduire le lecteur")
                label("Fermer le lecteur")
                tap("Suivant")
                scenario.player("PC video") {
                    if (!it.isPlaying || it.currentMediaItem?.mediaId != video.playbackId ||
                        !it.isCurrentMediaItemSeekable) false
                    else { it.seekTo(3_000); true }
                }
                scenario.player("seek") { it.currentPosition >= 3_150 && it.isPlaying }
                tap("Pause")
                label("Vidéo en cours · ${video.title}")
                capture("mini")
                tap("Vidéo en cours · ${video.title}")
                label("Depuis le PC")
                scenario.player("reopen paused") {
                    !it.playWhenReady && it.currentPosition >= 3_000 && it.mediaItemCount == 3
                }
                tap("File de lecture")
                label("File de lecture · 3")
                label("PC · Artiste")
                label("Enregistrer la file en playlist")
                tap("Fermer")
                tap("Réduire le lecteur")
                tap("PC uniquement")
                label("Résultats · 2")
                tap(audio.title)
                scenario.player("PC filter replaces the automatic mixed queue") {
                    it.isPlaying && it.currentMediaItem?.mediaId == audio.playbackId &&
                        it.mediaItemCount == 2 && it.getMediaItemAt(0).mediaId == video.playbackId
                }
                tap("Réduire le lecteur")
                tap("Tout")
                label(phone.title)
                label(video.title)
                tap(phone.title)
                scenario.player("back to phone") {
                    it.isPlaying && it.currentMediaItem?.mediaId == phone.id && it.mediaItemCount == 3
                }
                tap("Réduire le lecteur")
                tap("PC uniquement")
                label("Résultats · 2")
                nearby.choose(device).join()
                check(nearby.art(audio) == null && nearby.art(video) == null)
                check(originalFiles == cacheFiles())
                absent("PC uniquement", "Sur ce téléphone", audio.title, video.title)
                label(phone.title)
                scenario.player("offline local playback") {
                    it.isPlaying && it.currentMediaItem?.mediaId == phone.id && it.mediaItemCount == 1
                }
                check(nearby.media.value.isEmpty())
                capture("offline")
                tap("Fermer le lecteur")
                scenario.player("close phone") { it.mediaItemCount == 0 }
                check(app.catalog.allMedia().single().id == phone.id)
                check(nearby.ui.value.transfer == null && nearby.ui.value.local.receiving.isEmpty())
            }
        } finally {
            nearby.preferences(prefs).join()
            nearby.reconnect().join()
            app.memory.removed(setOf(phone.id), true)
            app.catalog.forget(phone.id)
            file.delete()
            app.updates.status.value = status
            app.options.value = options
        }
        check(nearby.ui.value.hasLiveCatalog)
        for (card in covers) {
            val fresh = checkNotNull(nearby.ui.value.catalog.items[card.id])
            check(images.getValue(card).contentEquals(nearby.art(fresh)))
        }
        check(originalFiles == cacheFiles()) { "PC covers were downloaded again on reconnect" }
        val folder = File(app.cacheDir, "nearby-art-v1")
        val shown = File(app.cacheDir, "shown-art/fixture/" + "c".repeat(64) + ".jpg")
        shown.parentFile?.mkdirs()
        shown.writeBytes(images.getValue(audio))
        val bytes = folder.listFiles().orEmpty().sumOf { it.length() } + shown.length()
        check(app.storageUsage(false).covers >= bytes)
        app.storageUsage(true)
        check(!shown.exists() && folder.listFiles().orEmpty().isEmpty())
        check(images.getValue(audio).contentEquals(nearby.art(audio)))
    }

    fun tap(text: String) {
        repeat(5) {
            var node = label(text)
            while (!node.isClickable) node = checkNotNull(node.parent)
            check(node.packageName == app.packageName)
            // A Compose transition may dispose the node between discovery and click.
            if (node.isEnabled && node.performAction(AccessibilityNodeInfo.ACTION_CLICK)) return
            SystemClock.sleep(100)
        }
        error("Cannot activate Android control in the lab: $text")
    }

    private fun query(input: String) {
        val field = wait("search") { it.isEditable }
        val args = Bundle().apply {
            putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, input)
        }
        check(field.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args))
    }

    fun capture(name: String) {
        SystemClock.sleep(350)
        check(automation.rootInActiveWindow?.packageName == app.packageName)
        check(app.nearby.ui.value.page != NearbyPage.DEVICE)
        val bitmap = checkNotNull(automation.takeScreenshot())
        try {
            File(app.filesDir, "nearby-$name.png").outputStream().use {
                check(bitmap.compress(Bitmap.CompressFormat.PNG, 100, it))
            }
        } finally { bitmap.recycle() }
    }

    // Accessibility text alone can include ellipsized words. Check the actual Compose
    // layout and scroll to the end without assuming a separate Android scroll parent.
    private fun narrowNotice(scenario: ActivityScenario<MainActivity>, message: String) {
        val ready = CountDownLatch(1)
        lateinit var view: ViewRootForTest
        scenario.onActivity { activity ->
            activity.setContent {
                view = LocalView.current as ViewRootForTest
                val large = Density(LocalDensity.current.density, 1.6f)
                CompositionLocalProvider(LocalDensity provides large) {
                    Box(Modifier.safeDrawingPadding().width(240.dp).onGloballyPositioned { ready.countDown() }) {
                        NearbyNotice(message, true) {}
                    }
                }
            }
        }
        check(ready.await(5, TimeUnit.SECONDS))
        label(message)
        lateinit var range: ScrollAxisRange
        scenario.onActivity {
            val nodes = mutableListOf<SemanticsNode>()
            fun collect(node: SemanticsNode) {
                nodes.add(node)
                node.children.forEach(::collect)
            }
            collect(view.semanticsOwner.unmergedRootSemanticsNode)
            val text = nodes.single { node ->
                node.config.getOrNull(SemanticsProperties.Text)?.singleOrNull()?.text == message
            }
            val layouts = mutableListOf<TextLayoutResult>()
            check(text.config[SemanticsActions.GetTextLayoutResult].action?.invoke(layouts) == true)
            val layout = layouts.single()
            check(!layout.hasVisualOverflow && layout.getLineEnd(layout.lineCount - 1) == message.length)
            val scroll = nodes.single { SemanticsProperties.VerticalScrollAxisRange in it.config }
            range = scroll.config[SemanticsProperties.VerticalScrollAxisRange]
            check(range.maxValue() > 0f && range.value() == 0f)
            check(scroll.config[SemanticsActions.ScrollBy].action?.invoke(0f, range.maxValue()) == true)
        }
        val deadline = SystemClock.uptimeMillis() + 5_000
        while (range.value() < range.maxValue() && SystemClock.uptimeMillis() < deadline) SystemClock.sleep(40)
        check(range.value() == range.maxValue())
        label("Masquer le message")
    }

    fun verify(catalog: NearbyCatalog, order: NearbyDifference, local: Media) {
        val nearby = app.nearby
        val before = nearby.ui.value
        val status = app.updates.status.value
        check(BuildConfig.DEBUG && File(app.filesDir, ".kava-nearby-synthetic").isFile)
        check(before.device == null && NearbyVault(app).load().isEmpty())
        val fake = NearbyDevice(
            "1".repeat(32), "PC de test", NearbyAddress("192.168.40.1", 48751),
            "2".repeat(64), "3".repeat(64), false,
        )
        val ids = listOf(catalog.shared.single { it.kind == Kind.VIDEO }.id,
            catalog.shared.first { !it.file && it.candidate != null }.id)
        val batch = NearbyBatch("4".repeat(32), "Sélection Chrome", "chrome", ids,
            emptyList(), null, "waiting", System.currentTimeMillis())
        try {
            app.updates.status.value = status.copy(automatic = false)
            nearby.ui.value = NearbyUi(
                visible = true, page = NearbyPage.PC, connected = false,
                devices = listOf(fake), device = fake, issues = listOf(order),
                catalog = catalog.copy(batches = listOf(batch)),
            )
            ActivityScenario.launch(MainActivity::class.java).use { scenario ->
                label("5000 titres")
                capture("catalog")
                query("archive 4995")
                label("Archive 4995")
                tap("Tout cocher")
                label("Fichiers")
                capture("filtered")
                query("")
                tap("Sur ce téléphone")
                label("Seulement sur ce téléphone")
                capture("local")
                nearby.select(NearbyPage.RECEIVE)
                tap("Voir les titres")
                label("Les deux")
                tap("Fichiers")
                label("1 sur 2 avec ce choix")
                tap("Liens")
                label("Liens publics uniquement")
                tap("Les deux")
                capture("batch")
                nearby.select(NearbyPage.SYNC)
                tap("Comparer les 3 places différentes")
                label("Différences d’ordre")
                capture("order")
                tap("Fermer")
                nearby.open(listOf(local))
                tap("Liens")
                tap("Proposer")
                label("Envoyer à PC de test ?")
                capture("sending")
                tap("Annuler")
                val failure = runCatching {
                    nearbyPairRequest(NearbyAddress("172.22.208.1", 48751), true) { throw ConnectException() }
                }.exceptionOrNull()
                check(failure is NearbyProblem)
                val message = requireNotNull(failure.message)
                nearby.ui.value = NearbyUi(visible = true, error = message)
                label(message)
                tap("Masquer le message")
                label("Associer mon PC")
                check(nearby.ui.value.error.isEmpty())
                nearby.close()
                narrowNotice(scenario, message)
            }
        } finally {
            nearby.ui.value = before
            app.updates.status.value = status
        }
    }
}
