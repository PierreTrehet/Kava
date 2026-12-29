@file:OptIn(
    androidx.compose.material3.ExperimentalMaterial3Api::class,
    androidx.compose.ui.text.ExperimentalTextApi::class,
)

package com.kava.mobile

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.*
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import coil.compose.AsyncImage
import coil.request.CachePolicy
import coil.request.ImageRequest
import java.io.File

val Paper = Color(0xfffbf5eb)
val Sheet = Color(0xfffffdf7)
val Ink = Color(0xff092e24)
val Muted = Color(0xff4e645a)
val Green = Color(0xff125b32)
val Forest = Color(0xff0d341a)
val Gold = Color(0xffffcd45)
val Soft = Color(0xffe9efdd)
val Rule = Color(0xffdcd9c9)
val Danger = Color(0xffa6371d)
val Cream = Color(0xfffffaf0)
val Round = RoundedCornerShape(16.dp)
val Pill = RoundedCornerShape(32.dp)
private val Manrope =
    FontFamily(
        listOf(400, 500, 600, 700, 800).map {
            Font(
                R.font.manrope,
                FontWeight(it),
                variationSettings = FontVariation.Settings(FontVariation.weight(it)),
            )
        }
    )

fun type(size: Int = 14, weight: Int = 500) =
    TextStyle(
        fontFamily = Manrope,
        fontSize = size.sp,
        fontWeight = FontWeight(weight),
        lineHeight = (size + if (size > 16) 6 else 5).sp,
        letterSpacing = (if (size > 16) -0.5 else -0.1).sp,
    )

private val fonts =
    Typography(
        headlineSmall = type(23, 800),
        titleLarge = type(21, 800),
        titleMedium = type(17, 800),
        titleSmall = type(15, 700),
        bodyLarge = type(16),
        bodyMedium = type(14),
        bodySmall = type(12),
        labelLarge = type(14, 750),
        labelMedium = type(13, 700),
        labelSmall = type(11, 700),
    )
private val palette =
    lightColorScheme(
        primary = Green,
        onPrimary = Cream,
        primaryContainer = Soft,
        onPrimaryContainer = Forest,
        secondary = Forest,
        onSecondary = Cream,
        secondaryContainer = Gold,
        onSecondaryContainer = Ink,
        error = Danger,
        background = Paper,
        onBackground = Ink,
        surface = Sheet,
        onSurface = Ink,
        surfaceVariant = Soft,
        onSurfaceVariant = Muted,
        outline = Color(0xffb6beac),
        outlineVariant = Rule,
        surfaceContainer = Sheet,
        surfaceContainerLow = Sheet,
        surfaceContainerHigh = Sheet,
        surfaceTint = Color.Transparent,
    )

@Composable
fun KavaTheme(content: @Composable () -> Unit) {
    MaterialTheme(colorScheme = palette, typography = fonts) {
        CompositionLocalProvider(LocalContentColor provides Ink, content = content)
    }
}

// Width available for labels after accounting for the user's text size.
@Composable
fun labelWidth() =
    with(LocalDensity.current) {
        LocalWindowInfo.current.containerSize.width.toDp() / fontScale.coerceAtLeast(1f)
    }

