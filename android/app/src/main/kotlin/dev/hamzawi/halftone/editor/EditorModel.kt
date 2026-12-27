package dev.hamzawi.halftone.editor

import android.content.Context
import android.net.Uri
import android.os.Handler
import android.os.Looper
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import dev.hamzawi.halftone.canvas.CanvasView
import dev.hamzawi.halftone.core.AdjustType
import dev.hamzawi.halftone.core.Bitmap
import dev.hamzawi.halftone.core.Doc
import dev.hamzawi.halftone.core.EditError
import dev.hamzawi.halftone.core.FilterType
import dev.hamzawi.halftone.core.Layer
import dev.hamzawi.halftone.core.LayerKind
import dev.hamzawi.halftone.core.LiveEdit
import dev.hamzawi.halftone.core.Project
import dev.hamzawi.halftone.core.move
import dev.hamzawi.halftone.core.newAdjustmentLayer
import dev.hamzawi.halftone.core.place
import dev.hamzawi.halftone.core.presetSources
import dev.hamzawi.halftone.home.Library
import dev.hamzawi.halftone.io.Exporter
import dev.hamzawi.halftone.io.ExportFormat
import dev.hamzawi.halftone.io.Importer
import dev.hamzawi.halftone.io.Limits
import dev.hamzawi.halftone.io.PngCodec
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import java.io.File
import java.io.IOException
import kotlin.math.max

enum class Sheet { ADJUST, FILTERS, EXPORT, IMAGE_SIZE }

/**
 * Everything the editor's screen shows and changes. The document belongs to the main thread, except while [busy]:
 * then one background job has it, and the screen neither draws nor changes it.
 */
class EditorModel(private val context: Context, val doc: Doc, val file: File, private val library: Library, private val limits: Limits, val scope: CoroutineScope, isNew: Boolean) {
    /** Goes up whenever layers, their settings or the history change. */
    var rev by mutableIntStateOf(0)
        private set
    var session: Session? by mutableStateOf(null)
        private set
    var busy by mutableStateOf(false)
        private set
    var sheet: Sheet? by mutableStateOf(null)
    var showLayers by mutableStateOf(false)
    /** A message that goes away by itself. */
    var toast: String? by mutableStateOf(null)
        private set
    private var toastJob: Job? = null

    val presets = PresetStore(context)

    var canvas: CanvasView? = null
    /** A preview that isn't part of the document yet. */
    var live: LiveEdit? = null

    private val main = Handler(Looper.getMainLooper())
    private fun onMain(f: () -> Unit) { if (Looper.myLooper() == main.looper) f() else main.post(f) }

    init {
        doc.history.memoryLimit = limits.undoBytes
        doc.onLayers = { onMain { rev++; needsSave = true; saveSoon() } }
        doc.onChange = { r -> onMain { canvas?.redraw(r) } }
    }

    fun redraw() { canvas?.redraw() }
    fun refreshOverlay() { canvas?.invalidate() }
    /** For changes that aren't undo steps, such as which layer is active. */
    fun touch() { rev++ }

    /** The picture, no more than [side] pixels wide or high. */
    fun small(side: Int): Bitmap {
        var level = 0
        while (doc.reducedBounds(level).let { max(it.w, it.h) } > side) level++
        val b = doc.reducedBounds(level)
        return Bitmap(b.w, b.h).also { doc.renderReduced(it, 0, 0, level) }
    }

    fun toast(s: String) {
        toast = s
        toastJob?.cancel()
        toastJob = scope.launch { delay(if (s.length > 45) 4000 else 2000); toast = null }
    }
    fun explain(e: Throwable): String = when (e) {
        is EditError -> e.message!!
        is OutOfMemoryError -> "There isn’t enough memory for this"
        is IOException -> "The file couldn’t be written. The storage may be full."
        else -> "Something went wrong"
    }

    /** Changes the document in the background, where large pictures take a moment. */
    fun run(f: (Doc) -> Unit) = run(f) {}
    /** Calls [then] afterwards, with whether it worked. */
    fun run(f: (Doc) -> Unit, then: (Boolean) -> Unit) {
        if (busy) return
        busy = true
        scope.launch {
            val problem = try { withContext(Dispatchers.Default) { f(doc) }; null } catch (e: Exception) { e } catch (e: OutOfMemoryError) { e }
            busy = false
            problem?.let { toast(explain(it)) }
            then(problem == null)
            rev++
            redraw()
        }
    }

    // edits with a preview

