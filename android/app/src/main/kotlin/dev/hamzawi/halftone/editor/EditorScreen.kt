package dev.hamzawi.halftone.editor

import androidx.compose.runtime.mutableIntStateOf
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.annotation.DrawableRes
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.ListItem
import androidx.compose.material3.ListItemDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import dev.hamzawi.halftone.R
import dev.hamzawi.halftone.Symbol
import dev.hamzawi.halftone.SymbolButton
import dev.hamzawi.halftone.canvas.CanvasView
import dev.hamzawi.halftone.canvas.Insets
import dev.hamzawi.halftone.core.AdjustType
import dev.hamzawi.halftone.core.Doc
import dev.hamzawi.halftone.core.FilterType
import dev.hamzawi.halftone.core.flatten
import dev.hamzawi.halftone.core.flip
import dev.hamzawi.halftone.core.mergeVisible
import dev.hamzawi.halftone.core.rotate
import dev.hamzawi.halftone.core.trim
import kotlinx.coroutines.delay

/** The bars let a little of the picture through. */
private const val BAR = 0.92f

@Composable
fun EditorScreen(m: EditorModel, close: () -> Unit) {
    val bar = MaterialTheme.colorScheme.surfaceContainer.copy(alpha = BAR)
    BoxWithConstraints(Modifier.fillMaxSize().background(Color(0xFF121212))) {
        // in landscape on a phone there's no height to spare, so panels go beside the picture
        val beside = maxHeight < 480.dp && maxWidth > maxHeight && (m.session != null || m.showLayers)
        var top by remember { mutableIntStateOf(0) }
        var bottom by remember { mutableIntStateOf(0) }
        var side by remember { mutableIntStateOf(0) }
        val insets = Insets(top = top, right = if (beside) side else 0, bottom = if (beside) 0 else bottom)
        val whole = maxHeight
        val limit = whole * 0.45f

        AndroidView({ c -> CanvasView(c, m).also { m.canvas = it } }, Modifier.fillMaxSize(), onRelease = { if (m.canvas === it) m.canvas = null }) { it.insets = insets }

        Surface(Modifier.fillMaxWidth().onSizeChanged { top = it.height }, color = bar) {
            Box(Modifier.windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Top + WindowInsetsSides.Horizontal))) { if (m.session == null) MainBar(m, close) else SessionBar(m) }
        }
        val shape = MaterialTheme.shapes.extraLarge
        @Composable fun panel(modifier: Modifier, content: @Composable () -> Unit) = Surface(modifier, shape, bar) { content() }
        if (beside) Box(Modifier.align(Alignment.BottomEnd).onSizeChanged { side = it.width }.windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.End + WindowInsetsSides.Bottom)).padding(top = 72.dp, end = 8.dp, bottom = 8.dp)) {
            panel(Modifier.widthIn(max = 340.dp)) { Panels(m, whole) }
        } else Box(Modifier.align(Alignment.BottomCenter).onSizeChanged { bottom = it.height }.windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Bottom + WindowInsetsSides.Horizontal)).padding(8.dp)) {
            if (m.session == null && !m.showLayers) panel(Modifier.widthIn(max = 420.dp)) { ToolStrip(m) } else panel(Modifier.widthIn(max = 640.dp).fillMaxWidth()) { Panels(m, limit) }
        }

        AnimatedVisibility(m.toast != null, Modifier.align(Alignment.TopCenter).windowInsetsPadding(WindowInsets.safeDrawing).padding(top = 72.dp, start = 24.dp, end = 24.dp), fadeIn(), fadeOut()) {
            // keeps its words while it fades out
            var words by remember { mutableStateOf("") }
            m.toast?.let { words = it }
            Surface(Modifier.semantics { liveRegion = LiveRegionMode.Polite }, MaterialTheme.shapes.large, MaterialTheme.colorScheme.inverseSurface) { Text(words, Modifier.padding(16.dp, 10.dp), textAlign = TextAlign.Center) }
        }
        when (m.sheet) {
            Sheet.ADJUST -> AdjustSheet(m)
            Sheet.FILTERS -> FilterSheet(m)
            Sheet.EXPORT -> ExportSheet(m)
            Sheet.IMAGE_SIZE -> ImageSizeDialog(m)
            null -> {}
        }
        if (m.busy) Busy()
    }
    BackHandler { if (m.busy) Unit else if (m.session != null) m.finish(apply = false) else if (m.showLayers) m.showLayers = false else close() }
}

