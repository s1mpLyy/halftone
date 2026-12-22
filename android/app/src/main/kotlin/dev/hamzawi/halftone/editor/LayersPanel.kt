package dev.hamzawi.halftone.editor

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectVerticalDragGestures
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.ListItem
import androidx.compose.material3.ListItemDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.PrimaryTabRow
import androidx.compose.material3.Tab
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.zIndex
import dev.hamzawi.halftone.R
import dev.hamzawi.halftone.Symbol
import dev.hamzawi.halftone.SymbolButton
import dev.hamzawi.halftone.TextDialog
import dev.hamzawi.halftone.ValueSlider
import dev.hamzawi.halftone.core.AdjustType
import dev.hamzawi.halftone.core.BlendMode
import dev.hamzawi.halftone.core.Doc
import dev.hamzawi.halftone.core.DocState
import dev.hamzawi.halftone.core.Layer
import dev.hamzawi.halftone.core.LayerKind
import dev.hamzawi.halftone.core.deleteActive
import dev.hamzawi.halftone.core.deleteMask
import dev.hamzawi.halftone.core.duplicateActive
import dev.hamzawi.halftone.core.groupActive
import dev.hamzawi.halftone.core.mergeDown
import dev.hamzawi.halftone.core.newGroup
import dev.hamzawi.halftone.core.newLayer
import dev.hamzawi.halftone.core.rasterizeActive
import dev.hamzawi.halftone.core.resized
import dev.hamzawi.halftone.core.set
import dev.hamzawi.halftone.core.ungroup
import dev.hamzawi.halftone.io.toPicture
import kotlin.math.max
import kotlin.math.roundToInt

private val ROW = 60.dp

@Composable
fun LayersPanel(m: EditorModel, limit: Dp) {
    var page by remember { mutableIntStateOf(0) }
    Column(Modifier.heightIn(max = limit).testTag("layers")) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            PrimaryTabRow(page, Modifier.weight(1f), containerColor = Color.Transparent) { listOf("Layers", "History").forEachIndexed { i, s -> Tab(page == i, { page = i }, text = { Text(s) }) } }
            if (page == 0) AddMenu(m)
            SymbolButton(R.drawable.ic_down, "Close") { m.showLayers = false }
        }
        // the lists follow the document
        if (page == 0) LayerList(m, m.rev) else HistoryList(m, m.rev)
    }
}

@Composable
private fun AddMenu(m: EditorModel) = Box {
    var open by remember { mutableStateOf(false) }
    SymbolButton(R.drawable.ic_add, "Add Layer") { open = true }
    DropdownMenu(open, { open = false }) {
        DropdownMenuItem({ Text("New Layer") }, { open = false; m.doc.newLayer() }, leadingIcon = { Symbol(R.drawable.ic_add) })
        DropdownMenuItem({ Text("New Group") }, { open = false; m.doc.newGroup() }, leadingIcon = { Symbol(R.drawable.ic_folder) })
        DropdownMenuItem({ Text("Adjustment") }, { open = false; m.sheet = Sheet.ADJUST }, leadingIcon = { Symbol(R.drawable.ic_adjust) })
    }
}

@Composable
private fun LayerList(m: EditorModel, rev: Int) {
    val rows = m.rows()
    var renaming by remember { mutableStateOf<Layer?>(null) }
    var dragged by remember { mutableStateOf<Int?>(null) }
    var shift by remember { mutableFloatStateOf(0f) }
    LazyColumn(Modifier.fillMaxWidth()) {
        m.doc.active?.let { l -> item("settings") { Settings(m, l, rev) } }
        itemsIndexed(rows, { _, r -> r.first.id }) { i, (l, depth) ->
            val at by rememberUpdatedState(i)
            val count by rememberUpdatedState(rows.size)
            val held = dragged == l.id
            LayerRow(
                m, l, depth, rev, { renaming = l },
                Modifier.zIndex(if (held) 1f else 0f).offset { IntOffset(0, if (held) shift.roundToInt() else 0) }
                    .background(if (held) MaterialTheme.colorScheme.surfaceContainerHighest else Color.Transparent)
                    .semantics {
                        customActions = listOfNotNull(
                            if (at > 0) CustomAccessibilityAction("Move Up") { m.moveRow(at, at - 1); true } else null,
                            if (at < count - 1) CustomAccessibilityAction("Move Down") { m.moveRow(at, at + 1); true } else null,
                        )
                    },
                Modifier.pointerInput(l.id) {
                    detectVerticalDragGestures(
                        onDragStart = { dragged = l.id; shift = 0f },
                        onDragCancel = { dragged = null },
                        onDragEnd = { dragged = null; m.moveRow(at, (at + (shift / ROW.toPx()).roundToInt()).coerceIn(0, count - 1)) },
                    ) { c, d -> c.consume(); shift = (shift + d).coerceIn(-at * ROW.toPx(), (count - 1 - at) * ROW.toPx()) }
                },
            )
        }
    }
    renaming?.let { l -> TextDialog("Rename Layer", l.name, "Rename", onClose = { renaming = null }) { n -> if (n.isNotBlank()) m.doc.set("Rename Layer", l) { it.copy(name = n) } } }
}