@Composable
fun Header(
    title: String,
    back: (() -> Unit)? = null,
    actions: @Composable RowScope.() -> Unit = {},
    below: @Composable ColumnScope.() -> Unit = {},
) {
    val landscape =
        with(LocalDensity.current) { LocalWindowInfo.current.containerSize.height.toDp() < 480.dp }
    Box(Modifier.fillMaxWidth().background(Forest)) {
        Box(Modifier.matchParentSize().clip(RoundedCornerShape(0.dp))) {
            Box(Modifier.align(Alignment.TopEnd).width(232.dp).fillMaxHeight()) {
                Image(
                    painterResource(R.drawable.hibiscus),
                    null,
                    contentScale = ContentScale.Crop,
                    alignment = Alignment.Center,
                    modifier = Modifier.matchParentSize().offset(x = 28.dp),
                )
                Box(
                    Modifier.matchParentSize()
                        .background(
                            Brush.horizontalGradient(
                                0f to Forest,
                                0.17f to Forest,
                                0.66f to Forest.copy(alpha = .30f),
                                1f to Forest.copy(alpha = .13f),
                            )
                        )
                )
                Box(
                    Modifier.matchParentSize()
                        .background(
                            Brush.verticalGradient(0f to Forest, .28f to Forest.copy(alpha = 0f))
                        )
                )
            }
        }
        Column(
            Modifier.fillMaxWidth()
                .padding(
                    start = 18.dp,
                    end = 18.dp,
                    top = if (landscape) 0.dp else 6.dp,
                    bottom = if (landscape) 8.dp else 17.dp,
                )
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                modifier = Modifier.fillMaxWidth(),
            ) {
                if (back != null)
                    ActionIcon(
                        Icons.AutoMirrored.Outlined.ArrowBack,
                        "Retour",
                        Cream,
                        onClick = back,
                    )
                if (landscape) {
                    Image(painterResource(R.drawable.kava_leaf), "Kava", Modifier.size(30.dp))
                    Spacer(Modifier.width(10.dp))
                    Text(
                        title,
                        Modifier.weight(1f),
                        color = Cream,
                        style = type(20, 800),
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                } else {
                    Image(
                        painterResource(R.drawable.kava_wordmark),
                        "Kava",
                        modifier =
                            Modifier.offset(if (back == null) (-7).dp else 0.dp)
                                .width(108.dp)
                                .height(48.dp),
                    )
                    Spacer(Modifier.weight(1f))
                }
                CompositionLocalProvider(LocalContentColor provides Cream) { actions() }
            }
            if (!landscape) {
                Text(
                    title,
                    style = type(26, 800),
                    color = Cream,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.padding(top = 8.dp),
                )
            }
            below()
        }
    }
}

@Composable
fun HeaderAction(icon: ImageVector, description: String, onClick: () -> Unit) {
    IconButton(
        onClick,
        modifier =
            Modifier.padding(start = 6.dp)
                .background(Forest.copy(alpha = .85f), CircleShape)
                .border(1.dp, Cream.copy(alpha = .4f), CircleShape),
    ) {
        Icon(icon, description, Modifier.size(22.dp), tint = Cream)
    }
}

@Composable
fun ActionIcon(
    icon: ImageVector,
    description: String,
    tint: Color = Green,
    enabled: Boolean = true,
    onClick: () -> Unit,
) {
    IconButton(onClick = onClick, enabled = enabled) {
        Icon(icon, description, Modifier.size(23.dp), tint = if (enabled) tint else tint.copy(.33f))
    }
}

@Composable
fun MainButton(
    label: String,
    icon: ImageVector? = null,
    enabled: Boolean = true,
    modifier: Modifier = Modifier,
    color: Color = Green,
    onClick: () -> Unit,
) {
    Button(
        onClick,
        enabled = enabled,
        shape = Pill,
        modifier = modifier.heightIn(min = 48.dp),
        contentPadding = PaddingValues(horizontal = 18.dp, vertical = 10.dp),
        colors =
            ButtonDefaults.buttonColors(
                containerColor = color,
                contentColor = if (color == Gold) Ink else Cream,
            ),
    ) {
        if (icon != null) {
            Icon(icon, null, Modifier.size(20.dp))
            Spacer(Modifier.width(8.dp))
        }
        Text(label, style = type(14, 800), textAlign = TextAlign.Center)
    }
}

@Composable
fun TextAction(
    label: String,
    icon: ImageVector? = null,
    color: Color = Green,
    onClick: () -> Unit,
) {
    TextButton(
        onClick,
        colors = ButtonDefaults.textButtonColors(contentColor = color),
        contentPadding = PaddingValues(horizontal = 9.dp, vertical = 6.dp),
    ) {
        if (icon != null) {
            Icon(icon, null, Modifier.size(18.dp))
            Spacer(Modifier.width(6.dp))
        }
        Text(label, style = type(13, 750))
    }
}

