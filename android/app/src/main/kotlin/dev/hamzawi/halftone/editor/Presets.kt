package dev.hamzawi.halftone.editor

import android.content.Context
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Checkbox
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.hamzawi.halftone.R
import dev.hamzawi.halftone.Symbol
import dev.hamzawi.halftone.TextDialog
import dev.hamzawi.halftone.ValueSlider
import dev.hamzawi.halftone.core.Bitmap
import dev.hamzawi.halftone.core.EditError
import dev.hamzawi.halftone.core.IntRect
import dev.hamzawi.halftone.core.Layer
import dev.hamzawi.halftone.core.Preset
import dev.hamzawi.halftone.core.PresetGroup
import dev.hamzawi.halftone.core.Pt
import dev.hamzawi.halftone.core.makePreset
import dev.hamzawi.halftone.core.presetLayers
import dev.hamzawi.halftone.core.presetMark
import dev.hamzawi.halftone.core.presetSources
import dev.hamzawi.halftone.core.resized
import dev.hamzawi.halftone.core.use
import dev.hamzawi.halftone.io.toPicture
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File
import java.io.IOException
import kotlin.math.min
import kotlin.math.roundToInt

/** The presets somebody saved, in one file outside the projects. */
class PresetStore(context: Context) {
    private val file = File(context.filesDir, "presets.json")
    var presets: List<Preset> by mutableStateOf(emptyList())
        private set

    init {
        if (file.exists()) try { presets = file.inputStream().use(PresetGroup::decode).flatMap { it.presets } } catch (_: Exception) {
            file.renameTo(File(file.path + ".damaged-${System.currentTimeMillis()}")) // kept instead of written over
        }
    }
    private fun change(n: List<Preset>) {
        val part = File(file.path + ".part")
        part.outputStream().buffered().use { PresetGroup.encode(listOf(PresetGroup(PresetSession.OWN, n)), it) }
        if (!part.renameTo(file)) throw IOException()
        presets = n
    }
    fun add(p: Preset) = change(listOf(p) + presets)
    fun rename(p: Preset, name: String) = change(presets.map { if (it.id == p.id) it.copy(name = name) else it })
    fun delete(p: Preset) = change(presets.filter { it.id != p.id })
}

/** Choosing a ready-made or saved look, how strong it is, and saving a new one. */
class PresetSession(m: EditorModel, saving: Boolean = false) : Session(m) {
    private val before = m.doc.capture()
    private val small: Bitmap
    private var hidden = emptyList<Layer>()
    /** Small pictures of the photo with each preset; "" is the photo without one. */
    val thumbs = mutableStateMapOf<String, ImageBitmap>()
    val groups: List<PresetGroup> get() = listOf(PresetGroup(OWN, m.presets.presets)) + PresetGroup.builtIn
    var current: Preset? by mutableStateOf(null)
        private set
    var group by mutableStateOf(OWN)
    private var amountState by mutableStateOf(1.0)
    var amount: Double
        get() = amountState
        set(v) { amountState = v; current?.let { show(it, v) } }
    var saving by mutableStateOf(saving)

    init {
        val mark = doc.presetMark
        val found = groups.firstOrNull { g -> g.presets.any { it.id == mark?.id } }
        current = found?.presets?.first { it.id == mark?.id }
        amountState = mark?.amount ?: 1.0
        group = if (saving) OWN else (found ?: PresetGroup.builtIn.first()).name
        var level = 0
        while (doc.reducedBounds(level + 1).let { min(it.w, it.h) } >= THUMB) level++
        val b = doc.reducedWithoutPreset(level)
        val k = min(1.0, THUMB.toDouble() / min(b.w, b.h))
        val s = resized(b, (b.w * k).roundToInt(), (b.h * k).roundToInt())
        val side = min(s.w, s.h)
        small = s.crop(IntRect((s.w - side) / 2, (s.h - side) / 2, side, side))
        draw(listOf(Preset("", emptyList(), "")) + groups.flatMap { it.presets })
    }

