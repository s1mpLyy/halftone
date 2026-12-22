package dev.hamzawi.halftone.io

import android.content.ContentValues
import android.content.Context
import android.graphics.BlendMode
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.ColorSpace
import android.graphics.ImageDecoder
import android.net.Uri
import android.provider.MediaStore
import android.provider.OpenableColumns
import dev.hamzawi.halftone.core.Bitmap
import dev.hamzawi.halftone.core.Doc
import dev.hamzawi.halftone.core.EditError
import dev.hamzawi.halftone.core.Layer
import dev.hamzawi.halftone.core.LayerKind
import dev.hamzawi.halftone.core.PSD
import dev.hamzawi.halftone.core.Project
import dev.hamzawi.halftone.core.resized
import java.io.File
import java.io.FileInputStream
import java.io.IOException
import java.io.OutputStream
import java.nio.channels.FileChannel
import kotlin.math.max
import kotlin.math.roundToInt
import kotlin.math.sqrt
import android.graphics.Bitmap as Picture

/** Everything here is slow and must run away from the main thread. */
object Importer {
    class Opened(val doc: Doc, val notes: List<String>)

    /** Opens an image, PSD or Halftone project as a document. */
    fun document(file: File, name: String, limits: Limits): Opened {
        val start = ByteArray(4)
        FileInputStream(file).use { it.read(start) }
        if (PSD.isPSD(start)) return FileInputStream(file).use { f ->
            val r = PSD.read(f.channel.map(FileChannel.MapMode.READ_ONLY, 0, f.channel.size()), name)
            Opened(r.doc, r.warnings)
        }
        if (start[0] == '{'.code.toByte()) return file.inputStream().buffered().use { val d = Project.decode(it, PngCodec); d.name = name; Opened(d, emptyList()) }
        val (b, note) = image(file, limits)
        val d = Doc(b.w, b.h, name)
        val l = Layer(LayerKind.RASTER, "Background", b)
        d.layers = listOf(l)
        d.activeId = l.id
        return Opened(d, listOfNotNull(note))
    }

    /** Reads any image the system can, upright and in sRGB, and says so if it had to be made smaller. */
    fun image(file: File, limits: Limits): Pair<Bitmap, String?> {
        var note: String? = null
        val p = try {
            ImageDecoder.decodeBitmap(ImageDecoder.createSource(file)) { d, info, _ ->
                d.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
                d.setTargetColorSpace(ColorSpace.get(ColorSpace.Named.SRGB))
                val w = info.size.width
                val h = info.size.height
                val k = sqrt(limits.photoPixels / (w.toDouble() * h))
                if (k < 1) {
                    val nw = max(1, (w * k).toInt())
                    val nh = max(1, (h * k).toInt())
                    d.setTargetSize(nw, nh)
                    note = "The image was scaled from $w × $h to $nw × $nh so it can be edited smoothly."
                }
            }
        } catch (_: IOException) {
            throw EditError("Halftone can’t read this file. It may be damaged or in a format it doesn’t know.")
        }
        return p.toBitmap() to note
    }

    /** Copies what another app offers to a file, and finds its name without the ending. */
    fun fetch(context: Context, uri: Uri): Pair<File, String> {
        val file = File.createTempFile("open", null, context.cacheDir)
        try {
            val input = context.contentResolver.openInputStream(uri) ?: throw EditError("The file couldn’t be opened")
            input.use { i -> file.outputStream().use { i.copyTo(it) } }
        } catch (e: Exception) {
            file.delete()
            throw if (e is EditError) e else EditError("The file couldn’t be opened. It may have been moved or deleted.")
        }
        val name = try {
            context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { if (it.moveToFirst()) it.getString(0) else null }
        } catch (_: Exception) { null } // not every app gives a name
        return file to (name?.substringBeforeLast('.')?.takeIf { it.isNotBlank() } ?: "Photo")
    }
}

enum class ExportFormat(val label: String, val ext: String, val mime: String, val detail: String) {
    PNG("PNG", "png", "image/png", "Lossless, keeps transparency"),
    JPEG("JPEG", "jpg", "image/jpeg", "Small files that open everywhere"),
    PSD("PSD", "psd", "image/vnd.adobe.photoshop", "Keeps layers, masks, adjustments and effects"),
    HALFTONE("Halftone", "halftone", "application/octet-stream", "Keeps everything. Also opens in Halftone on the web and iPhone.");

    val isLayered: Boolean get() = this == PSD || this == HALFTONE
}

object Exporter {
    /** Writes the document and returns what the format couldn't keep. */
    fun write(doc: Doc, f: ExportFormat, quality: Double, scale: Double, out: OutputStream): List<String> {
        when (f) {
            ExportFormat.PSD -> return PSD.write(doc, out)
            ExportFormat.HALFTONE -> Project.encode(Project.snapshot(doc), out, PngCodec)
            else -> {
                var b = doc.composite()
                if (scale != 1.0) b = resized(b, max(1, (b.w * scale).roundToInt()), max(1, (b.h * scale).roundToInt()))
                val p = b.toPicture()
                val jpeg = f == ExportFormat.JPEG
                if (jpeg) Canvas(p).drawColor(Color.WHITE, BlendMode.DST_OVER) // it has no transparency
                val done = p.compress(if (jpeg) Picture.CompressFormat.JPEG else Picture.CompressFormat.PNG, (quality * 100).roundToInt(), out)
                p.recycle()
                if (!done) throw EditError("The image couldn’t be exported")
            }
        }
        return emptyList()
    }

    /** Adds an image to the phone's gallery, in Pictures/Halftone. */
    fun toGallery(context: Context, file: File, f: ExportFormat) {
        val r = context.contentResolver
        val v = ContentValues()
        v.put(MediaStore.MediaColumns.DISPLAY_NAME, file.name)
        v.put(MediaStore.MediaColumns.MIME_TYPE, f.mime)
        v.put(MediaStore.MediaColumns.RELATIVE_PATH, "Pictures/Halftone")
        v.put(MediaStore.MediaColumns.IS_PENDING, 1)
        val u = r.insert(MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY), v) ?: throw EditError("The picture couldn’t be saved to the gallery")
        try {
            copy(context, file, u)
            r.update(u, ContentValues().also { it.put(MediaStore.MediaColumns.IS_PENDING, 0) }, null, null)
        } catch (e: Exception) { r.delete(u, null, null); throw e }
    }
    fun copy(context: Context, file: File, to: Uri) {
        val out = context.contentResolver.openOutputStream(to, "wt") ?: throw EditError("The file couldn’t be saved there")
        out.use { o -> file.inputStream().use { it.copyTo(o) } }
    }
}
