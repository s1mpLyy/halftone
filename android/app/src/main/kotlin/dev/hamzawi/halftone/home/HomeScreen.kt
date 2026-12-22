package dev.hamzawi.halftone.home

import androidx.compose.ui.platform.LocalWindowInfo
import android.graphics.BitmapFactory
import android.text.format.DateUtils
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.annotation.DrawableRes
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ExtendedFloatingActionButton
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MediumTopAppBar
import androidx.compose.material3.ListItem
import androidx.compose.material3.ListItemDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.hamzawi.halftone.AppModel
import dev.hamzawi.halftone.R
import dev.hamzawi.halftone.Symbol
import dev.hamzawi.halftone.TextDialog
import dev.hamzawi.halftone.core.AdjustType
import dev.hamzawi.halftone.core.Doc
import dev.hamzawi.halftone.core.FilterType
import dev.hamzawi.halftone.core.RGB
import dev.hamzawi.halftone.editor.CropSession
import dev.hamzawi.halftone.editor.EditorModel
import dev.hamzawi.halftone.editor.NumberField
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

enum class Sample(val file: String, val label: String) { ASTRONAUT("astronaut.jpg", "Astronaut"), CAT("cat.jpg", "Cat"), COFFEE("coffee.jpg", "Coffee"), ROCKET("rocket.jpg", "Rocket") }

/** A small first edit on a sample photo: opens the photo with the right controls. */
private enum class Starter(val sample: Sample, val title: String, val detail: String, @param:DrawableRes val icon: Int, val begin: (EditorModel) -> Unit) {
    COLOR(Sample.COFFEE, "Make Colors Pop", "Drag a slider and watch the photo change", R.drawable.ic_adjust, { it.adjust(AdjustType.VIBRANCE) }),
    CROP(Sample.ROCKET, "Crop and Straighten", "Drag the corners, or turn the photo a little", R.drawable.ic_crop, { m -> m.begin { CropSession(m) } }),
    MONO(Sample.ASTRONAUT, "Go Black and White", "Choose how bright each color becomes", R.drawable.ic_contrast, { it.adjust(AdjustType.BLACK_WHITE) }),
    MOSAIC(Sample.CAT, "Try a Filter", "Turn the photo into a mosaic", R.drawable.ic_filters, { it.filter(FilterType.PIXELATE) }),
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun HomeScreen(app: AppModel) {
    val photo = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { u -> u?.let(app::open) }
    val file = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { u -> u?.let(app::open) }
    var adding by rememberSaveable { mutableStateOf(false) }
    var creating by rememberSaveable { mutableStateOf(false) }
    fun openPhoto() = photo.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly))
    // phones don't know a type for .halftone files, so every file can be picked
    fun openFile() = file.launch(arrayOf("*/*"))
    val scroll = TopAppBarDefaults.exitUntilCollapsedScrollBehavior()
    val empty = app.library.projects.isEmpty()

    Scaffold(
        Modifier.nestedScroll(scroll.nestedScrollConnection),
        topBar = { MediumTopAppBar({ Text("Halftone") }, scrollBehavior = scroll) },
        floatingActionButton = { if (!empty) ExtendedFloatingActionButton({ Text("New") }, { Symbol(R.drawable.ic_add) }, { adding = true }) },
    ) { pad ->
        if (empty) Welcome(pad, ::openPhoto, ::openFile, { creating = true }) { s -> app.open(s.sample, s.begin) } else Gallery(app, pad)
    }
    if (adding) ModalBottomSheet({ adding = false }) {
        Column(Modifier.verticalScroll(rememberScrollState()).navigationBarsPadding()) {
            @Composable fun item(@DrawableRes icon: Int, label: String, f: () -> Unit) =
                ListItem({ adding = false; f() }, leadingContent = { Symbol(icon) }, colors = ListItemDefaults.colors(containerColor = Color.Transparent)) { Text(label) }
            item(R.drawable.ic_photo, "Open Photo", ::openPhoto)
            item(R.drawable.ic_file, "Open File") { openFile() }
            item(R.drawable.ic_canvas, "New Canvas") { creating = true }
            Text("Sample Photos", Modifier.padding(16.dp, 12.dp, 16.dp, 4.dp).semantics { heading() }, style = MaterialTheme.typography.titleSmall)
            for (s in Sample.entries) item(R.drawable.ic_image, s.label) { app.open(s) }
        }
    }
    if (creating) NewCanvas({ creating = false }) { w, h, c -> creating = false; app.create(w, h, c) }
    if (app.loading) Box(Modifier.fillMaxSize().background(MaterialTheme.colorScheme.scrim.copy(alpha = 0.3f)).pointerInput(Unit) { awaitPointerEventScope { while (true) awaitPointerEvent().changes.forEach { it.consume() } } }, Alignment.Center) { CircularProgressIndicator() }
}

