package dev.hamzawi.halftone.core

import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.io.OutputStream
import java.nio.ByteBuffer
import java.util.Base64
import kotlin.math.abs
import kotlin.math.max
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

/** Images as width, height and raw RGBA, so the tests need no PNG decoder. */
object RawCodec : ImageCodec {
    override fun encodePNG(b: Bitmap, out: OutputStream) {
        for (v in listOf(b.w, b.h)) { out.write(v shr 8); out.write(v) }
        val row = IntArray(b.w)
        val bytes = ByteArray(b.w * 4)
        for (y in 0 until b.h) {
            b.read(0, y, b.w, row)
            for (x in row.indices) { val p = unpremultiply(row[x]); for (c in 0..3) bytes[x * 4 + c] = (p ushr c * 8).toByte() }
            out.write(bytes)
        }
    }
    override fun decode(input: InputStream): Bitmap {
        val a = input.readBytes()
        if (a.size <= 4) throw EditError("bad image")
        fun u16(i: Int) = (a[i].toInt() and 255 shl 8) or (a[i + 1].toInt() and 255)
        return bitmap(a, 4, u16(0), u16(2))
    }
}
fun bitmap(a: ByteArray, from: Int, w: Int, h: Int): Bitmap {
    val b = Bitmap(w, h)
    for (i in 0 until w * h) { var p = 0; for (c in 0..3) p = p or (a[from + i * 4 + c].toInt() and 255 shl c * 8); b[i % w, i / w] = premultiply(p) }
    return b
}

/** The largest and the average difference between two images, compared premultiplied so invisible colours don't count. */
class Difference(val max: Int, val mean: Double)
fun difference(a: Bitmap, b: Bitmap): Difference {
    if (a.w != b.w || a.h != b.h) return Difference(999, 999.0)
    var m = 0
    var s = 0L
    for (y in 0 until a.h) for (x in 0 until a.w) for (c in 0..24 step 8) { val d = abs((a[x, y] ushr c and 255) - (b[x, y] ushr c and 255)); m = max(m, d); s += d }
    return Difference(m, s.toDouble() / a.byteCount)
}

/** The engine must give the same pictures as the web editor. The reference results are shared with the iOS app and come from scripts/ios-fixtures.mjs. */
class WebParityTest {
    private val web by lazy { JsonReader(fixture("web.json"), emptySet()) { null }.read() as Json }
    private fun fixture(n: String) = assertNotNull(javaClass.classLoader.getResourceAsStream(n), n)
    private fun image(s: Any?) = bitmap(Base64.getDecoder().decode(s as String), 0, (web["w"] as Double).toInt(), (web["h"] as Double).toInt())
    private fun items(k: String) = (web[k] as List<*>).map { it as Json }
    private fun project(c: Json) = Project.decode(ByteArrayInputStream(ByteArrayOutputStream().also { writeJson(it, c["project"]) }.toByteArray()), RawCodec)

    /** Collects every problem before failing, so one run shows all of them. */
    private class Checks {
        private val problems = ArrayList<String>()
        fun check(name: String, a: Bitmap, b: Bitmap, max: Int, mean: Double) {
            val d = difference(a, b)
            println("$name: max ${d.max}, mean ${d.mean}")
            if (d.max > max || d.mean > mean) problems += "$name: max ${d.max} (allowed $max), mean ${d.mean} (allowed $mean)"
        }
        fun finish(n: Int) { assertTrue(n > 0); assertTrue(problems.isEmpty(), problems.joinToString("\n")) }
    }

    @Test fun filters() {
        val src = image(web["picture"])
        val c = Checks()
        for (f in items("filters")) {
            val t = assertNotNull(FilterType.of(f["type"] as String))
            val params = (f["params"] as Json).entries.associate { it.key as String to it.value as Double }
            c.check(t.id, filtered(src, t, params), image(f["out"]), if (t == FilterType.UNSHARP) 12 else 4, 0.5)
        }
        c.finish(items("filters").size)
    }

    /** Where the engine differs on purpose, or a rounding step of one becomes a visible jump on a few edge pixels. */
    private val looser = mapOf(
        "adjust threshold" to (255 to 0.2), "adjust posterize" to (64 to 0.2), "adjust hueSaturation" to (40 to 0.2), // half-transparent pixels right at a step
        "clip and group" to (64 to 0.5), // the web editor fades the soft edge of a layer twice under a clipped adjustment
        // outlines are measured from the edge here, and stamped in circles there, which makes them a little bolder
        "style stroke" to (130 to 2.0), "style outerGlow" to (40 to 1.5), "style innerGlow" to (20 to 0.5), "style dropShadow" to (32 to 0.5), "psd" to (60 to 2.0),
    )

    @Test fun documents() {
        val c = Checks()
        for (x in items("cases")) {
            val name = x["name"] as String
            val (max, mean) = looser[name] ?: (5 to 0.5)
            c.check(name, project(x).composite(), image(x["out"]), max, mean)
        }
        c.finish(items("cases").size)
    }

    @Test fun psdFromWeb() {
        val r = PSD.read(ByteBuffer.wrap(fixture("web.psd").readBytes()), "web")
        assertEquals(emptyList(), r.warnings)
        assertEquals(listOf(20.0, 40.0), r.doc.guidesV)
        assertEquals(listOf(12.0), r.doc.guidesH)
        assertEquals("Grüppe", r.doc.layers.last().name)
        // it must hold the same document as the project file made from the same layers
        val want = project(items("cases").last())
        assertEquals(want.all.size, r.doc.all.size)
        r.doc.all.zip(want.all).forEach { (a, b) -> assertSame(a, b) }
        Checks().run { check("psd", r.doc.composite(), want.composite(), 4, 0.5); finish(1) }
    }
}

/** Checks that two layers have the same settings, within what a PSD can store. */
fun assertSame(a: Layer, b: Layer) {
    assertEquals(b.name, a.name)
    assertEquals(b.kind, a.kind, a.name)
    assertEquals(b.blend, a.blend, a.name)
    assertEquals(b.opacity, a.opacity, 0.003, a.name)
    assertEquals(b.visible, a.visible, a.name)
    assertEquals(b.clip, a.clip, a.name)
    assertEquals(b.mask != null, a.mask != null, a.name)
    assertEquals(b.adjust?.type, a.adjust?.type, a.name)
    assertEquals(b.adjust?.curves, a.adjust?.curves, a.name)
    for (p in a.adjust?.type?.params.orEmpty()) assertEquals(b.adjust!![p.key], a.adjust!![p.key], 0.02, "${a.name} ${p.key}")
    assertEquals(b.styles, a.styles, a.name)
}