/** Keeps touches away while the document is being changed, and says so when it takes more than a moment. */
@Composable
private fun Busy() {
    var slow by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) { delay(300); slow = true }
    Box(Modifier.fillMaxSize().pointerInput(Unit) { awaitPointerEventScope { while (true) awaitPointerEvent().changes.forEach { it.consume() } } }, Alignment.Center) {
        if (slow) Surface(shape = MaterialTheme.shapes.extraLarge, color = MaterialTheme.colorScheme.surfaceContainerHigh) { CircularProgressIndicator(Modifier.padding(24.dp)) }
    }
}

@Composable
private fun MainBar(m: EditorModel, close: () -> Unit) {
    val place = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { u -> u?.let(m::placePhoto) }
    var menu by remember { mutableStateOf(false) }
    m.rev // the buttons follow the history
    Row(Modifier.fillMaxWidth().heightIn(min = 64.dp).padding(horizontal = 4.dp), verticalAlignment = Alignment.CenterVertically) {
        SymbolButton(R.drawable.ic_back, "Back", onClick = close)
        SymbolButton(R.drawable.ic_undo, "Undo", enabled = m.doc.history.canUndo, onClick = m::undo)
        SymbolButton(R.drawable.ic_redo, "Redo", enabled = m.doc.history.canRedo, onClick = m::redo)
        Spacer(Modifier.weight(1f))
        SymbolButton(R.drawable.ic_layers, "Layers") { m.showLayers = !m.showLayers }
        SymbolButton(R.drawable.ic_share, "Export") { m.sheet = Sheet.EXPORT }
        Box {
            SymbolButton(R.drawable.ic_more, "More") { menu = true }
            DropdownMenu(menu, { menu = false }) {
                @Composable fun item(label: String, @DrawableRes icon: Int, f: () -> Unit) = DropdownMenuItem({ Text(label) }, { menu = false; f() }, leadingIcon = { Symbol(icon) })
                item("Place Photo", R.drawable.ic_place) { place.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)) }
                HorizontalDivider()
                item("Image Size", R.drawable.ic_aspect) { m.sheet = Sheet.IMAGE_SIZE }
                item("Rotate Right", R.drawable.ic_rotate_right) { m.run { it.rotate(90.0) } }
                item("Rotate Left", R.drawable.ic_rotate_left) { m.run { it.rotate(-90.0) } }
                item("Flip Horizontal", R.drawable.ic_flip) { m.run { it.flip(horizontal = true) } }
                item("Trim Transparent Edges", R.drawable.ic_crop) { m.run { it.trim() } }
                HorizontalDivider()
                item("Merge Visible", R.drawable.ic_layers) { m.run(Doc::mergeVisible) }
                item("Flatten Image", R.drawable.ic_image) { m.run(Doc::flatten) }
            }
        }
    }
}
@Composable
private fun SessionBar(m: EditorModel) = Row(Modifier.fillMaxWidth().heightIn(min = 64.dp).padding(horizontal = 4.dp), verticalAlignment = Alignment.CenterVertically) {
    SymbolButton(R.drawable.ic_close, "Cancel") { m.finish(apply = false) }
    Text(m.session?.title.orEmpty(), Modifier.weight(1f).padding(horizontal = 8.dp).semantics { heading() }, style = MaterialTheme.typography.titleLarge, maxLines = 1, overflow = TextOverflow.Ellipsis)
    SymbolButton(R.drawable.ic_check, "Done") { m.finish(apply = true) }
}