    private fun draw(list: List<Preset>) {
        m.scope.launch {
            for (some in list.chunked(8)) try {
                thumbs += withContext(Dispatchers.Default) { some.map { it.id to it.applied(small).toPicture().asImageBitmap() } }
            } catch (e: EditError) { m.toast(m.explain(e)) }
        }
    }
    private fun show(p: Preset?, amount: Double): Boolean = try { doc.use(p, amount); true } catch (e: EditError) { m.toast(m.explain(e)); false }

    /** A new look starts at full strength. Tapping the one in use changes nothing. */
    fun choose(p: Preset?) {
        if (p != null && p.id == current?.id) return
        if (show(p, 1.0)) { current = p; amountState = 1.0 }
    }

    // saved presets

    val sources: List<Layer> get() = doc.presetSources
    fun startSaving() { if (sources.isEmpty()) m.toast(NOTHING_TO_SAVE) else saving = true }
    fun save(name: String, layers: List<Layer>) {
        val undone = doc.capture()
        val p = doc.makePreset(name, layers)
        if (!store("The preset couldn’t be saved") { add(p) }) return doc.restore(undone)
        // the picture already looks like this, so the new preset is the one in use
        current = p
        amountState = 1.0
        group = OWN
        draw(listOf(p))
        m.toast("Saved “$name” to $OWN")
    }
    fun rename(p: Preset, name: String) { if (store("The preset couldn’t be renamed") { rename(p, name) } && current?.id == p.id) current = current?.copy(name = name) }
    /** Pictures that use it keep their look. */
    fun delete(p: Preset) { if (store("The preset couldn’t be deleted") { delete(p) } && current?.id == p.id) current = null }
    fun isOwn(p: Preset) = m.presets.presets.any { it.id == p.id }
    private fun store(problem: String, f: PresetStore.() -> Unit): Boolean = try { m.presets.f(); true } catch (_: IOException) { m.toast("$problem. The storage may be full."); false }

    override val title get() = "Presets"
    override fun commit() { reveal(); doc.commit(if (doc.presetMark == null) "Remove Preset" else "Preset" + current?.let { ": ${it.name}" }.orEmpty(), before) }
    override fun close(applied: Boolean) { if (!applied) doc.restore(before) }
    // touch and hold shows the picture without it
    override fun began(p: Pt) { hidden = doc.presetLayers.filter { it.visible }; for (l in hidden) l.visible = false; m.redraw() }
    override fun ended() { reveal(); m.redraw() }
    private fun reveal() { for (l in hidden) l.visible = true; hidden = emptyList() }

    companion object {
        const val OWN = "Yours"
        const val NOTHING_TO_SAVE = "Adjust the picture first. Then you can save those settings as a preset."
        private const val THUMB = 216
    }
}

@Composable
fun PresetPanel(s: PresetSession) {
    var renaming by remember { mutableStateOf<Preset?>(null) }
    if (s.current != null) ValueSlider("Strength", s.amount, Preset.STRENGTH, step = 0.01, percent = true, reset = 1.0) { s.amount = it }
    val shown = s.groups.firstOrNull { it.name == s.group }?.presets.orEmpty()
    val own = s.group == PresetSession.OWN
    val row = rememberLazyListState()
    LaunchedEffect(s.group) { row.scrollToItem(shown.indexOfFirst { it.id == s.current?.id }.let { if (it < 0) 0 else it + if (own) 1 else 0 }) }
    LazyRow(Modifier.fillMaxWidth().testTag("presets"), row, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        if (own) item("save") { Tile("Save Current", false, s::startSaving) { Symbol(R.drawable.ic_add) } }
        item("none") { Tile("Original", s.current == null, { s.choose(null) }) { Thumb(s.thumbs[""]) } }
        items(shown, { it.id }) { p ->
            var menu by remember { mutableStateOf(false) }
            Box {
                Tile(p.name, s.current?.id == p.id, { s.choose(p) }, if (s.isOwn(p)) ({ menu = true }) else null) { Thumb(s.thumbs[p.id]) }
                DropdownMenu(menu, { menu = false }) {
                    DropdownMenuItem({ Text("Rename") }, { menu = false; renaming = p })
                    DropdownMenuItem({ Text("Delete") }, { menu = false; s.delete(p) })
                }
            }
        }
    }
    val groups = rememberLazyListState(s.groups.indexOfFirst { it.name == s.group }.coerceAtLeast(0))
    LazyRow(Modifier.fillMaxWidth().padding(top = 8.dp).testTag("preset-groups"), groups, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        items(s.groups, { it.name }) { g -> FilterChip(s.group == g.name, { s.group = g.name }, { Text(g.name) }) }
    }
    if (s.saving) SaveDialog(s)
    renaming?.let { p -> TextDialog("Rename Preset", p.name, "Rename", onClose = { renaming = null }) { n -> if (n.isNotBlank()) s.rename(p, n.trim().take(40)) } }
}