// Layers change in place, so everything that shows one also takes the revision. Compose would skip it otherwise.
@Composable
private fun LayerRow(m: EditorModel, l: Layer, depth: Int, @Suppress("unused") rev: Int, rename: () -> Unit, modifier: Modifier, handle: Modifier) {
    val active = m.doc.activeId == l.id
    fun choose() { m.doc.activeId = l.id; m.doc.editMask = false; m.touch() }
    Row(
        modifier.fillMaxWidth().height(ROW).background(if (active) MaterialTheme.colorScheme.primary.copy(alpha = 0.22f) else Color.Transparent).clickable(onClick = ::choose).semantics { selected = active }.padding(start = 12.dp + 16.dp * depth),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (l.isGroup) SymbolButton(R.drawable.ic_right, if (l.expanded) "Close Group" else "Open Group", Modifier.rotate(if (l.expanded) 90f else 0f)) { l.expanded = !l.expanded; m.touch() }
        if (l.clip) Symbol(R.drawable.ic_clip, Modifier.size(20.dp), "Clipped")
        Thumb(l, rev)
        if (l.mask != null) MaskThumb(l, rev)
        Text(l.name, Modifier.weight(1f).padding(horizontal = 12.dp), maxLines = 2, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodyLarge)
        if (l.locked) Symbol(R.drawable.ic_lock, Modifier.size(18.dp), "Locked", MaterialTheme.colorScheme.onSurfaceVariant)
        if (l.hasStyles) Symbol(R.drawable.ic_sparkle, Modifier.size(18.dp), "Has effects", MaterialTheme.colorScheme.onSurfaceVariant)
        SymbolButton(if (l.visible) R.drawable.ic_visible else R.drawable.ic_hidden, if (l.visible) "Hide ${l.name}" else "Show ${l.name}") { m.doc.set(if (l.visible) "Hide Layer" else "Show Layer", l) { it.copy(visible = !it.visible) } }
        RowMenu(m, l, rev, ::choose, rename)
        // the menu's neighbour, as wide as a finger; screen readers get actions for moving instead
        Box(handle.size(40.dp, ROW), Alignment.Center) { Symbol(R.drawable.ic_drag, tint = MaterialTheme.colorScheme.onSurfaceVariant) }
    }
}

@Composable
private fun RowMenu(m: EditorModel, l: Layer, @Suppress("unused") rev: Int, choose: () -> Unit, rename: () -> Unit) = Box {
    var open by remember { mutableStateOf(false) }
    SymbolButton(R.drawable.ic_more, "More for ${l.name}") { choose(); open = true }
    DropdownMenu(open, { open = false }) {
        @Composable fun item(label: String, f: () -> Unit) = DropdownMenuItem({ Text(label) }, { open = false; choose(); f() })
        if (l.editable) item("Edit") { m.edit(l) }
        item("Rename", rename)
        item("Duplicate") { m.run(Doc::duplicateActive) }
        item(if (l.clip) "Release Clipping Mask" else "Clip to Layer Below") { m.doc.set("Clipping Mask", l) { it.copy(clip = !it.clip) } }
        if (l.mask != null) item("Delete Mask") { m.doc.deleteMask() }
        HorizontalDivider()
        if (l.isGroup) item("Ungroup") { m.doc.ungroup() } else item("Group") { m.doc.groupActive() }
        if (l.isVector) item("Rasterize") { m.doc.rasterizeActive() }
        item("Merge Down") { m.run(Doc::mergeDown) }
        HorizontalDivider()
        item("Delete") { m.doc.deleteActive() }
    }
}
private val Layer.editable get() = kind == LayerKind.ADJUSTMENT && adjust?.type != AdjustType.INVERT

