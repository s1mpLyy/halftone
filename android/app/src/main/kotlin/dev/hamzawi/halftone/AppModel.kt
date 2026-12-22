package dev.hamzawi.halftone

import kotlinx.coroutines.delay
import android.app.Application
import android.net.Uri
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.core.content.edit
import androidx.lifecycle.AndroidViewModel
import dev.hamzawi.halftone.core.Bitmap
import dev.hamzawi.halftone.core.Doc
import dev.hamzawi.halftone.core.EditError
import dev.hamzawi.halftone.core.Layer
import dev.hamzawi.halftone.core.LayerKind
import dev.hamzawi.halftone.core.RGB
import dev.hamzawi.halftone.editor.EditorModel
import dev.hamzawi.halftone.home.Library
import dev.hamzawi.halftone.home.ProjectFile
import dev.hamzawi.halftone.home.Sample
import dev.hamzawi.halftone.io.Importer
import dev.hamzawi.halftone.io.Limits
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File

/** What the app is showing: the home page, or a project in the editor. */
class AppModel(app: Application) : AndroidViewModel(app) {
    // outlives the screens, so a save isn't cut off
    private val scope: CoroutineScope = (app as HalftoneApp).scope
    private val limits = Limits(app)
    private val settings = app.getSharedPreferences("settings", 0)
    val library = Library(app)

    var editor: EditorModel? by mutableStateOf(null)
        private set
    var loading by mutableStateOf(false)
        private set
    /** Something the person has to know, until they close it. */
    var notice: String? by mutableStateOf(null)
    private var hidden by mutableStateOf(settings.getBoolean("hide-starters", false))
    var hideStarters: Boolean
        get() = hidden
        set(v) { hidden = v; settings.edit { putBoolean("hide-starters", v) } }

    private fun explain(e: Throwable) = if (e is EditError) e.message else if (e is OutOfMemoryError) "This picture needs more memory than the app can use." else "The file couldn’t be opened."

    /** Opens what [get] finds, away from the main thread. A file of null makes a new project. */
    private fun load(file: File?, then: (EditorModel) -> Unit = {}, get: () -> Importer.Opened) {
        if (loading) return
        loading = true
        scope.launch {
            try {
                editor?.let { e -> while (e.busy) delay(50); if (e.session != null) e.finish(apply = false); e.save(); e.dispose(); editor = null }
                val r = withContext(Dispatchers.Default) { get() }
                val m = EditorModel(getApplication(), r.doc, file ?: library.freeFile(r.doc.name), library, limits, scope, isNew = file == null)
                editor = m
                if (r.notes.isNotEmpty()) notice = r.notes.joinToString("\n")
                then(m)
                m.save() // so that it is on the home page whatever happens next
            } catch (e: Exception) { notice = explain(e) } catch (e: OutOfMemoryError) { notice = explain(e) } finally { loading = false }
        }
    }
    fun open(p: ProjectFile) = load(p.file) { Importer.document(p.file, p.name, limits) }
    fun open(uri: Uri) = load(null) {
        val (f, name) = Importer.fetch(getApplication(), uri)
        try { Importer.document(f, name, limits) } finally { f.delete() }
    }
    fun open(s: Sample, then: (EditorModel) -> Unit = {}) = load(null, then) {
        val f = File.createTempFile("sample", null, getApplication<Application>().cacheDir)
        try {
            getApplication<Application>().assets.open(s.file).use { i -> f.outputStream().use { i.copyTo(it) } }
            Importer.document(f, s.label, limits)
        } finally { f.delete() }
    }
    fun create(w: Int, h: Int, fill: RGB?) = load(null) {
        val d = Doc(w, h, "Untitled")
        val l = Layer(LayerKind.RASTER, if (fill == null) "Layer 1" else "Background", if (fill == null) Bitmap(w, h) else Bitmap(w, h, fill))
        d.layers = listOf(l)
        d.activeId = l.id
        Importer.Opened(d, emptyList())
    }

    /** Saves and goes back to the home page. */
    fun close() {
        val e = editor ?: return
        if (e.busy || loading) return
        loading = true
        scope.launch { e.save(); e.dispose(); library.reload(); editor = null; loading = false }
    }
    fun saveNow() { editor?.let { e -> scope.launch { e.save(); library.reload() } } }

    /** Changes a project from the home page. */
    fun change(f: Library.() -> Unit) {
        scope.launch {
            try { withContext(Dispatchers.IO) { library.f() } } catch (e: Exception) { notice = if (e is EditError) e.message else "That didn’t work. The storage may be full." }
            library.reload()
        }
    }
    override fun onCleared() { editor?.let { e -> scope.launch { e.save(); e.dispose() } } }
}