@Composable
private fun ToolStrip(m: EditorModel) = Row(Modifier.padding(8.dp), Arrangement.spacedBy(8.dp)) {
    @Composable fun tool(label: String, @DrawableRes icon: Int, f: () -> Unit) = Column(
        Modifier.weight(1f).clip(MaterialTheme.shapes.large).clickable(role = Role.Button, onClick = f).padding(vertical = 10.dp).semantics(mergeDescendants = true) {},
        Arrangement.spacedBy(4.dp), Alignment.CenterHorizontally,
    ) { Symbol(icon); Text(label, style = MaterialTheme.typography.labelMedium) }
    tool("Presets", R.drawable.ic_presets) { m.openPresets() }
    tool("Adjust", R.drawable.ic_adjust) { m.showLayers = false; m.sheet = Sheet.ADJUST }
    tool("Filters", R.drawable.ic_filters) { m.sheet = Sheet.FILTERS }
    tool("Crop", R.drawable.ic_crop) { m.begin { CropSession(m) } }
}

val AdjustType.icon: Int
    @DrawableRes get() = when (this) {
        AdjustType.BRIGHTNESS_CONTRAST -> R.drawable.ic_sun
        AdjustType.LEVELS -> R.drawable.ic_levels
        AdjustType.CURVES -> R.drawable.ic_curves
        AdjustType.EXPOSURE -> R.drawable.ic_exposure
        AdjustType.HUE_SATURATION -> R.drawable.ic_palette
        AdjustType.COLOR_BALANCE -> R.drawable.ic_balance
        AdjustType.VIBRANCE -> R.drawable.ic_drop
        AdjustType.BLACK_WHITE -> R.drawable.ic_contrast
        AdjustType.INVERT -> R.drawable.ic_invert
        AdjustType.THRESHOLD -> R.drawable.ic_threshold
        AdjustType.POSTERIZE -> R.drawable.ic_posterize
    }
/** In the order of the iPhone app. */
private val adjustments = listOf(
    "Light" to listOf(AdjustType.BRIGHTNESS_CONTRAST, AdjustType.LEVELS, AdjustType.CURVES, AdjustType.EXPOSURE),
    "Color" to listOf(AdjustType.VIBRANCE, AdjustType.HUE_SATURATION, AdjustType.COLOR_BALANCE, AdjustType.BLACK_WHITE),
    "Special" to listOf(AdjustType.INVERT, AdjustType.THRESHOLD, AdjustType.POSTERIZE),
)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun <T> ChoiceSheet(m: EditorModel, sections: List<Pair<String, List<T>>>, label: (T) -> String, icon: (T) -> Int, choose: (T) -> Unit, more: @Composable () -> Unit = {}) = ModalBottomSheet({ m.sheet = null }) {
    Column(Modifier.verticalScroll(rememberScrollState()).navigationBarsPadding()) {
        for ((title, items) in sections) {
            Text(title, Modifier.padding(16.dp, 12.dp, 16.dp, 4.dp).semantics { heading() }, style = MaterialTheme.typography.titleSmall, color = MaterialTheme.colorScheme.primary)
            for (i in items) ListItem({ choose(i) }, leadingContent = { Symbol(icon(i)) }, colors = ListItemDefaults.colors(containerColor = Color.Transparent)) { Text(label(i)) }
        }
        more()
    }
}
@Composable private fun AdjustSheet(m: EditorModel) = ChoiceSheet(m, adjustments, { it.label }, { it.icon }, m::adjust) {
    HorizontalDivider(Modifier.padding(vertical = 8.dp))
    ListItem(m::savePreset, leadingContent = { Symbol(R.drawable.ic_presets) }, colors = ListItemDefaults.colors(containerColor = Color.Transparent)) { Text("Save as Preset") }
}
@Composable private fun FilterSheet(m: EditorModel) = ChoiceSheet(m, FilterType.entries.groupBy { it.group }.toList(), { it.label }, { if (it.group == "Blur") R.drawable.ic_blur else if (it.group == "Sharpen") R.drawable.ic_sparkle else R.drawable.ic_filters }, m::filter)
