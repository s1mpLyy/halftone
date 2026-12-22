package dev.hamzawi.halftone.core

import java.util.concurrent.ConcurrentLinkedQueue
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sqrt

/** A stroke or preview shown on a layer before it is committed. */
public class LiveEdit(public val layerId: Int, public val target: Doc.Target = Doc.Target.PIXELS) {
    public enum class Op { PAINT, ERASE, ATOP }
    /** Document-sized stroke buffer. For masks only its alpha counts: paint reveals, erase hides. */
    public var stroke: Bitmap? = null
    public var alpha: Double = 1.0
    public var op: Op = Op.PAINT
    /** Limits the stroke to the selection. */
    public var clip: Mask? = null
    /** Shown instead of the layer's own pixels, placed at (replaceX, replaceY). */
    public var replace: Bitmap? = null
    public var replaceX: Int = 0
    public var replaceY: Int = 0
}

/** [hideId] is a layer left out of the result. */
public class RenderOptions(public val live: LiveEdit? = null, public val hideId: Int? = null)

private const val TILE = 256

/** A tile-sized scratch image. Everything below works on one tile at a time, on one thread. */
private class Surface(val r: IntRect, val px: IntArray) {
    val count get() = r.w * r.h
    fun at(x: Int, y: Int) = (y - r.y) * r.w + x - r.x
    fun copy(): Surface { val s = surface(r, false); px.copyInto(s.px, 0, 0, count); return s }
    /** Hands the array to the next tile; the surface must not be used afterwards. */
    fun recycle() { spare.add(px) }

    companion object {
        private val spare = ConcurrentLinkedQueue<IntArray>()
        fun surface(r: IntRect, clear: Boolean = true): Surface {
            val s = Surface(r, spare.poll() ?: IntArray(TILE * TILE))
            if (clear) s.px.fill(0, 0, s.count)
            return s
        }
    }
}

/**
 * Draws a list of layers. With a [level] above 0 everything is drawn from images halved that many times, so areas, layer
 * positions and tiles are in pixels of that smaller picture.
 */
internal class Renderer(private val doc: Doc, private val o: RenderOptions, private val level: Int = 0) {
    private val cache = doc.styleCache
    private val mips = doc.mips

    /** Draws [area]; the corner of [out] is at (ox, oy). */
    fun render(list: List<Layer>, out: Bitmap, area: IntRect, ox: Int = 0, oy: Int = 0) {
        val region = area.intersection(doc.reducedBounds(level)) ?: return
        prepareStyles(list)
        val nx = (region.w + TILE - 1) / TILE
        val ny = (region.h + TILE - 1) / TILE
        parallel(nx * ny) { i ->
            val x = region.x + i % nx * TILE
            val y = region.y + i / nx * TILE
            val s = Surface.surface(IntRect(x, y, min(TILE, region.maxX - x), min(TILE, region.maxY - y)))
            composite(list, s)
            for (yy in y until s.r.maxY) out.write(x - ox, yy - oy, s.r.w, s.px, s.at(x, yy))
            s.recycle()
        }
    }

    private fun shown(l: Layer) = l.visible && l.id != o.hideId

    /** Styles depend on the whole layer, so they are drawn once up front and shared by all tiles. */
    private fun prepareStyles(list: List<Layer>) {
        for (l in list) if (shown(l)) {
            l.adjust?.let { cache.prepareKernel(l, it) }
            if (l.isGroup) prepareStyles(l.children)
            if (l.hasStyles) cache.update(doc, l, o)
        }
    }

    private fun composite(list: List<Layer>, t: Surface) {
        var i = 0
        while (i < list.size) {
            val l = list[i++]
            val adjusts = l.kind == LayerKind.ADJUSTMENT
            // layers clipped to this one sit directly above it
            val first = i
            if (!adjusts) while (i < list.size && list[i].clip) i++
            if (!shown(l)) continue
            if (adjusts) { adjust(l, t, null); continue }
            val s = surface(l, t.r) ?: continue
            val clipped = list.subList(first, i).filter(::shown)
            if (clipped.isNotEmpty()) {
                val base = s.copy()
                for (c in clipped) {
                    if (c.kind == LayerKind.ADJUSTMENT) { adjust(c, s, base); continue }
                    val cs = surface(c, t.r) ?: continue
                    for (k in 0 until s.count) cs.px[k] = mulPixel(cs.px[k], base.px[k] ushr 24)
                    blend(cs, s, c.blend, c.opacity, c.blend == BlendMode.NORMAL)
                    cs.recycle()
                }
                // clipped layers never extend past the base
                for (k in 0 until s.count) if (base.px[k] ushr 24 == 0) s.px[k] = 0
                base.recycle()
            }
            blend(s, t, l.blend, l.opacity, false)
            s.recycle()
        }
    }