@Composable
private fun Thumb(b: ImageBitmap?) { if (b != null) Image(b, null, Modifier.fillMaxSize(), contentScale = ContentScale.Crop) }

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun Tile(name: String, chosen: Boolean, choose: () -> Unit, more: (() -> Unit)? = null, picture: @Composable () -> Unit) = Column(
    Modifier.width(84.dp).clip(MaterialTheme.shapes.medium)
        .combinedClickable(role = Role.Button, onLongClickLabel = more?.let { "More for $name" }, onLongClick = more, onClick = choose).semantics(mergeDescendants = true) { selected = chosen },
    horizontalAlignment = Alignment.CenterHorizontally,
) {
    val shape = MaterialTheme.shapes.medium
    Box(Modifier.size(84.dp).clip(shape).background(MaterialTheme.colorScheme.surfaceContainerHighest).then(if (chosen) Modifier.border(3.dp, MaterialTheme.colorScheme.primary, shape) else Modifier), Alignment.Center) { picture() }
    Text(name, Modifier.padding(vertical = 4.dp), color = if (chosen) MaterialTheme.colorScheme.primary else Color.Unspecified, style = MaterialTheme.typography.labelMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
}

/** Asks for a name and the adjustments a new preset gets. */
@Composable
private fun SaveDialog(s: PresetSession) {
    val layers = remember { s.sources }
    val partial = remember { layers.filter { l -> l.maskEnabled && l.mask?.isFull == false } }
    var name by remember { mutableStateOf("") }
    var chosen by remember { mutableStateOf((layers - partial.toSet()).ifEmpty { layers }.toSet()) }
    val close = { s.saving = false }
    AlertDialog(
        close, title = { Text("New Preset") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                OutlinedTextField(name, { name = it.take(40) }, Modifier.fillMaxWidth(), label = { Text("Name") }, singleLine = true)
                Text("Settings to include", Modifier.padding(top = 16.dp, bottom = 4.dp), style = MaterialTheme.typography.titleSmall)
                for (l in layers) Row(
                    Modifier.fillMaxWidth().heightIn(min = 48.dp).toggleable(l in chosen, role = Role.Checkbox) { chosen = if (it) chosen + l else chosen - l }, verticalAlignment = Alignment.CenterVertically,
                ) {
                    Checkbox(l in chosen, null)
                    Column(Modifier.padding(start = 12.dp)) {
                        Text(l.name, style = MaterialTheme.typography.bodyLarge)
                        if (l in partial) Text("Changes only part of this picture", style = MaterialTheme.typography.bodySmall)
                    }
                }
                Text("A preset changes the whole picture. Masks aren’t saved with it.", Modifier.padding(top = 8.dp), style = MaterialTheme.typography.bodySmall)
            }
        },
        confirmButton = { TextButton({ close(); s.save(name.trim(), layers.filter { it in chosen }) }, enabled = name.isNotBlank() && chosen.isNotEmpty()) { Text("Save") } },
        dismissButton = { TextButton(close) { Text("Cancel") } },
    )
}
