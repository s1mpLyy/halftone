package dev.hamzawi.halftone.core

import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.asin
import kotlin.math.ceil
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin
import kotlin.math.sqrt
import kotlin.random.Random

public enum class FilterType(public val id: String, public val label: String, public val group: String, public vararg val params: ParamDef) {
    GAUSSIAN_BLUR("gaussianBlur", "Gaussian Blur", "Blur", ParamDef("radius", "Radius", 0.1, 250.0, 4.0, 0.1)),
    BOX_BLUR("boxBlur", "Box Blur", "Blur", ParamDef("radius", "Radius", 1, 250, 5)),
    MOTION_BLUR("motionBlur", "Motion Blur", "Blur", ParamDef("angle", "Angle", -180, 180, 0), ParamDef("distance", "Distance", 1, 500, 20)),
    UNSHARP("unsharp", "Unsharp Mask", "Sharpen", ParamDef("amount", "Amount %", 1, 500, 100), ParamDef("radius", "Radius", 0.1, 100.0, 1.5, 0.1), ParamDef("threshold", "Threshold", 0, 255, 0)),
    NOISE("noise", "Add Noise", "Noise", ParamDef("amount", "Amount %", 0.0, 400.0, 12.0, 0.5), ParamDef("gaussian", "Gaussian", 0, 1, 1), ParamDef("mono", "Monochromatic", 0, 1, 0)),
    PIXELATE("pixelate", "Mosaic", "Pixelate", ParamDef("size", "Cell size", 2, 200, 10)),
    TWIRL("twirl", "Twirl", "Distort", ParamDef("angle", "Angle", -999, 999, 50)),
    PINCH("pinch", "Pinch", "Distort", ParamDef("amount", "Amount %", -100, 100, 50)),
    SPHERIZE("spherize", "Spherize", "Distort", ParamDef("amount", "Amount %", -100, 100, 60)),
    WAVE("wave", "Wave", "Distort", ParamDef("amplitude", "Amplitude", 1, 200, 10), ParamDef("wavelength", "Wavelength", 2, 999, 80), ParamDef("vertical", "Vertical too", 0, 1, 1)),
    RIPPLE("ripple", "Ripple", "Distort", ParamDef("amplitude", "Amplitude", 1, 100, 6), ParamDef("wavelength", "Wavelength", 2, 200, 18));

    public val defaults: Map<String, Double> get() = params.associate { it.key to it.def }
    public companion object { public fun of(id: String?): FilterType? = entries.firstOrNull { it.id == id } }
}

// blur

/** Box radii whose three passes approximate a gaussian of this sigma. */
internal fun gaussRadii(sigma: Double): List<Int> {
    val n = 3.0
    var wl = sqrt(12 * sigma * sigma / n + 1).toInt()
    if (wl % 2 == 0) wl--
    val m = ((12 * sigma * sigma - n * wl * wl - 4 * n * wl - 3 * n) / (-4.0 * wl - 4)).roundInt()
    return (0..2).map { ((if (it < m) wl else wl + 2) - 1) / 2 }
}

/** Running-sum box blur along n steps of ch neighbouring samples; edges repeat. */
private fun boxLine(s: FloatArray, d: FloatArray, n: Int, ch: Int, r: Int, sum: DoubleArray) {
    val k = 1f / (2 * r + 1)
    sum.fill(0.0, 0, ch)
    for (i in -r..r) { val at = min(n - 1, max(0, i)) * ch; for (c in 0 until ch) sum[c] += s[at + c].toDouble() }
    for (x in 0 until n) {
        val o = x * ch
        val add = min(n - 1, x + r + 1) * ch
        val drop = max(0, x - r) * ch
        for (c in 0 until ch) { d[o + c] = sum[c].toFloat() * k; sum[c] += s[add + c].toDouble() - s[drop + c] }
    }
}

/** One channel of an image that is being blurred. */
private interface Plane {
    /** Reads n samples as 0..255. Each band uses its own [Scratch]. */
    fun read(x: Int, y: Int, n: Int, into: FloatArray, at: Int, t: Scratch)
    fun write(x: Int, y: Int, n: Int, from: FloatArray, at: Int, t: Scratch)
}
private class Scratch(n: Int) { val ints by lazy { IntArray(n) }; val bytes by lazy { ByteArray(n) } }