@Composable
fun PillChoice(text: String, selected: Boolean, icon: ImageVector? = null, onClick: () -> Unit) {
    FilterChip(
        selected,
        onClick,
        label = { Text(text, style = type(13, 750), maxLines = 1) },
        leadingIcon =
            if (icon == null) null
            else {
                { Icon(icon, null, Modifier.size(17.dp)) }
            },
        shape = Pill,
        border =
            FilterChipDefaults.filterChipBorder(true, selected, borderColor = Color(0xffbcc6b4)),
        colors =
            FilterChipDefaults.filterChipColors(
                containerColor = Sheet,
                labelColor = Ink,
                iconColor = Green,
                selectedContainerColor = Green,
                selectedLabelColor = Cream,
                selectedLeadingIconColor = Gold,
            ),
        modifier = Modifier.heightIn(min = 44.dp),
    )
}

@Composable
fun Chips(modifier: Modifier = Modifier, content: @Composable RowScope.() -> Unit) {
    Row(
        modifier.horizontalScroll(rememberScrollState()),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically,
        content = content,
    )
}

@Composable
fun SectionTitle(
    title: String,
    modifier: Modifier = Modifier,
    actions: @Composable RowScope.() -> Unit = {},
) {
    Row(
        modifier.fillMaxWidth().heightIn(min = 48.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            title,
            style = type(18, 800),
            color = Ink,
            modifier = Modifier.weight(1f),
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
        )
        actions()
    }
}

