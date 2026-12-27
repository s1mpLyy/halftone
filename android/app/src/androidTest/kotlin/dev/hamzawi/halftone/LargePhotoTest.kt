package dev.hamzawi.halftone

import android.os.Debug
import android.util.Log
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import dev.hamzawi.halftone.core.AdjustType
import dev.hamzawi.halftone.core.Bitmap
import dev.hamzawi.halftone.core.Doc
import dev.hamzawi.halftone.core.FilterType
import dev.hamzawi.halftone.core.IntRect
import dev.hamzawi.halftone.core.Layer
import dev.hamzawi.halftone.core.LayerKind
import dev.hamzawi.halftone.core.PSD
import dev.hamzawi.halftone.core.Project
import dev.hamzawi.halftone.core.applyToPixels
import dev.hamzawi.halftone.core.crop
import dev.hamzawi.halftone.core.filtered
import dev.hamzawi.halftone.core.newAdjustmentLayer
import dev.hamzawi.halftone.core.resizeImage
import dev.hamzawi.halftone.io.PngCodec
import java.io.File
import java.io.RandomAccessFile
import java.nio.channels.FileChannel
import kotlin.system.measureNanoTime

import kotlin.test.assertEquals
import kotlin.test.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

/** Common edits on a 24-megapixel photo with Android's own runtime. Writes the time and memory of each to the log as "halftone-speed". */
@RunWith(AndroidJUnit4::class)
class LargePhotoTest {
    private fun pss() = Debug.MemoryInfo().also { Debug.getMemoryInfo(it) }.totalPss / 1024
    private fun heap() = Runtime.getRuntime().let { (it.totalMemory() - it.freeMemory()) shr 20 }

    private fun step(name: String, times: Int = 1, run: () -> Unit) {
        System.gc()
        val ms = (1..times).minOf { measureNanoTime(run) / 1_000_000 }
        Log.i("halftone-speed", "%-36s %5d ms, heap %3d MB, whole app %4d MB".format(name, ms, heap(), pss()))
    }

    @Test fun editsLargePhoto() {
        val r = Runtime.getRuntime()
        Log.i("halftone-speed", "${android.os.Build.MODEL}, Android ${android.os.Build.VERSION.RELEASE}, ${r.availableProcessors()} cores, heap limit ${r.maxMemory() shr 20} MB")
        val d = Doc(6000, 4000, "Large")
        val photo = Bitmap(d.w, d.h)
        val row = IntArray(d.w)
        for (y in 0 until d.h) { for (x in row.indices) row[x] = (x * 255 / d.w) or (y * 255 / d.h shl 8) or ((x * 7 + y * 13 and 63) + 90 shl 16) or (255 shl 24); photo.write(0, y, d.w, row) }
        d.layers = listOf(Layer(LayerKind.RASTER, "Photo", photo))
        d.activeId = d.layers[0].id
        fun screen(level: Int) { val b = d.reducedBounds(level); d.renderReduced(Bitmap(b.w, b.h), 0, 0, level) }

        step("Draw the whole picture", 3) { d.composite() }
        step("Draw it at screen size, first time") { screen(2) }
        step("Draw it at screen size", 5) { screen(2) }
        for (t in listOf(AdjustType.LEVELS, AdjustType.HUE_SATURATION, AdjustType.VIBRANCE)) { d.newAdjustmentLayer(t); d.activeId = d.layers[0].id }
        for (l in d.layers.drop(1)) l.adjust = l.adjust!!.with(l.adjust!!.type.params[1].key, 30.0).let { if (it.type == AdjustType.LEVELS) it.with("gamma", 1.3) else it }
        step("Whole picture, three adjustments", 3) { d.composite() }
        step("Screen size, three adjustments", 5) { screen(2) }
        for (t in listOf(FilterType.GAUSSIAN_BLUR, FilterType.UNSHARP, FilterType.TWIRL)) step(t.label) { d.applyToPixels(t.label, filtered(d.active!!.bitmap!!, t)); d.history.undo() }
        step("Crop and straighten") { d.crop(IntRect(200, 200, 5000, 3300), 3.0); d.history.undo() }
        step("Half size") { d.resizeImage(3000, 2000); d.history.undo() }

        val folder = File(InstrumentationRegistry.getInstrumentation().targetContext.cacheDir, "speed").also { it.mkdirs() }
        val cache = Project.Cache(folder)
        val file = File(folder, "p.halftone")
        step("Save a project") { file.outputStream().use { Project.encode(Project.snapshot(d, cache), it, PngCodec, cache) } }
        step("Save it again") { file.outputStream().use { Project.encode(Project.snapshot(d, cache), it, PngCodec, cache) } }
        step("Open the project") { assertTrue(file.inputStream().use { Project.decode(it, PngCodec) }.layers[0].bitmap!!.samePixels(photo)) }
        val psd = File(folder, "p.psd")
        step("Save a PSD") { psd.outputStream().buffered().use { PSD.write(d, it) } }
        step("Open the PSD") { RandomAccessFile(psd, "r").use { f -> assertEquals(4, PSD.read(f.channel.map(FileChannel.MapMode.READ_ONLY, 0, f.length()), "p").doc.layers.size) } }
        folder.deleteRecursively()
    }
}