/** Blurs one channel in place. Rows go through a 16-bit buffer so slow gradients don't band. */
private fun blurPlane(p: Plane, w: Int, h: Int, radii: List<Int>) {
    val held = PixelMemory.allocate(w.toLong() * h * 2)
    val mid = held.asShortBuffer()
    parallelRows(h, 8) { from, to ->
        var a = FloatArray(w)
        var b = FloatArray(w)
        val sum = DoubleArray(1)
        val o = ShortArray(w)
        val t = Scratch(w)
        val m = mid.duplicate()
        for (y in from until to) {
            p.read(0, y, w, a, 0, t)
            for (r in radii) { boxLine(a, b, w, 1, r, sum); val c = a; a = b; b = c }
            for (x in 0 until w) o[x] = max(0f, min(65535f, a[x] * 256 + 0.5f)).toInt().toShort()
            m.position(y * w)
            m.put(o)
        }
    }
    // columns, a strip at a time so memory is read in order
    val strip = 32
    parallelRows((w + strip - 1) / strip, 2) { from, to ->
        var a = FloatArray(h * strip)
        var b = FloatArray(h * strip)
        val sum = DoubleArray(strip)
        val o = ShortArray(strip)
        val t = Scratch(strip)
        val m = mid.duplicate()
        for (s in from until to) {
            val x0 = s * strip
            val n = min(strip, w - x0)
            for (y in 0 until h) { m.position(y * w + x0); m.get(o, 0, n); for (i in 0 until n) a[y * n + i] = (o[i].toInt() and 0xFFFF) / 256f }
            for (r in radii) { boxLine(a, b, h, n, r, sum); val c = a; a = b; b = c }
            for (y in 0 until h) p.write(x0, y, n, a, y * n, t)
        }
    }
    PixelMemory.release(held)
}

private fun blur(b: Bitmap, radii: List<Int>) {
    val rs = radii.filter { it > 0 }
    if (rs.isEmpty()) return
    // one channel after another, which needs a quarter of the temporary memory
    for (c in 0 until 32 step 8) blurPlane(object : Plane {
        override fun read(x: Int, y: Int, n: Int, into: FloatArray, at: Int, t: Scratch) { b.read(x, y, n, t.ints); for (i in 0 until n) into[at + i] = (t.ints[i] ushr c and 255).toFloat() }
        override fun write(x: Int, y: Int, n: Int, from: FloatArray, at: Int, t: Scratch) {
            b.read(x, y, n, t.ints)
            for (i in 0 until n) t.ints[i] = t.ints[i] and (255 shl c).inv() or (u8(from[at + i]) shl c)
            b.write(x, y, n, t.ints)
        }
    }, b.w, b.h, rs)
}

/** Gaussian blur in place; [sigma] in pixels. Premultiplied pixels blur without dark fringes. */
public fun gaussianBlur(b: Bitmap, sigma: Double) { if (sigma >= 0.3) blur(b, gaussRadii(sigma)) }
public fun gaussianBlur(m: Mask, sigma: Double) {
    val rs = gaussRadii(sigma).filter { it > 0 }
    if (sigma < 0.3 || rs.isEmpty()) return
    blurPlane(object : Plane {
        override fun read(x: Int, y: Int, n: Int, into: FloatArray, at: Int, t: Scratch) { m.read(x, y, n, t.bytes); for (i in 0 until n) into[at + i] = (t.bytes[i].toInt() and 255).toFloat() }
        override fun write(x: Int, y: Int, n: Int, from: FloatArray, at: Int, t: Scratch) { for (i in 0 until n) t.bytes[i] = u8(from[at + i]).toByte(); m.write(x, y, n, t.bytes) }
    }, m.w, m.h, rs)
}

// sampling

/** Bilinear mix of four pixels, channel by channel. */
private fun bilinear(p00: Int, p10: Int, p01: Int, p11: Int, fx: Float, fy: Float): Int {
    var o = 0
    var c = 0
    while (c < 32) {
        val a = (p00 ushr c and 255).toFloat()
        val b = (p01 ushr c and 255).toFloat()
        val top = a + ((p10 ushr c and 255) - a) * fx
        val bottom = b + ((p11 ushr c and 255) - b) * fx
        o = o or (u8(top + (bottom - top) * fy) shl c)
        c += 8
    }
    return o
}