@Composable
fun Hint(
    title: String,
    description: String,
    icon: ImageVector,
    action: @Composable () -> Unit = {},
) {
    Column(
        Modifier.fillMaxWidth().padding(horizontal = 25.dp, vertical = 32.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Box(
            Modifier.size(70.dp).background(Soft, CircleShape),
            contentAlignment = Alignment.Center,
        ) {
            Icon(icon, null, Modifier.size(34.dp), Green)
        }
        Text(title, style = type(18, 800), color = Ink, textAlign = TextAlign.Center)
        Text(
            description,
            style = type(14),
            color = Muted,
            textAlign = TextAlign.Center,
            modifier = Modifier.widthIn(max = 298.dp),
        )
        action()
    }
}

@Composable
internal fun NearbyPoster(nearby: Nearby, playbackId: String, modifier: Modifier, forPlayback: Boolean = true) {
    val ui by nearby.ui.collectAsStateWithLifecycle()
    val peer = ui.device?.artworkPeer ?: return
    val card = ui.posterCard(playbackId, forPlayback) ?: return
    // A changed cover does not change playbackId. Any cache access goes through
    // Nearby so the screen cannot restore pixels without a fresh live grant.
    key(peer, playbackId, card.artworkKey, forPlayback) {
        val bytes by produceState<ByteArray?>(null) { value = nearby.art(card, forPlayback) }
        val cover = bytes
        if (cover != null) {
            val context = LocalContext.current
            val request = remember(cover, context) {
                ImageRequest.Builder(context).data(cover)
                    .diskCachePolicy(CachePolicy.DISABLED)
                    .memoryCachePolicy(CachePolicy.DISABLED)
                    .networkCachePolicy(CachePolicy.DISABLED)
                    .build()
            }
            AsyncImage(request, null, modifier = modifier, contentScale = ContentScale.Crop)
        }
    }
}

@Composable
fun Art(media: Media?, modifier: Modifier, source: String = "", kind: Kind = Kind.VIDEO) {
    val app = LocalContext.current.applicationContext as Kava
    val url = media?.thumbnail ?: source
    val chosen = media?.customCover?.takeIf { it.startsWith("content://") }
    val video = (media?.kind ?: kind) == Kind.VIDEO
    val local by
        produceState<File?>(null, media?.id, media?.uri, media?.size) {
            value = null
            if (media != null && media.availableLocally)
                value = app.files.localArt(media, waitForNetwork = true)
        }
    Box(
        modifier
            .clip(RoundedCornerShape(12.dp))
            .background(if (video) Color(0xffdbe9d4) else Color(0xfff7e7b1)),
        contentAlignment = Alignment.Center,
    ) {
        Icon(
            if (video) Icons.Outlined.Movie else Icons.Outlined.MusicNote,
            null,
            Modifier.size(28.dp),
            Green,
        )
        if (media?.fromPc == true) NearbyPoster(app.nearby, media.id, Modifier.matchParentSize())
        else if (chosen != null || local != null || url.isNotEmpty())
            AsyncImage(
                model = chosen ?: local ?: url,
                onSuccess = { image ->
                    if (media != null && media.availableLocally && (chosen != null || local == null)) {
                        (image.result.drawable as? android.graphics.drawable.BitmapDrawable)?.let {
                            app.files.rememberShownArtwork(media, it.bitmap)
                        }
                    }
                },
                contentDescription = null,
                contentScale = ContentScale.Crop,
                modifier = Modifier.matchParentSize(),
            )
    }
}

@Composable
fun ItemText(title: String, detail: String, modifier: Modifier = Modifier, dark: Boolean = false) {
    Column(modifier, verticalArrangement = Arrangement.spacedBy(3.dp)) {
        Text(
            title,
            style = type(15, 800),
            color = if (dark) Cream else Ink,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
        )
        if (detail.isNotBlank())
            Text(
                detail,
                style = type(12, 600),
                color = if (dark) Color(0xffc5ddca) else Muted,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
    }
}

@Composable
fun KavaSheet(onDismiss: () -> Unit, content: @Composable ColumnScope.() -> Unit) {
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = Sheet,
        contentColor = Ink,
        shape = RoundedCornerShape(topStart = 26.dp, topEnd = 26.dp),
        dragHandle = {
            Box(Modifier.padding(vertical = 12.dp).size(38.dp, 4.dp).background(Rule, Pill))
        },
    ) {
        Column(
            Modifier.fillMaxWidth()
                .padding(start = 20.dp, end = 20.dp, bottom = 14.dp)
                .imePadding(),
            content = content,
        )
    }
}

@Composable
fun SheetAction(
    icon: ImageVector,
    text: String,
    detail: String = "",
    color: Color = Green,
    onClick: () -> Unit,
) {
    Row(
        Modifier.fillMaxWidth()
            .heightIn(min = 54.dp)
            .clip(Round)
            .clickable(onClick = onClick)
            .padding(horizontal = 6.dp, vertical = 9.dp),
        horizontalArrangement = Arrangement.spacedBy(15.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(icon, null, Modifier.size(23.dp), tint = color)
        Column(Modifier.weight(1f)) {
            Text(text, style = type(15, 700), color = if (color == Danger) Danger else Ink)
            if (detail.isNotBlank()) Text(detail, style = type(13), color = Muted)
        }
    }
}

@Composable
fun NameDialog(
    title: String,
    value: String,
    placeholder: String,
    onDismiss: () -> Unit,
    allowEmpty: Boolean = false,
    onConfirm: (String) -> Unit,
) {
    var text by remember(value) { mutableStateOf(value) }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(title) },
        text = {
            OutlinedTextField(
                text,
                { text = it.take(80) },
                singleLine = true,
                shape = Round,
                placeholder = { Text(placeholder) },
                modifier = Modifier.fillMaxWidth(),
            )
        },
        confirmButton = {
            MainButton("Enregistrer", enabled = allowEmpty || text.isNotBlank()) {
                onConfirm(text.trim())
            }
        },
        dismissButton = { TextAction("Annuler", onClick = onDismiss) },
    )
}

@Composable
fun Confirm(
    title: String,
    text: String,
    confirm: String,
    onDismiss: () -> Unit,
    onConfirm: () -> Unit,
) {
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(title) },
        text = { Text(text, Modifier.verticalScroll(rememberScrollState())) },
        confirmButton = { MainButton(confirm, color = Danger, onClick = onConfirm) },
        dismissButton = { TextAction("Annuler", onClick = onDismiss) },
    )
}