    /** A layer with its styles and mask, or null when nothing of it is in [r]. */
    private fun surface(l: Layer, r: IntRect): Surface? {
        val s = Surface.surface(r)
        val styled = if (l.hasStyles) cache.result(l) else null
        if (l.isGroup) composite(l.children, s) else if (!content(l, s) && styled == null) { s.recycle(); return null }
        var out = s
        if (styled != null) {
            out = Surface.surface(r)
            styled.under?.let { place(reduced(it.bitmap, it.x, it.y), out) }
            blend(s, out, BlendMode.NORMAL, 1.0, false)
            styled.over?.let { place(reduced(it.bitmap, it.x, it.y), out) }
            s.recycle()
        }
        applyMask(l, out)
        return out
    }

    /** Draws a layer's pixels and any live stroke. Returns false if the tile stays empty. */
    private fun content(l: Layer, s: Surface): Boolean {
        val live = o.live?.takeIf { it.layerId == l.id && it.target == Doc.Target.PIXELS }
        val shown = live?.replace?.let { reduced(it, live.replaceX, live.replaceY) } ?: l.bitmap?.let { reduced(it, l.x, l.y) }
        val b = shown?.bitmap
        val ox = shown?.x ?: 0
        val oy = shown?.y ?: 0
        val r = s.r
        var any = false
        val i = b?.let { IntRect(ox, oy, it.w, it.h).intersection(r) }
        if (i != null) {
            for (y in i.y until i.maxY) b.read(i.x - ox, y - oy, i.w, s.px, s.at(i.x, y))
            any = true
        }
        val stroke = live?.stroke
        if (stroke != null) {
            val st = IntArray(r.w)
            val clip = live.clip?.let { ByteArray(r.w) }
            for (y in r.y until r.maxY) {
                readSparse(stroke, r.x, y, st)
                if (clip != null) readSparse(live.clip!!, r.x, y, clip)
                strokeRow(st, s.px, s.at(r.x, y), r.w, live.op, live.alpha, clip)
            }
            any = true
        }
        return any
    }

    private fun reduced(b: Bitmap, x: Int, y: Int) = if (level == 0) PlacedImage(b, x, y) else mips.of(b, x, y, level)
    /** Every 2^level-th pixel of a row: enough for a stroke that is still being drawn, and nothing has to be halved for it. */
    private fun readSparse(b: Bitmap, x: Int, y: Int, into: IntArray) {
        if (level == 0) return b.read(x, y, into.size, into)
        for (i in into.indices) into[i] = b[x + i shl level, y shl level]
    }
    private fun readSparse(m: Mask, x: Int, y: Int, into: ByteArray) {
        if (level == 0) return m.read(x, y, into.size, into)
        for (i in into.indices) into[i] = m[x + i shl level, y shl level].toByte()
    }

    private fun applyMask(l: Layer, s: Surface) {
        val m = l.mask ?: return
        if (!l.maskEnabled) return
        forMaskRows(l, m, s.r) { y, row ->
            val at = s.at(s.r.x, y)
            for (x in 0 until s.r.w) { val a = row[x].toInt() and 255; if (a != 255) s.px[at + x] = mulPixel(s.px[at + x], a) }
        }
    }
    /** Mask rows for a tile, with a live mask stroke already applied. */
    private inline fun forMaskRows(l: Layer, m: Mask, r: IntRect, f: (Int, ByteArray) -> Unit) {
        val live = o.live?.takeIf { it.layerId == l.id && it.target == Doc.Target.MASK && it.stroke != null }
        val row = ByteArray(r.w)
        val st = if (live != null) IntArray(r.w) else null
        val clip = live?.clip?.let { ByteArray(r.w) }
        val shown = if (level == 0) m else mips.of(m, level)
        for (y in r.y until r.maxY) {
            shown.read(r.x, y, r.w, row)
            if (live != null && st != null) {
                readSparse(live.stroke!!, r.x, y, st)
                if (clip != null) readSparse(live.clip!!, r.x, y, clip)
                maskStrokeRow(st, row, r.w, live.op, live.alpha, clip)
            }
            f(y, row)
        }
    }

