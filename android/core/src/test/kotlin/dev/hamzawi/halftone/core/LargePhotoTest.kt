package dev.hamzawi.halftone.core

import java.io.ByteArrayInputStream
import java.io.File
import java.io.OutputStream
import java.io.RandomAccessFile
import java.lang.management.ManagementFactory
import java.lang.management.MemoryType
import java.nio.channels.FileChannel
import kotlin.system.measureNanoTime
import kotlin.test.Test
import kotlin.test.assertTrue

/** A 24-megapixel photo must be editable within a phone's heap. Prints the time and the highest memory use of each step. */
class LargePhotoTest {
    private val heap = ManagementFactory.getMemoryPoolMXBeans().filter { it.type == MemoryType.HEAP }
    private val pixels = ManagementFactory.getPlatformMXBeans(java.lang.management.BufferPoolMXBean::class.java).first { it.name == "direct" }

    private fun step(name: String, run: () -> Unit) {
        System.gc()
        heap.forEach { it.resetPeakUsage() }
        val ms = measureNanoTime(run) / 1_000_000
        println("%-34s %5d ms, heap at most %3d MB, pixels after %4d MB".format(name, ms, heap.sumOf { it.peakUsage.used } shr 20, pixels.memoryUsed shr 20))
    }

    @Test fun editsLargePhoto() {
        val d = Doc(6000, 4000, "Large")
        val photo = Bitmap(d.w, d.h)
        photo.mapRows { y, row -> for (x in row.indices) row[x] = rgba(x * 255 / d.w, y * 255 / d.h, (x * 7 + y * 13 and 63) + 90, 255) }
        d.layers = listOf(Layer(LayerKind.RASTER, "Photo", photo))
        d.activeId = d.layers[0].id
        val folder = File.createTempFile("halftone", "").also { it.delete(); it.mkdir() }
        fun filter(t: FilterType, vararg p: Pair<String, Double>) = step(t.label) { d.applyToPixels(t.label, filtered(d.active!!.bitmap!!, t, p.toMap())); d.history.undo() }

        step("Draw the picture") { d.composite() }
        val screen = Bitmap(d.w, d.h)
        step("Draw 1024x1024 of it") { d.render(screen, IntRect(2000, 1500, 1024, 1024)) }
        for (t in listOf(AdjustType.LEVELS, AdjustType.HUE_SATURATION, AdjustType.CURVES)) { d.newAdjustmentLayer(t); d.activeId = d.layers[0].id }
        d.layers[3].adjust = d.layers[3].adjust!!.with("saturation", 30.0)
        d.layers[2].adjust = Adjustment(AdjustType.CURVES).withCurve("rgb", listOf(CurvePoint(0.0, 0.0), CurvePoint(90.0, 130.0), CurvePoint(255.0, 255.0)))
        step("Draw with three adjustments") { d.composite() }
        filter(FilterType.GAUSSIAN_BLUR, "radius" to 20.0)
        filter(FilterType.UNSHARP)
        filter(FilterType.TWIRL)
        step("Brush stroke") {
            val s = BufferStroke(d, d.active!!, Doc.Target.PIXELS, BrushSettings(size = 200.0), BufferStroke.Paint.Color(RGB.WHITE), LiveEdit.Op.PAINT)
            for (i in 0..60) s.add(StrokePoint(500.0 + i * 60, 800.0 + i * 30))
            s.commit(d, "Brush")
        }
        step("Spot healing") {
            val s = BufferStroke(d, d.active!!, Doc.Target.PIXELS, BrushSettings(size = 120.0), BufferStroke.Paint.Color(RGB.BLACK), LiveEdit.Op.PAINT)
            for (i in 0..5) s.add(StrokePoint(3000.0 + i * 20, 2000.0))
            s.commitHeal(d, "Spot Healing", spot = true)
        }
        step("Straighten by 3 degrees") { d.straighten(3.0); d.history.undo() }
        step("Half size") { d.resizeImage(3000, 2000); d.history.undo() }
        step("Select by colour") { d.select(Select.wand(d.composite(), 3000, 2000, 32.0, contiguous = true), "Magic Wand") }
        step("Fill the selection") { d.fill(RGB(200, 40, 60), 0.5); d.select(null, "Deselect") }
        val cache = Project.Cache(folder)
        val project = File(folder, "p.halftone")
        step("Save a project (uncompressed)") { project.outputStream().use { Project.encode(Project.snapshot(d, cache), it, RawCodec, cache) } }
        cache.clear()
        val psd = File(folder, "p.psd")
        step("Save a PSD") { psd.outputStream().use { PSD.write(d, it) } }
        step("Open the PSD") {
            RandomAccessFile(psd, "r").use { f -> assertTrue(difference(PSD.read(f.channel.map(FileChannel.MapMode.READ_ONLY, 0, f.length()), "p").doc.layers[0].bitmap!!, d.layers[0].bitmap!!).max <= 1) }
        }
        folder.deleteRecursively()
    }
}