/** Bilinear sample with the edge repeated. */
internal fun sampleClamped(s: Bitmap, x0: Double, y0: Double): Int {
    val x = min(s.w - 1.0, max(0.0, x0))
    val y = min(s.h - 1.0, max(0.0, y0))
    val ix = min(max(0, s.w - 2), x.toInt())
    val iy = min(max(0, s.h - 2), y.toInt())
    val x1 = min(s.w - 1, ix + 1)
    val y1 = min(s.h - 1, iy + 1)
    return bilinear(s[ix, iy], s[x1, iy], s[ix, y1], s[x1, y1], (x - ix).toFloat(), (y - iy).toFloat())
}
/** Bilinear sample at a position in pixel-centre coordinates; outside the bitmap is transparent. */
internal fun sampleEdge(s: Bitmap, x: Double, y: Double): Int {
    if (!(x >= -1 && y >= -1 && x < s.w && y < s.h)) return 0
    val ix = (x + 1).toInt() - 1
    val iy = (y + 1).toInt() - 1
    val fx = (x - ix).toFloat()
    val fy = (y - iy).toFloat()
    val l = ix >= 0
    val t = iy >= 0
    if (fx < 1e-4f && fy < 1e-4f) return if (l && t) s[ix, iy] else 0
    val r = ix + 1 < s.w
    val b = iy + 1 < s.h
    return bilinear(if (l && t) s[ix, iy] else 0, if (r && t) s[ix + 1, iy] else 0, if (l && b) s[ix, iy + 1] else 0, if (r && b) s[ix + 1, iy + 1] else 0, fx, fy)
}

/** Where to sample for a pixel; one per band, so [x] and [y] can be reused. */
internal class Spot { var x = 0.0; var y = 0.0 }

/** [f] turns a pixel's position into the one it takes its colour from. */
private inline fun displaced(s: Bitmap, crossinline f: (Spot) -> Unit): Bitmap {
    val out = Bitmap(s.w, s.h)
    parallelRows(s.h) { from, to ->
        val row = IntArray(s.w)
        val p = Spot()
        for (y in from until to) {
            for (x in 0 until s.w) { p.x = x.toDouble(); p.y = y.toDouble(); f(p); row[x] = sampleClamped(s, p.x, p.y) }
            out.write(0, y, s.w, row)
        }
    }
    return out
}