    private fun adjust(l: Layer, t: Surface, base: Surface?) {
        val k = cache.kernel(l) ?: return
        if (l.opacity <= 0) return
        val n = t.r.w
        val buf = IntArray(n)
        val orig = IntArray(n)
        val op = l.opacity.toFloat()
        fun row(y: Int, mask: ByteArray?) {
            val at = t.at(t.r.x, y)
            for (x in 0 until n) buf[x] = unpremultiply(t.px[at + x])
            buf.copyInto(orig)
            k.run(buf, n)
            for (x in 0 until n) {
                val a = t.px[at + x] ushr 24
                if (a == 0) continue
                var f = op
                if (mask != null) f *= (mask[x].toInt() and 255) / 255f
                if (base != null) f *= (base.px[at + x] ushr 24) / 255f
                if (f <= 0) continue
                t.px[at + x] = premultiply(if (f >= 1) buf[x] else mix(orig[x], buf[x], f))
            }
        }
        val m = l.mask
        if (m != null && l.maskEnabled) forMaskRows(l, m, t.r) { y, r -> row(y, r) } else for (y in t.r.y until t.r.maxY) row(y, null)
    }
}

/** From colour [a] to [b] by [f]; the alpha of [a] stays. */
private fun mix(a: Int, b: Int, f: Float): Int {
    fun c(s: Int): Int { val v = a shr s and 255; return u8(v + ((b shr s and 255) - v) * f) shl s }
    return c(0) or c(8) or c(16) or (a and (255 shl 24))
}

/** Applies a stroke row to layer pixels. [clip] is the selection. */
internal fun strokeRow(st: IntArray, d: IntArray, at: Int, n: Int, op: LiveEdit.Op, alpha: Double, clip: ByteArray?) {
    val al = u8(alpha * 255)
    for (x in 0 until n) {
        if (st[x] ushr 24 == 0) continue
        val k = if (clip == null) al else mul255(al, clip[x].toInt() and 255)
        if (k == 0) continue
        val s = if (k == 255) st[x] else mulPixel(st[x], k)
        val i = at + x
        d[i] = when (op) {
            LiveEdit.Op.PAINT -> over(s, d[i])
            LiveEdit.Op.ERASE -> mulPixel(d[i], 255 - (s ushr 24))
            LiveEdit.Op.ATOP -> atop(s, d[i])
        }
    }
}
internal fun maskStrokeRow(st: IntArray, d: ByteArray, n: Int, op: LiveEdit.Op, alpha: Double, clip: ByteArray?) {
    val al = u8(alpha * 255)
    for (x in 0 until n) {
        var a = mul255(st[x] ushr 24, al)
        if (clip != null) a = mul255(a, clip[x].toInt() and 255)
        if (a == 0) continue
        val v = mul255(d[x].toInt() and 255, 255 - a)
        d[x] = (if (op == LiveEdit.Op.ERASE) v else a + v).toByte()
    }
}

private fun place(p: PlacedImage, t: Surface) {
    val i = IntRect(p.x, p.y, p.bitmap.w, p.bitmap.h).intersection(t.r) ?: return
    val row = IntArray(i.w)
    for (y in i.y until i.maxY) {
        p.bitmap.read(i.x - p.x, y - p.y, i.w, row)
        val at = t.at(i.x, y)
        for (x in 0 until i.w) if (row[x] != 0) t.px[at + x] = over(row[x], t.px[at + x])
    }
}

private fun hard(s: Float, d: Float, sa: Float, da: Float) = if (2 * s <= sa) 2 * s * d else sa * da - 2 * (da - d) * (sa - s)

