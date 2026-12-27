package dev.hamzawi.halftone.home

import android.content.Context
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import dev.hamzawi.halftone.core.EditError
import java.io.File

data class ProjectFile(val file: File, val date: Long) { val name: String get() = file.nameWithoutExtension }

/** The projects in the app's own storage. */
class Library(context: Context) {
    private val folder = File(context.filesDir, "projects").also { it.mkdirs() }
    // in the cache because it is never backed up online
    private val thumbs = File(context.cacheDir, "thumbnails").also { it.mkdirs() }

    /** Newest first. */
    var projects: List<ProjectFile> by mutableStateOf(emptyList())
        private set

    init { reload() }

    fun reload() { projects = folder.listFiles { f -> f.extension == "halftone" }.orEmpty().map { ProjectFile(it, it.lastModified()) }.sortedByDescending { it.date } }

    /** A file in the library that isn't there yet. */
    fun freeFile(name: String): File {
        val clean = name.replace(Regex("""[/:\\*?"<>|\p{Cntrl}]"""), "-").take(80).trim()
        val base = if (clean.isEmpty() || clean.startsWith(".")) "Untitled" else clean
        return generateSequence(1) { it + 1 }.map { File(folder, if (it == 1) "$base.halftone" else "$base $it.halftone") }.first { !it.exists() }
    }
    fun thumb(project: File): File = File(thumbs, project.nameWithoutExtension + ".png")

    fun rename(p: ProjectFile, name: String) {
        if (name.isBlank() || name.trim() == p.name) return
        val to = freeFile(name)
        if (!p.file.renameTo(to)) throw EditError("The project couldn’t be renamed")
        thumb(p.file).renameTo(thumb(to))
        reload()
    }
    fun duplicate(p: ProjectFile) {
        val to = freeFile(p.name + " copy")
        p.file.copyTo(to)
        thumb(p.file).takeIf { it.exists() }?.copyTo(thumb(to), overwrite = true)
    }
    fun delete(p: ProjectFile) {
        if (!p.file.delete()) throw EditError("The project couldn’t be deleted")
        thumb(p.file).delete()
        reload()
    }
}