/** Runs a filter and returns the result; the input is not changed. The same [seed] gives the same noise. */
public fun filtered(src: Bitmap, type: FilterType, params: Map<String, Double> = emptyMap(), seed: Long = Random.nextLong()): Bitmap {
    val all = type.defaults + params
    fun p(k: String) = all.getValue(k)
    val w = src.w
    val h = src.h
    val cx = w / 2.0
    val cy = h / 2.0
    val radius = min(w, h) / 2.0
    return when (type) {
        FilterType.GAUSSIAN_BLUR -> src.copy().also { gaussianBlur(it, p("radius")) }
        FilterType.BOX_BLUR -> src.copy().also { blur(it, listOf(p("radius").roundInt())) }
        FilterType.MOTION_BLUR -> motionBlur(src, p("angle") * PI / 180, max(1, p("distance").roundInt()))
        FilterType.UNSHARP -> {
            val amount = (p("amount") / 100).toFloat()
            val threshold = p("threshold").toFloat()
            val out = src.copy()
            gaussianBlur(out, p("radius"))
            out.mapRows { y, row ->
                val s = IntArray(w)
                src.read(0, y, w, s)
                for (x in 0 until w) {
                    val a = s[x] ushr 24
                    var o = a shl 24
                    var c = 0
                    while (c < 24) {
                        val v = s[x] shr c and 255
                        val d = (v - (row[x] shr c and 255)).toFloat()
                        o = o or ((if (abs(d) >= threshold) min(a, u8(v + d * amount)) else v) shl c)
                        c += 8
                    }
                    row[x] = o
                }
            }
            out
        }
        FilterType.NOISE -> {
            val amount = p("amount") / 100 * 128
            val gauss = p("gaussian") >= 0.5
            val mono = p("mono") >= 0.5
            val out = src.copy()
            out.mapRows { y, row ->
                // xorshift, seeded per row so the result doesn't depend on how rows are shared between threads
                var s = seed + y * -0x61C8864680B583EBL or 1
                fun next(): Double { s = s xor (s shl 13); s = s xor (s ushr 7); s = s xor (s shl 17); return (s ushr 11) / 9007199254740992.0 }
                repeat(8) { next() }
                fun rnd() = (if (gauss) (next() + next() + next() - 1.5) * 1.15 else next() * 2 - 1) * amount
                for (x in 0 until w) {
                    val a = row[x] ushr 24
                    if (a == 0) continue
                    val m = if (mono) rnd() else 0.0
                    var o = a shl 24
                    for (c in 0 until 24 step 8) o = o or (min(a, u8((row[x] shr c and 255) + (if (mono) m else rnd()) * a / 255)) shl c)
                    row[x] = o
                }
            }
            out
        }
        FilterType.PIXELATE -> pixelate(src, max(2, p("size").roundInt()))
        FilterType.TWIRL -> {
            val angle = p("angle") * PI / 180
            displaced(src) {
                val dx = it.x - cx
                val dy = it.y - cy
                val r = hypot(dx, dy)
                if (r < radius) {
                    val q = 1 - r / radius
                    val c = cos(angle * q * q)
                    val s = sin(angle * q * q)
                    it.x = cx + dx * c - dy * s
                    it.y = cy + dx * s + dy * c
                }
            }
        }
        FilterType.PINCH, FilterType.SPHERIZE -> {
            val amount = p("amount") / 100
            val pinch = type == FilterType.PINCH
            displaced(src) {
                val dx = it.x - cx
                val dy = it.y - cy
                val r = hypot(dx, dy) / radius
                if (r < 1 && r != 0.0) {
                    val m = if (pinch) 1 + amount * 0.6 * sin(PI * r) else 1 + amount * ((2 / PI) * asin(r) / r - 1)
                    it.x = cx + dx * m
                    it.y = cy + dy * m
                }
            }
        }
        FilterType.WAVE -> {
            val a = p("amplitude")
            val l = p("wavelength")
            val vertical = p("vertical") >= 0.5
            displaced(src) {
                val x = it.x
                it.x += a * sin(2 * PI * it.y / l)
                if (vertical) it.y += a * sin(2 * PI * x / l)
            }
        }
        FilterType.RIPPLE -> {
            val a = p("amplitude")
            val l = p("wavelength")
            displaced(src) {
                val dx = it.x - cx
                val dy = it.y - cy
                val r = max(1e-9, hypot(dx, dy))
                val o = a * sin(2 * PI * r / l)
                it.x += dx / r * o
                it.y += dy / r * o
            }
        }
    }
}

private fun motionBlur(src: Bitmap, angle: Double, n: Int): Bitmap {
    val out = Bitmap(src.w, src.h)
    val w = src.w
    val sx = IntArray(n + 1) { (cos(angle) * (it - n / 2.0)).roundInt() }
    val sy = IntArray(n + 1) { (-sin(angle) * (it - n / 2.0)).roundInt() }
    parallelRows(src.h, 4) { from, to ->
        val row = IntArray(w)
        val line = IntArray(w)
        val r = IntArray(w)
        val g = IntArray(w)
        val b = IntArray(w)
        val a = IntArray(w)
        for (y in from until to) {
            r.fill(0); g.fill(0); b.fill(0); a.fill(0)
            var held = -1
            for (k in 0..n) {
                val yy = min(src.h - 1, max(0, y + sy[k]))
                if (yy != held) { src.read(0, yy, w, line); held = yy }
                for (x in 0 until w) {
                    val p = line[min(w - 1, max(0, x + sx[k]))]
                    r[x] += p and 255; g[x] += p shr 8 and 255; b[x] += p shr 16 and 255; a[x] += p ushr 24
                }
            }
            val c = n + 1
            for (x in 0 until w) row[x] = rgba((r[x] + c / 2) / c, (g[x] + c / 2) / c, (b[x] + c / 2) / c, (a[x] + c / 2) / c)
            out.write(0, y, w, row)
        }
    }
    return out
}

