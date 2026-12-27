package dev.hamzawi.halftone.io

import androidx.core.graphics.createBitmap
import android.app.ActivityManager
import android.content.Context
import android.graphics.BitmapFactory
import android.graphics.ColorSpace
import android.os.SharedMemory
import android.system.ErrnoException
import dev.hamzawi.halftone.core.Bitmap
import dev.hamzawi.halftone.core.EditError
import dev.hamzawi.halftone.core.ImageCodec
import java.io.InputStream
import java.io.OutputStream
import java.nio.ByteBuffer
import kotlin.math.min
import android.graphics.Bitmap as Picture

/** Pixels outside the Java heap. Android's own direct buffers live inside it, where a few layers would fill it. */
object SharedPixels : dev.hamzawi.halftone.core.PixelMemory.Source {
    override fun allocate(bytes: Int): ByteBuffer = try {
        // the mapping outlives the handle, and is dropped with the buffer
        SharedMemory.create("halftone", bytes).use { it.mapReadWrite() }
    } catch (_: ErrnoException) {
        throw EditError("There isn’t enough memory for this. Close other apps, or make the image smaller.")
    }
    override fun release(b: ByteBuffer) = SharedMemory.unmap(b)
}

/** What this device has room for. */
class Limits(context: Context) {
    private val memory = ActivityManager.MemoryInfo().also { context.getSystemService(ActivityManager::class.java).getMemoryInfo(it) }.totalMem
    /** Larger photos are scaled down to this when they are opened. */
    val photoPixels: Int = if (memory < 3_500_000_000) 12_000_000 else 24_000_000
    /** For undo, on top of the document itself. */
    val undoBytes: Long = min(500_000_000, memory / 16)
}

/** The same pixels as a system bitmap, which keeps its own copy of them. */
fun Bitmap.toPicture(): Picture = createBitmap(w, h).also { it.copyPixelsFromBuffer(buffer) }

/** The pixels of a system bitmap, which is recycled. */
fun Picture.toBitmap(): Bitmap {
    val p = if (config == Picture.Config.ARGB_8888) this else copy(Picture.Config.ARGB_8888, false).also { recycle() }
    val b = Bitmap(p.width, p.height)
    p.copyPixelsToBuffer(b.buffer)
    p.recycle()
    return b
}

/** PNG for project files. */
object PngCodec : ImageCodec {
    override fun encodePNG(b: Bitmap, out: OutputStream) {
        val p = b.toPicture()
        try { if (!p.compress(Picture.CompressFormat.PNG, 100, out)) throw EditError("The image couldn’t be encoded") } finally { p.recycle() }
    }
    override fun decode(input: InputStream): Bitmap {
        val o = BitmapFactory.Options()
        o.inPreferredColorSpace = ColorSpace.get(ColorSpace.Named.SRGB)
        return (BitmapFactory.decodeStream(input, null, o) ?: throw EditError("A layer in this project is damaged")).toBitmap()
    }
}