private fun blend(src: Surface, dst: Surface, mode: BlendMode, opacity: Double, atop: Boolean) {
    val n = src.count
    val sp = src.px
    val dp = dst.px
    val op = u8(opacity * 255)
    if (op == 0) return
    if (mode == BlendMode.NORMAL) {
        for (i in 0 until n) {
            var s = sp[i]
            if (s == 0) continue
            if (op != 255) s = mulPixel(s, op)
            dp[i] = if (atop) atop(s, dp[i]) else over(s, dp[i])
        }
        return
    }
    val k = opacity.toFloat()
    /** f(s, d, sa, da) on premultiplied values gives sa*da*B(s/sa, d/da); the uncovered parts are added here. */
    fun each(f: Mix) {
        for (i in 0 until n) {
            val s = sp[i]
            if (s ushr 24 == 0) continue
            val d = dp[i]
            val sa = (s ushr 24) / 255f * k
            val da = (d ushr 24) / 255f
            val a = u8((sa + da - sa * da) * 255)
            var p = a shl 24
            var c = 0
            while (c < 24) {
                val sc = (s shr c and 255) / 255f * k
                val dc = (d shr c and 255) / 255f
                p = p or (min(a, u8((sc * (1 - da) + dc * (1 - sa) + f.of(sc, dc, sa, da)) * 255)) shl c)
                c += 8
            }
            dp[i] = p
        }
    }
    when (mode) {
        BlendMode.NORMAL -> {}
        BlendMode.MULTIPLY -> each { s, d, _, _ -> s * d }
        BlendMode.SCREEN -> each { s, d, sa, da -> s * da + d * sa - s * d }
        BlendMode.DARKEN -> each { s, d, sa, da -> min(s * da, d * sa) }
        BlendMode.LIGHTEN -> each { s, d, sa, da -> max(s * da, d * sa) }
        BlendMode.DIFFERENCE -> each { s, d, sa, da -> abs(s * da - d * sa) }
        BlendMode.EXCLUSION -> each { s, d, sa, da -> s * da + d * sa - 2 * s * d }
        BlendMode.HARD_LIGHT -> each(::hard)
        BlendMode.OVERLAY -> each { s, d, sa, da -> hard(d, s, da, sa) }
        BlendMode.COLOR_DODGE -> each { s, d, sa, da -> if (d <= 0) 0f else if (s >= sa) sa * da else min(sa * da, d * sa * sa / (sa - s)) }
        BlendMode.COLOR_BURN -> each { s, d, sa, da -> if (d >= da) sa * da else if (s <= 0) 0f else sa * da - min(sa * da, (da - d) * sa * sa / s) }
        BlendMode.SOFT_LIGHT -> each { s, d, sa, da ->
            if (da <= 0) 0f else {
                val cs = s / sa
                val cb = d / da
                val v = if (cs <= 0.5f) cb - (1 - 2 * cs) * cb * (1 - cb) else cb + (2 * cs - 1) * ((if (cb <= 0.25f) ((16 * cb - 12) * cb + 4) * cb else sqrt(cb)) - cb)
                v * sa * da
            }
        }
        BlendMode.ADD -> for (i in 0 until n) {
            val s = mulPixel(sp[i], op)
            if (s == 0) continue
            val d = dp[i]
            var p = 0
            var c = 0
            while (c < 32) { p = p or (min(255, (s ushr c and 255) + (d ushr c and 255)) shl c); c += 8 }
            dp[i] = p
        }
        BlendMode.HUE, BlendMode.SATURATION, BlendMode.COLOR, BlendMode.LUMINOSITY -> {
            val cs = FloatArray(3)
            val cb = FloatArray(3)
            for (i in 0 until n) {
                val s = sp[i]
                if (s ushr 24 == 0) continue
                val d = dp[i]
                val a0 = (s ushr 24).toFloat()
                val d0 = (d ushr 24).toFloat()
                if (d0 == 0f) { dp[i] = mulPixel(s, op); continue }
                val sa = a0 / 255 * k
                val da = d0 / 255
                for (c in 0..2) { cs[c] = (s shr c * 8 and 255) / a0; cb[c] = (d shr c * 8 and 255) / d0 }
                val s0 = cs[0]
                val s1 = cs[1]
                val s2 = cs[2]
                val b0 = cb[0]
                val b1 = cb[1]
                val b2 = cb[2]
                val r = if (mode == BlendMode.HUE || mode == BlendMode.COLOR) cs else cb
                when (mode) {
                    BlendMode.HUE -> { val l = lum(cb); setSat(cs, sat(cb)); setLum(cs, l) }
                    BlendMode.SATURATION -> { val l = lum(cb); setSat(cb, sat(cs)); setLum(cb, l) }
                    BlendMode.COLOR -> setLum(cs, lum(cb))
                    else -> setLum(cb, lum(cs))
                }
                val a = u8((sa + da - sa * da) * 255)
                fun c(s: Float, b: Float, r: Float) = min(a, u8((s * sa * (1 - da) + b * da * (1 - sa) + r * sa * da) * 255))
                dp[i] = rgba(c(s0, b0, r[0]), c(s1, b1, r[1]), c(s2, b2, r[2]), a)
            }
        }
    }
}

private fun interface Mix { fun of(s: Float, d: Float, sa: Float, da: Float): Float }

private fun lum(c: FloatArray) = 0.3f * c[0] + 0.59f * c[1] + 0.11f * c[2]
private fun most(c: FloatArray) = max(c[0], max(c[1], c[2]))
private fun least(c: FloatArray) = min(c[0], min(c[1], c[2]))
private fun sat(c: FloatArray) = most(c) - least(c)
private fun setSat(c: FloatArray, s: Float) {
    val mn = least(c)
    val d = most(c) - mn
    for (i in 0..2) c[i] = if (d > 0) (c[i] - mn) * (s / d) else 0f
}
private fun setLum(c: FloatArray, l0: Float) {
    val d = l0 - lum(c)
    for (i in 0..2) c[i] += d
    val l = lum(c)
    val mn = least(c)
    val mx = most(c)
    if (mn < 0) for (i in 0..2) c[i] = l + (c[i] - l) * (l / (l - mn))
    if (mx > 1) for (i in 0..2) c[i] = l + (c[i] - l) * ((1 - l) / (mx - l))
}