private fun pixelate(src: Bitmap, s: Int): Bitmap {
    val w = src.w
    val out = Bitmap(w, src.h)
    val cells = (w + s - 1) / s
    parallelRows((src.h + s - 1) / s, 1) { from, to ->
        val row = IntArray(w)
        val sums = LongArray(cells * 4)
        for (cell in from until to) {
            val y0 = cell * s
            val y1 = min(src.h, y0 + s)
            sums.fill(0)
            for (y in y0 until y1) { src.read(0, y, w, row); for (x in 0 until w) { val at = x / s * 4; val p = row[x]; for (c in 0..3) sums[at + c] += (p ushr c * 8 and 255).toLong() } }
            for (i in 0 until cells) {
                val n = (min(w, (i + 1) * s) - i * s) * (y1 - y0)
                fun mean(c: Int) = ((sums[i * 4 + c] + n / 2) / n).toInt()
                row.fill(rgba(mean(0), mean(1), mean(2), mean(3)), i * s, min(w, (i + 1) * s))
            }
            for (y in y0 until y1) out.write(0, y, w, row)
        }
    }
    return out
}

/** A brush-driven displacement field, kept at reduced size so it stays quick on large photos. */
public class LiquifyField private constructor(private val w: Int, private val h: Int, private val scale: Double, private val fx: FloatArray, private val fy: FloatArray) {
    public enum class Tool { PUSH, TWIRL, PUCKER, BLOAT, RESTORE }

    /** A copy that can be applied in the background while this one keeps changing. */
    public fun copy(): LiquifyField = LiquifyField(w, h, scale, fx.copyOf(), fy.copyOf())
    public val isIdentity: Boolean get() = fx.all { it == 0f } && fy.all { it == 0f }

    private fun sample(f: FloatArray, x0: Double, y0: Double): Double {
        val x = x0.coerceIn(0.0, w - 1.001)
        val y = y0.coerceIn(0.0, h - 1.001)
        val ix = x.toInt()
        val iy = y.toInt()
        val ax = x - ix
        val ay = y - iy
        val i = iy * w + ix
        return (f[i] * (1 - ax) + f[i + 1] * ax) * (1 - ay) + (f[i + w] * (1 - ax) + f[i + w + 1] * ax) * ay
    }

    /** One dab at image position (x, y); (dx, dy) is the finger's movement, used by push. */
    public fun stamp(tool: Tool, x: Double, y: Double, dx: Double, dy: Double, size: Double, strength: Double) {
        val cx = x * scale
        val cy = y * scale
        val mx = dx * scale
        val my = dy * scale
        val r = max(1.0, size * scale / 2)
        val ox = if (tool == Tool.PUSH) fx.copyOf() else fx
        val oy = if (tool == Tool.PUSH) fy.copyOf() else fy
        for (yy in max(0, (cy - r).toInt())..min(h - 1, ceil(cy + r).toInt())) for (xx in max(0, (cx - r).toInt())..min(w - 1, ceil(cx + r).toInt())) {
            val px = xx - cx
            val py = yy - cy
            val dd = hypot(px, py) / r
            if (dd >= 1) continue
            val q = 1 - dd * dd
            val k = q * q * strength
            val i = yy * w + xx
            when (tool) {
                Tool.PUSH -> {
                    fx[i] = (sample(ox, xx - mx * k, yy - my * k) - mx * k).toFloat()
                    fy[i] = (sample(oy, xx - mx * k, yy - my * k) - my * k).toFloat()
                }
                Tool.BLOAT, Tool.PUCKER -> {
                    val s = if (tool == Tool.BLOAT) -0.08 else 0.08
                    fx[i] += (s * px * k).toFloat()
                    fy[i] += (s * py * k).toFloat()
                }
                Tool.TWIRL -> {
                    val a = 0.06 * k
                    val qx = px + fx[i]
                    val qy = py + fy[i]
                    fx[i] = (qx * cos(a) - qy * sin(a) - px).toFloat()
                    fy[i] = (qx * sin(a) + qy * cos(a) - py).toFloat()
                }
                Tool.RESTORE -> { fx[i] *= (1 - k * 0.3).toFloat(); fy[i] *= (1 - k * 0.3).toFloat() }
            }
        }
    }
    public fun applyTo(src: Bitmap): Bitmap = displaced(src) {
        val x = it.x * scale
        val y = it.y * scale
        it.x += sample(fx, x, y) / scale
        it.y += sample(fy, x, y) / scale
    }

    public companion object {
        public fun of(imageW: Int, imageH: Int, maxSide: Int = 720): LiquifyField {
            val scale = min(1.0, maxSide.toDouble() / max(imageW, imageH))
            val w = max(2, (imageW * scale).roundInt())
            val h = max(2, (imageH * scale).roundInt())
            return LiquifyField(w, h, scale, FloatArray(w * h), FloatArray(w * h))
        }
    }
}