    fun begin(make: () -> Session) {
        if (busy) return
        if (session != null) finish(apply = true) { begin(make) } else { sheet = null; showLayers = false; session = make(); refreshOverlay() }
    }
    fun finish(apply: Boolean, then: () -> Unit = {}) {
        val s = session ?: return
        if (busy) return
        fun end(applied: Boolean) { s.close(applied); session = null; rev++; refreshOverlay(); then() }
        if (apply && s.changes) run({ s.commit() }, ::end) else end(false)
    }
    fun adjust(t: AdjustType) { if (t == AdjustType.INVERT) { sheet = null; doc.newAdjustmentLayer(t) } else begin { AdjustSession(this, t) } }
    fun openPresets() = begin { PresetSession(this) }
    fun savePreset() { sheet = null; if (doc.presetSources.isEmpty()) toast(PresetSession.NOTHING_TO_SAVE) else begin { PresetSession(this, saving = true) } }
    fun edit(l: Layer) {
        if (l.kind != LayerKind.ADJUSTMENT || l.adjust?.type == AdjustType.INVERT) return
        doc.activeId = l.id
        begin { AdjustSession(this, l) }
    }
    fun filter(t: FilterType) {
        sheet = null
        val p = doc.paintProblem()
        if (p != null) toast(p) else begin { FilterSession(this, t) }
    }

    fun undo() { if (session == null && !busy && doc.history.canUndo) { val l = doc.history.undoLabel; doc.history.undo(); toast("Undo $l") } }
    fun redo() { if (session == null && !busy && doc.history.canRedo) { val l = doc.history.redoLabel; doc.history.redo(); toast("Redo $l") } }

    // layers

    /** Layers as listed, top to bottom, without the contents of closed groups. */
    fun rows(): List<Pair<Layer, Int>> {
        fun go(l: List<Layer>, depth: Int): List<Pair<Layer, Int>> = l.asReversed().flatMap { listOf(it to depth) + if (it.isGroup && it.expanded) go(it.children, depth + 1) else emptyList() }
        return go(doc.layers, 0)
    }
    /** Moves the layer in row [from] so that it ends up in row [to]. */
    fun moveRow(from: Int, to: Int) {
        val list = rows().map { it.first }.toMutableList()
        if (from == to || from !in list.indices || to !in list.indices) return
        val l = list.removeAt(from)
        val above = list.getOrNull(to - 1)
        val below = list.getOrNull(to)
        if (above != null && above.isGroup && above.expanded && above.children.all { it === l }) doc.move(l, above, 0) // into an empty group
        else if (below != null) doc.move(l, doc.parent(below), doc.siblings(below).indexOf(below) + 1)
        else doc.move(l, null, 0)
    }

    fun placePhoto(uri: Uri) {
        var name = "Photo"
        run({
            val (f, n) = Importer.fetch(context, uri)
            name = n
            try { it.place(Importer.image(f, limits).first, name) } finally { f.delete() }
        }) {}
    }

    // export

    /** Writes the picture to a file that other apps can be given, then calls [then] with it and with what the format couldn't keep. */
    fun export(f: ExportFormat, quality: Double, scale: Double, then: suspend (File) -> Unit, done: (List<String>, Boolean) -> Unit) {
        var notes = emptyList<String>()
        if (busy) return
        busy = true
        scope.launch {
            var good = false
            try {
                val out = withContext(Dispatchers.Default) {
                    val folder = File(context.cacheDir, "export")
                    folder.deleteRecursively()
                    folder.mkdirs()
                    File(folder, "${file.nameWithoutExtension}.${f.ext}").also { o -> o.outputStream().buffered().use { notes = Exporter.write(doc, f, quality, scale, it) } }
                }
                then(out)
                good = true
            } catch (e: Exception) { toast(explain(e)) } catch (e: OutOfMemoryError) { toast(explain(e)) } finally { busy = false; redraw() }
            done(notes, good)
        }
    }

    // saving

    private var needsSave = isNew
    private var timer: Job? = null
    private val saving = Mutex()
    private val cache = Project.Cache(File(context.cacheDir, "layers/${System.nanoTime()}"))

    private fun saveSoon() {
        timer?.cancel()
        timer = scope.launch { delay(8000); save() }
    }
    /** Writes the project if it changed. An edit that is still open isn't included. */
    suspend fun save(): Unit = saving.withLock {
        while (busy) delay(50)
        if (!needsSave || session != null) return
        needsSave = false
        try {
            val snap = Project.snapshot(doc, cache)
            val thumb = small(480)
            withContext(Dispatchers.IO) {
                val part = File(file.path + ".part")
                part.outputStream().use { Project.encode(snap, it, PngCodec, cache) }
                if (!part.renameTo(file)) throw IOException()
                library.thumb(file).outputStream().use { PngCodec.encodePNG(thumb, it) }
            }
        } catch (e: Exception) { needsSave = true; toast("The project couldn’t be saved. ${explain(e)}") }
        catch (e: OutOfMemoryError) { needsSave = true; toast("The project couldn’t be saved. ${explain(e)}") }
    }
    /** The editor was closed and its project saved. */
    fun dispose() {
        timer?.cancel()
        doc.onLayers = null
        doc.onChange = null
        canvas = null
        scope.launch(Dispatchers.IO) { cache.clear() }
    }
    /** The system is short of memory. */
    fun trim() { if (!busy) doc.history.trim(3) }
}