@Composable
private fun Thumb(l: Layer, @Suppress("unused") rev: Int) {
    val icon = when (l.kind) { LayerKind.GROUP -> R.drawable.ic_folder; LayerKind.ADJUSTMENT -> l.adjust?.type?.icon ?: R.drawable.ic_adjust; LayerKind.TEXT -> R.drawable.ic_text; else -> null }
    Box(Modifier.size(40.dp).clip(MaterialTheme.shapes.small).background(if (icon == null) Color(0xFFD9D9D9) else MaterialTheme.colorScheme.surfaceContainerHighest), Alignment.Center) {
        if (icon != null) Symbol(icon) else {
            val image = remember(l.id, l.bitmap) { l.bitmap?.let(::small) }
            if (image != null) Image(image, null, Modifier.fillMaxSize())
        }
    }
}
@Composable
private fun MaskThumb(l: Layer, @Suppress("unused") rev: Int) {
    val image = remember(l.id, l.mask) { l.mask?.let { m -> small(m.bitmap(dev.hamzawi.halftone.core.RGB.WHITE)) } }
    Box(Modifier.padding(start = 6.dp).size(32.dp).clip(MaterialTheme.shapes.extraSmall).background(Color.Black).semantics { contentDescription = "Mask" }) { if (image != null) Image(image, null, Modifier.fillMaxSize()) }
}
/** Nearest pixels are enough at this size and quick on large layers. */
private fun small(b: dev.hamzawi.halftone.core.Bitmap): androidx.compose.ui.graphics.ImageBitmap {
    val k = minOf(1.0, 120.0 / max(b.w, b.h))
    return resized(b, max(1, (b.w * k).toInt()), max(1, (b.h * k).toInt()), smooth = b.w * b.h < 2_000_000).toPicture().asImageBitmap()
}

/** Blend mode, opacity and lock of the active layer. */
@Composable
private fun Settings(m: EditorModel, l: Layer, @Suppress("unused") rev: Int) = Column(Modifier.padding(16.dp, 4.dp)) {
    var modes by remember { mutableStateOf(false) }
    var before by remember(l.id) { mutableStateOf<DocState?>(null) }
    ValueSlider("Opacity", l.opacity, 0.0..1.0, step = 0.01, percent = true, reset = 1.0, onDone = { before?.let { m.doc.commit("Opacity", it) }; before = null }) { v ->
        if (before == null) before = m.doc.capture()
        l.opacity = v
        m.touch()
        m.redraw()
    }
    Row(verticalAlignment = Alignment.CenterVertically) {
        if (l.kind != LayerKind.ADJUSTMENT) Box {
            TextButton({ modes = true }) { Text("Blend: ${l.blend.label}") }
            DropdownMenu(modes, { modes = false }) { for (b in BlendMode.entries) DropdownMenuItem({ Text(b.label) }, { modes = false; m.doc.set("Blend Mode", l) { it.copy(blend = b) } }, trailingIcon = { if (b == l.blend) Symbol(R.drawable.ic_check) }) }
        } else if (l.editable) TextButton({ m.edit(l) }) { Text("Edit ${l.adjust?.type?.label}") }
        Box(Modifier.weight(1f))
        TextButton({ m.doc.set("Lock Layer", l) { it.copy(locked = !it.locked) } }) { Text(if (l.locked) "Unlock" else "Lock") }
    }
}

@Composable
private fun HistoryList(m: EditorModel, @Suppress("unused") rev: Int) {
    val h = m.doc.history
    LazyColumn(Modifier.fillMaxWidth()) {
        itemsIndexed(listOf("Opened") + h.labels) { i, s ->
            ListItem(
                { h.jump(i) }, Modifier.semantics { selected = i == h.index },
                trailingContent = { if (i == h.index) Symbol(R.drawable.ic_check, tint = MaterialTheme.colorScheme.primary) }, colors = ListItemDefaults.colors(containerColor = Color.Transparent),
            ) { Text(s, color = if (i <= h.index) MaterialTheme.colorScheme.onSurface else MaterialTheme.colorScheme.outline) }
        }
    }
}
