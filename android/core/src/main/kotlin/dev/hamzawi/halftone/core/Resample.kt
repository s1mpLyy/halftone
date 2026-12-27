package dev.hamzawi.halftone.core

import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.cos
import kotlin.math.floor
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin
import kotlin.math.sqrt

public data class Pt(val x: Double, val y: Double) {
    public fun distance(o: Pt): Double = hypot(x - o.x, y - o.y)
    public operator fun plus(o: Pt): Pt = Pt(x + o.x, y + o.y)
    public operator fun minus(o: Pt): Pt = Pt(x - o.x, y - o.y)
}

public class PlacedImage(public val bitmap: Bitmap, public val x: Int, public val y: Int)

/** x' = a x + c y + tx, y' = b x + d y + ty. */
public data class Affine(val a: Double = 1.0, val b: Double = 0.0, val c: Double = 0.0, val d: Double = 1.0, val tx: Double = 0.0, val ty: Double = 0.0) {
    /** [m] first, then this. */
    public fun after(m: Affine): Affine = Affine(a * m.a + c * m.b, b * m.a + d * m.b, a * m.c + c * m.d, b * m.c + d * m.d, a * m.tx + c * m.ty + tx, b * m.tx + d * m.ty + ty)
    public fun apply(p: Pt): Pt = Pt(a * p.x + c * p.y + tx, b * p.x + d * p.y + ty)
    public val det: Double get() = a * d - b * c
    public val inverse: Affine? get() { val k = det; return if (abs(k) < 1e-12) null else Affine(d / k, -b / k, -c / k, a / k, (c * ty - d * tx) / k, (b * tx - a * ty) / k) }
    /** Bounding rect of a transformed rect. */
    public fun bounds(x: Double, y: Double, w: Double, h: Double): IntRect = boundsOf(listOf(Pt(x, y), Pt(x + w, y), Pt(x, y + h), Pt(x + w, y + h)).map(::apply))
    internal val isWholeMove: Boolean get() = a == 1.0 && b == 0.0 && c == 0.0 && d == 1.0 && tx == tx.rounded() && ty == ty.rounded()

    public companion object {
        public fun translate(x: Double, y: Double): Affine = Affine(tx = x, ty = y)
        public fun scale(x: Double, y: Double): Affine = Affine(a = x, d = y)
        /** Degrees, clockwise on screen. Multiples of 90 are exact. */
        public fun rotate(deg: Double): Affine {
            val q = deg / 90
            if (q == q.rounded()) {
                val i = (q % 4 + 4).toInt() % 4
                val c = doubleArrayOf(1.0, 0.0, -1.0, 0.0)[i]
                val s = doubleArrayOf(0.0, 1.0, 0.0, -1.0)[i]
                return Affine(c, s, -s, c)
            }
            val r = deg * PI / 180
            return Affine(cos(r), sin(r), -sin(r), cos(r))
        }
    }
}

internal fun boundsOf(p: List<Pt>): IntRect {
    // a hair of slack so 100.0000001 doesn't become 101
    val e = 1e-6
    val x0 = floor(p.minOf { it.x } + e).toInt()
    val y0 = floor(p.minOf { it.y } + e).toInt()
    return IntRect(x0, y0, max(1, ceil(p.maxOf { it.x } - e).toInt() - x0), max(1, ceil(p.maxOf { it.y } - e).toInt() - y0))
}

/** Halves a bitmap with a 2x2 average. [dx] and [dy] (0 or 1) move it right and down by a pixel first; its edges stay solid. */
internal fun halved(s: Bitmap, dx: Int = 0, dy: Int = 0): Bitmap {
    val o = Bitmap((s.w + dx + 1) / 2, (s.h + dy + 1) / 2)
    parallelRows(o.h) { from, to ->
        val a = IntArray(s.w)
        val b = IntArray(s.w)
        val row = IntArray(o.w)
        for (y in from until to) {
            s.read(0, max(0, y * 2 - dy), s.w, a)
            s.read(0, min(s.h - 1, y * 2 + 1 - dy), s.w, b)
            for (x in 0 until o.w) {
                val x0 = max(0, x * 2 - dx)
                val x1 = min(s.w - 1, x * 2 + 1 - dx)
                val m = 0xFF00FF
                val lo = (a[x0] and m) + (a[x1] and m) + (b[x0] and m) + (b[x1] and m) + 0x20002
                val hi = (a[x0] ushr 8 and m) + (a[x1] ushr 8 and m) + (b[x0] ushr 8 and m) + (b[x1] ushr 8 and m) + 0x20002
                row[x] = (lo ushr 2 and m) or ((hi ushr 2 and m) shl 8)
            }
            o.write(0, y, o.w, row)
        }
    }
    return o
}

