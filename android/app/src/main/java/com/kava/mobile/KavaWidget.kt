package com.kava.mobile

import android.app.Activity
import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.widget.RemoteViews
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.core.content.edit
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*

internal const val OPEN_WIDGET = "com.kava.mobile.OPEN_WIDGET"

internal enum class WidgetAction {
    PLAY,
    LIST,
    PASTE,
}

/** Non-exported bridge. Only immutable home-screen PendingIntents can set an action. */
class WidgetLaunchActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val selected = WidgetAction.entries.find { it.name == intent.action }
        if (selected != null) {
            (application as Kava).home.pending = selected
            startActivity(
                Intent(this, MainActivity::class.java)
                    .setAction(OPEN_WIDGET)
                    .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
            )
        }
        finish()
    }
}

class KavaWidget : AppWidgetProvider() {
    override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
        val result = goAsync()
        val app = context.applicationContext as Kava
        app.scope.launch(Dispatchers.IO) {
            try {
                withTimeoutOrNull(7000) { app.home.render() }
            } finally {
                result.finish()
            }
        }
    }
}

internal class WidgetHome(private val app: Kava) {
    private val prefs = app.getSharedPreferences("home-widget", Context.MODE_PRIVATE)
    val selected = MutableStateFlow(prefs.getString("list", "").orEmpty())
    val privateLabel = MutableStateFlow(prefs.getBoolean("hidden", false))
    var pending: WidgetAction? = null

    fun configure(id: String, hidden: Boolean) {
        prefs.edit {
            putString("list", id)
            putBoolean("hidden", hidden)
        }
        selected.value = id
        privateLabel.value = hidden
    }

    fun start() {
        app.scope.launch(Dispatchers.IO) {
            combine(
                    app.memory.last.map { it.currentId }.distinctUntilChanged(),
                    app.discreet,
                    selected,
                    privateLabel,
                    app.database.invalidationTracker.createFlow("playlists"),
                ) { _, _, _, _, _ ->
                    Unit
                }
                .collectLatest {
                    try {
                        render()
                    } catch (cancel: CancellationException) {
                        throw cancel
                    } catch (_: Exception) {
                        /* An unavailable launcher must not interrupt playback. */
                    }
                }
        }
    }

    private fun command(action: WidgetAction): PendingIntent {
        val intent = Intent(app, WidgetLaunchActivity::class.java).setAction(action.name)
        return PendingIntent.getActivity(
            app,
            200 + action.ordinal,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
    }

    suspend fun render() {
        val manager = AppWidgetManager.getInstance(app) ?: return
        val ids = manager.getAppWidgetIds(ComponentName(app, KavaWidget::class.java))
        if (ids.isEmpty()) return
        val current =
            app.memory.last.value.currentId.takeIf { it.isNotEmpty() }?.let { app.catalog.get(it) }
        val labels =
            homeLabels(
                current?.withReadableTags(),
                app.catalog.allPlaylists(),
                selected.value,
                app.discreet.value || privateLabel.value,
            )
        // Persist the initial choice so deleting it cannot silently select a different playlist.
        if (selected.value.isBlank() && labels.selected != null)
            configure(labels.selected, privateLabel.value)
        val views =
            RemoteViews(app.packageName, R.layout.kava_widget).apply {
                setTextViewText(R.id.home_title, labels.title)
                setTextViewText(R.id.home_list_name, labels.playlist)
                setContentDescription(R.id.home_list, labels.playlist)
                setOnClickPendingIntent(R.id.home_play, command(WidgetAction.PLAY))
                setOnClickPendingIntent(R.id.home_title, command(WidgetAction.PLAY))
                setOnClickPendingIntent(R.id.home_list_name, command(WidgetAction.LIST))
                setOnClickPendingIntent(R.id.home_list, command(WidgetAction.LIST))
                setOnClickPendingIntent(R.id.home_paste, command(WidgetAction.PASTE))
            }
        manager.updateAppWidget(ids, views)
    }
}

@Composable
internal fun WidgetSheet(model: KavaModel, close: () -> Unit) {
    val home = model.app.home
    val current by home.selected.collectAsStateWithLifecycle()
    val hidden by home.privateLabel.collectAsStateWithLifecycle()
    val lists by model.playlists.collectAsStateWithLifecycle()
    val pinned = lists.filter { it.pinned }
    StudioSheet("Widget Kava", close) {
        LazyColumn(Modifier.weight(1f, false)) {
            item {
                StudioHelp(
                    "Ajoute Kava depuis le menu Widgets de l’écran d’accueil. Le bouton de lecture reprend la dernière session. Seul le bouton Coller demande le contenu du presse-papiers."
                )
                OptionSwitch(
                    "Toujours masquer les titres",
                    hidden,
                    "Le mode discret les masque aussi pendant la session en cours.",
                ) {
                    home.configure(current, it)
                }
                SectionTitle("Playlist épinglée")
                if (pinned.isEmpty())
                    SheetAction(
                        Icons.Outlined.PushPin,
                        "Épingler une playlist",
                        "Ouvre le menu d’une playlist pour l’épingler en haut.",
                    ) {
                        close()
                        model.page = Page.PLAYLISTS
                        model.selectedPlaylist = null
                    }
            }
            items(pinned, key = { it.id }) { list ->
                SheetAction(
                    if (list.id == current) Icons.Outlined.CheckCircle
                    else Icons.Outlined.RadioButtonUnchecked,
                    list.name,
                    if (list.id == current) "Affichée sur le widget" else "",
                ) {
                    home.configure(list.id, hidden)
                }
            }
        }
    }
}