/** The first thing a new person sees: ways to begin, small edits to try, and what they may be wondering about. */
@Composable
private fun Welcome(pad: PaddingValues, openPhoto: () -> Unit, openFile: () -> Unit, newCanvas: () -> Unit, start: (Starter) -> Unit) {
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(pad).padding(horizontal = 16.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        Column(Modifier.widthIn(max = 760.dp).padding(bottom = 32.dp), Arrangement.spacedBy(32.dp), Alignment.CenterHorizontally) {
            Column(Modifier.widthIn(max = 420.dp), Arrangement.spacedBy(8.dp), Alignment.CenterHorizontally) {
                Text("Edit Your First Photo", Modifier.semantics { heading() }, style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold, textAlign = TextAlign.Center)
                Text("Adjust colors, crop, add filters and blend layers. Your original photo is never changed.", color = MaterialTheme.colorScheme.onSurfaceVariant, textAlign = TextAlign.Center)
                Button(openPhoto, Modifier.fillMaxWidth().padding(top = 12.dp).heightIn(min = 56.dp)) { Label(R.drawable.ic_photo, "Open Photo") }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    val narrow = PaddingValues(horizontal = 12.dp)
                    FilledTonalButton(openFile, Modifier.weight(1f).heightIn(min = 56.dp), contentPadding = narrow) { Label(R.drawable.ic_file, "Open File") }
                    FilledTonalButton(newCanvas, Modifier.weight(1f).heightIn(min = 56.dp), contentPadding = narrow) { Label(R.drawable.ic_canvas, "New Canvas") }
                }
            }
            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Title("Things to Try")
                Starters(start)
            }
            Column(Modifier.fillMaxWidth(), Arrangement.spacedBy(16.dp)) {
                Title("Good to Know")
                Fact(R.drawable.ic_lock, "Private", "There’s no account, and photos you edit stay on this device.")
                Fact(R.drawable.ic_history, "Saved as You Go", "Projects keep their layers. You’ll find them on this page.")
                Fact(R.drawable.ic_layers, "Works with PSD", "Open and export layered PSD files, or export PNG and JPEG.")
            }
        }
    }
}
@Composable private fun Title(s: String, modifier: Modifier = Modifier) = Text(s, modifier.semantics { heading() }, style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
@Composable private fun Label(@DrawableRes icon: Int, s: String) { Symbol(icon, modifier = Modifier.size(20.dp)); Spacer(Modifier.width(ButtonDefaults.IconSpacing)); Text(s) }
@Composable
private fun Fact(@DrawableRes icon: Int, title: String, text: String) = Row(Modifier.semantics(mergeDescendants = true) {}, Arrangement.spacedBy(16.dp)) {
    Symbol(icon, tint = MaterialTheme.colorScheme.primary)
    Column { Text(title, style = MaterialTheme.typography.titleMedium); Text(text, color = MaterialTheme.colorScheme.onSurfaceVariant) }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun Starters(start: (Starter) -> Unit) = FlowRow(horizontalArrangement = Arrangement.spacedBy(12.dp), verticalArrangement = Arrangement.spacedBy(12.dp), maxItemsInEachRow = if (LocalWindowInfo.current.containerDpSize.width >= 640.dp) 2 else 1) {
    for (s in Starter.entries) Card({ start(s) }, Modifier.weight(1f)) {
        Row(Modifier.padding(10.dp), Arrangement.spacedBy(14.dp), Alignment.CenterVertically) {
            val context = LocalContext.current
            val image by produceState<ImageBitmap?>(null, s) { value = withContext(Dispatchers.IO) { context.assets.open(s.sample.file).use { BitmapFactory.decodeStream(it, null, BitmapFactory.Options().also { o -> o.inSampleSize = 2 }) }?.asImageBitmap() } }
            Box(Modifier.size(76.dp).clip(MaterialTheme.shapes.medium).background(MaterialTheme.colorScheme.surfaceVariant)) { image?.let { Image(it, null, Modifier.fillMaxSize(), contentScale = ContentScale.Crop) } }
            Column(Modifier.weight(1f)) { Text(s.title, style = MaterialTheme.typography.titleMedium); Text(s.detail, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant) }
            Symbol(s.icon, tint = MaterialTheme.colorScheme.primary)
        }
    }
}

@Composable
private fun Gallery(app: AppModel, pad: PaddingValues) {
    var renaming by remember { mutableStateOf<ProjectFile?>(null) }
    var deleting by remember { mutableStateOf<ProjectFile?>(null) }
    LazyVerticalGrid(GridCells.Adaptive(150.dp), Modifier.fillMaxSize().padding(horizontal = 16.dp), contentPadding = PaddingValues(top = pad.calculateTopPadding(), bottom = pad.calculateBottomPadding() + 96.dp), horizontalArrangement = Arrangement.spacedBy(12.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
        items(app.library.projects, { it.file.name }) { p -> Tile(app, p, { renaming = p }) { deleting = p } }
        if (!app.hideStarters) item(span = { GridItemSpan(maxLineSpan) }) {
            Column(Modifier.padding(top = 16.dp), Arrangement.spacedBy(8.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) { Title("Things to Try", Modifier.weight(1f)); TextButton({ app.hideStarters = true }) { Text("Hide") } }
                Starters { s -> app.open(s.sample, s.begin) }
            }
        }
    }
    renaming?.let { p -> TextDialog("Rename Project", p.name, "Rename", onClose = { renaming = null }) { n -> app.change { rename(p, n) } } }
    deleting?.let { p ->
        AlertDialog({ deleting = null }, title = { Text("Delete “${p.name}”?") }, text = { Text("You can’t undo this.") },
            confirmButton = { TextButton({ deleting = null; app.change { delete(p) } }) { Text("Delete", color = MaterialTheme.colorScheme.error) } }, dismissButton = { TextButton({ deleting = null }) { Text("Cancel") } })
    }
}
@Composable
private fun Tile(app: AppModel, p: ProjectFile, rename: () -> Unit, delete: () -> Unit) {
    var menu by remember { mutableStateOf(false) }
    val image by produceState<ImageBitmap?>(null, p) { value = withContext(Dispatchers.IO) { BitmapFactory.decodeFile(app.library.thumb(p.file).path)?.asImageBitmap() } }
    Column(Modifier.clip(MaterialTheme.shapes.large).combinedClickable(onLongClickLabel = "More", onLongClick = { menu = true }) { app.open(p) }) {
        Box(Modifier.fillMaxWidth().aspectRatio(1f).clip(MaterialTheme.shapes.large).background(MaterialTheme.colorScheme.surfaceContainerHigh), Alignment.Center) {
            image?.let { Image(it, null, Modifier.fillMaxSize().padding(8.dp)) } ?: Symbol(R.drawable.ic_image, tint = MaterialTheme.colorScheme.outline)
        }
        Row(verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f).padding(start = 8.dp)) {
                Text(p.name, style = MaterialTheme.typography.titleSmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Text(if (System.currentTimeMillis() - p.date < DateUtils.MINUTE_IN_MILLIS) "Just now" else DateUtils.getRelativeTimeSpanString(p.date, System.currentTimeMillis(), DateUtils.MINUTE_IN_MILLIS).toString(), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1)
            }
            Box {
                dev.hamzawi.halftone.SymbolButton(R.drawable.ic_more, "More for ${p.name}") { menu = true }
                DropdownMenu(menu, { menu = false }) {
                    DropdownMenuItem({ Text("Rename") }, { menu = false; rename() })
                    DropdownMenuItem({ Text("Duplicate") }, { menu = false; app.change { duplicate(p) } })
                    DropdownMenuItem({ Text("Delete") }, { menu = false; delete() })
                }
            }
        }
    }
}

private class Preset(val name: String, val w: Int, val h: Int)
private val presets = listOf(Preset("Square", 1080, 1080), Preset("Portrait 4:5", 1080, 1350), Preset("Story 9:16", 1080, 1920), Preset("Full HD", 1920, 1080), Preset("4K", 3840, 2160), Preset("A4 at 300 dpi", 2480, 3508))

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun NewCanvas(close: () -> Unit, create: (Int, Int, RGB?) -> Unit) {
    var w by rememberSaveable { mutableIntStateOf(1080) }
    var h by rememberSaveable { mutableIntStateOf(1080) }
    var background by rememberSaveable { mutableIntStateOf(0) }
    val problem = Doc.sizeProblem(w, h)
    AlertDialog(
        close, title = { Text("New Canvas") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), Arrangement.spacedBy(12.dp)) {
                Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) { NumberField("Width", w, Modifier.weight(1f)) { w = it }; NumberField("Height", h, Modifier.weight(1f)) { h = it } }
                problem?.let { Text(it, color = MaterialTheme.colorScheme.error) }
                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) { for (p in presets) FilterChip(w == p.w && h == p.h, { w = p.w; h = p.h }, { Text(p.name) }) }
                Text("Background", style = MaterialTheme.typography.titleSmall)
                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) { listOf("White", "Black", "Transparent").forEachIndexed { i, s -> FilterChip(background == i, { background = i }, { Text(s) }) } }
            }
        },
        confirmButton = { TextButton({ create(w, h, listOf(RGB.WHITE, RGB.BLACK, null)[background]) }, enabled = problem == null) { Text("Create") } },
        dismissButton = { TextButton(close) { Text("Cancel") } },
    )
}