/** Resizes to exactly w x h, averaging when shrinking. */
public fun resized(src: Bitmap, w: Int, h: Int, smooth: Boolean = true): Bitmap {
    val o = Bitmap(w, h)
    var s = src
    if (smooth) while (s.w >= o.w * 2 && s.h >= o.h * 2) s = halved(s)
    if (s.w == o.w && s.h == o.h) return if (s === src) src.copy() else s
    val kx = s.w.toDouble() / o.w
    val ky = s.h.toDouble() / o.h
    o.mapRows { y, row ->
        val sy = (y + 0.5) * ky
        for (x in row.indices) {
            val sx = (x + 0.5) * kx
            row[x] = if (smooth) sampleClamped(s, sx - 0.5, sy - 0.5) else s[min(s.w - 1, sx.toInt()), min(s.h - 1, sy.toInt())]
        }
    }
    return o
}

/** Draws [src], whose corner is at (x, y), through [m], and returns the pixels inside [clip]. */
public fun transformed(src: Bitmap, x: Int, y: Int, m: Affine, clip: IntRect, smooth: Boolean = true): PlacedImage? {
    if (m.isWholeMove) { // only needs a copy
        val f = IntRect(x + m.tx.toInt(), y + m.ty.toInt(), src.w, src.h)
        val i = f.intersection(clip) ?: return null
        return PlacedImage(src.crop(i.offset(-f.x, -f.y)), i.x, i.y)
    }
    val r = m.bounds(x.toDouble(), y.toDouble(), src.w.toDouble(), src.h.toDouble()).inset(-1).intersection(clip) ?: return null
    val inv = m.inverse ?: return null
    var s = src
    var toSrc = Affine.translate(-x.toDouble(), -y.toDouble())
    var scale = sqrt(abs(m.det))
    if (smooth) while (scale < 0.5 && s.w > 1 && s.h > 1) { s = halved(s); toSrc = Affine.scale(0.5, 0.5).after(toSrc); scale *= 2 }
    val t = toSrc.after(inv)
    val o = Bitmap(r.w, r.h)
    o.mapRows { yy, row ->
        val py = yy + r.y + 0.5
        for (xx in row.indices) {
            val px = xx + r.x + 0.5
            val sx = t.a * px + t.c * py + t.tx
            val sy = t.b * px + t.d * py + t.ty
            row[xx] = if (smooth) sampleEdge(s, sx - 0.5, sy - 0.5) else if (sx >= 0 && sy >= 0 && sx < s.w && sy < s.h) s[sx.toInt(), sy.toInt()] else 0
        }
    }
    return PlacedImage(o, r.x, r.y)
}

/** Maps the unit square onto four corners (clockwise from the top left). */
public class Homography private constructor(internal val m: DoubleArray) {
    public fun apply(u: Double, v: Double): Pt { val w = m[6] * u + m[7] * v + m[8]; return Pt((m[0] * u + m[1] * v + m[2]) / w, (m[3] * u + m[4] * v + m[5]) / w) }
    internal val inverse: Homography? get() {
        val a = m[0]
        val b = m[1]
        val c = m[2]
        val d = m[3]
        val e = m[4]
        val f = m[5]
        val g = m[6]
        val h = m[7]
        val i = m[8]
        val det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g)
        if (abs(det) < 1e-12) return null
        val r = doubleArrayOf(e * i - f * h, c * h - b * i, b * f - c * e, f * g - d * i, a * i - c * g, c * d - a * f, d * h - e * g, b * g - a * h, a * e - b * d)
        return Homography(DoubleArray(9) { r[it] / det })
    }
    public companion object {
        public fun of(q: List<Pt>): Homography {
            val sx = q[0].x - q[1].x + q[2].x - q[3].x
            val sy = q[0].y - q[1].y + q[2].y - q[3].y
            val dx1 = q[1].x - q[2].x
            val dx2 = q[3].x - q[2].x
            val dy1 = q[1].y - q[2].y
            val dy2 = q[3].y - q[2].y
            val den = (dx1 * dy2 - dx2 * dy1).let { if (it == 0.0) 1e-9 else it }
            val g = (sx * dy2 - dx2 * sy) / den
            val h = (dx1 * sy - sx * dy1) / den
            return Homography(doubleArrayOf(q[1].x - q[0].x + g * q[1].x, q[3].x - q[0].x + h * q[3].x, q[0].x, q[1].y - q[0].y + g * q[1].y, q[3].y - q[0].y + h * q[3].y, q[0].y, g, h, 1.0))
        }
    }
}

/** Stretches [src] onto a quad with perspective. */
public fun perspective(src: Bitmap, quad: List<Pt>, clip: IntRect): PlacedImage? {
    val m = Homography.of(quad).inverse?.m ?: return null
    val r = boundsOf(quad).inset(-1).intersection(clip) ?: return null
    val o = Bitmap(r.w, r.h)
    o.mapRows { yy, row ->
        val y = yy + r.y + 0.5
        for (xx in row.indices) {
            val x = xx + r.x + 0.5
            val k = m[6] * x + m[7] * y + m[8]
            row[xx] = sampleEdge(src, (m[0] * x + m[1] * y + m[2]) / k * src.w - 0.5, (m[3] * x + m[4] * y + m[5]) / k * src.h - 0.5)
        }
    }
    return PlacedImage(o, r.x, r.y)
}

/** Point of a 4x4 Bezier patch (row major control points). */
public fun bezierPatch(cp: List<Pt>, u: Double, v: Double): Pt {
    fun b(t: Double): DoubleArray { val s = 1 - t; return doubleArrayOf(s * s * s, 3 * t * s * s, 3 * t * t * s, t * t * t) }
    val bu = b(u)
    val bv = b(v)
    var x = 0.0
    var y = 0.0
    for (j in 0..3) for (i in 0..3) { val k = bu[i] * bv[j]; x += cp[j * 4 + i].x * k; y += cp[j * 4 + i].y * k }
    return Pt(x, y)
}

/** Bends [src] over a 4x4 Bezier patch, as a mesh of n x n cells. */
public fun warped(src: Bitmap, cp: List<Pt>, clip: IntRect, n: Int = 24): PlacedImage? {
    val g = (0..n).map { j -> (0..n).map { i -> bezierPatch(cp, i.toDouble() / n, j.toDouble() / n) } }
    val r = boundsOf(g.flatten()).inset(-1).intersection(clip) ?: return null
    val o = Bitmap(r.w, r.h)
    val cw = src.w.toDouble() / n
    val ch = src.h.toDouble() / n
    fun triangle(d0: Pt, d1: Pt, d2: Pt, s0: Pt, s1: Pt, s2: Pt) {
        val e1 = d1 - d0
        val e2 = d2 - d0
        val det = e1.x * e2.y - e2.x * e1.y
        if (abs(det) < 1e-9) return
        val b = boundsOf(listOf(d0, d1, d2)).intersection(r) ?: return
        val f1 = s1 - s0
        val f2 = s2 - s0
        val eps = -1e-7
        for (y in b.y until b.maxY) for (x in b.x until b.maxX) {
            val px = x + 0.5 - d0.x
            val py = y + 0.5 - d0.y
            val u = (px * e2.y - e2.x * py) / det
            val v = (e1.x * py - px * e1.y) / det
            if (u < eps || v < eps || u + v > 1 - eps) continue
            o[x - r.x, y - r.y] = sampleClamped(src, s0.x + f1.x * u + f2.x * v - 0.5, s0.y + f1.y * u + f2.y * v - 0.5)
        }
    }
    for (j in 0 until n) for (i in 0 until n) {
        fun s(i: Int, j: Int) = Pt(i * cw, j * ch)
        triangle(g[j][i], g[j][i + 1], g[j + 1][i + 1], s(i, j), s(i + 1, j), s(i + 1, j + 1))
        triangle(g[j][i], g[j + 1][i + 1], g[j + 1][i], s(i, j), s(i + 1, j + 1), s(i, j + 1))
    }
    return PlacedImage(o, r.x, r.y)
}
