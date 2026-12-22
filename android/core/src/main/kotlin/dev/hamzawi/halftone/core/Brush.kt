package dev.hamzawi.halftone.core

import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.cos
import kotlin.math.floor
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.sin

public data class BrushSettings(
    val size: Double, val hardness: Double = 0.8, val opacity: Double = 1.0, val flow: Double = 1.0, val spacing: Double = 0.12, val pressure: Boolean = true,
)
public data class StrokePoint(val x: Double, val y: Double, val pressure: Double = 1.0)

/** Turns touch points into evenly spaced dabs. */
private class Spacer {
    private var last: StrokePoint? = null
    private var carry = 0.0
    fun step(p: StrokePoint, spacing: Double, emit: (StrokePoint) -> Unit) {
        val l = last
        if (l == null) { last = p; emit(p); return }
        val dx = p.x - l.x
        val dy = p.y - l.y
        val dist = hypot(dx, dy)
        if (dist == 0.0) return
        var t = spacing - carry
        while (t <= dist) {
            val k = t / dist
            emit(StrokePoint(l.x + dx * k, l.y + dy * k, l.pressure + (p.pressure - l.pressure) * k))
            t += spacing
        }
        carry = dist - (t - spacing)
        last = p
    }
}

/** Coverage of a round brush tip at distance [d] (0..1 of the radius). */
private fun falloff(d: Double, hardness: Double): Double {
    if (d >= 1) return 0.0
    val h = min(0.99, hardness)
    return if (d <= h) 1.0 else (1 - (d - h) / (1 - h)).pow(1.6)
}

/**
 * A stroke that builds up in its own buffer and lands on the layer when it ends:
 * brush, pencil, eraser, clone stamp and both healing brushes.
 */
public class BufferStroke(
    doc: Doc, layer: Layer, target: Doc.Target, private val settings: BrushSettings, private val paint: Paint, op: LiveEdit.Op, private val aliased: Boolean = false,
) {
    public sealed interface Paint {
        public class Color(public val color: RGB) : Paint
        /** Copies from an image at an offset (clone stamp, healing brush). */
        public class Clone(public val from: Bitmap, public val dx: Int, public val dy: Int) : Paint
    }
    private val buf = Bitmap(doc.w, doc.h)
    public val live: LiveEdit = LiveEdit(layer.id, target).also { it.stroke = buf; it.op = op; it.alpha = settings.opacity; it.clip = doc.selection }
    public var dirty: IntRect? = null
        private set
    private val spacer = Spacer()
    private var tipSize = -1
    private var tip = Mask(1, 1)

    /** Adds a point and returns the document area that changed. */
    public fun add(p: StrokePoint): IntRect? {
        var changed: IntRect? = null
        spacer.step(p, max(if (aliased) 0.5 else 1.0, settings.size * settings.spacing)) { q ->
            dab(q.x, q.y, max(1.0, if (settings.pressure) settings.size * q.pressure else settings.size))?.let { changed = it.union(changed) }
        }
        changed?.let { dirty = it.union(dirty) }
        return changed
    }

    private fun dab(x: Double, y: Double, size: Double): IntRect? {
        // tips are cached per quarter pixel of size
        val q = (size * 4).roundInt()
        if (tipSize != q) { tipSize = q; tip = makeTip(q / 4.0) }
        val m = tip
        val x0 = (x - m.w / 2.0).roundInt()
        val y0 = (y - m.h / 2.0).roundInt()
        val r = IntRect(x0, y0, m.w, m.h).intersection(buf.bounds) ?: return null
        val row = IntArray(r.w)
        val c = ByteArray(r.w)
        val table = (paint as? Paint.Color)?.let { p -> IntArray(256) { p.color.premultiplied(it) } }
        for (yy in r.y until r.maxY) {
            m.read(r.x - x0, yy - y0, r.w, c)
            buf.read(r.x, yy, r.w, row)
            for (i in 0 until r.w) {
                val a = c[i].toInt() and 255
                if (a == 0) continue
                if (table != null) row[i] = over(table[a], row[i]) else if (paint is Paint.Clone) {
                    val sx = r.x + i + paint.dx
                    val sy = yy + paint.dy
                    if (paint.from.bounds.contains(sx, sy)) row[i] = over(mulPixel(paint.from[sx, sy], a), row[i])
                }
            }
            buf.write(r.x, yy, r.w, row)
        }
        return r
    }

    private fun makeTip(size: Double): Mask {
        val n = max(1, ceil(size).toInt())
        val c = n / 2.0
        val r = size / 2
        val flow = settings.flow * 255
        val hardness = min(settings.hardness, 1 - 1 / max(2.0, r))
        return Mask(n, n).also {
            it.mapRows { y, row ->
                for (x in 0 until n) {
                    val d = hypot(x + 0.5 - c, y + 0.5 - c)
                    // small hard brushes fade over their last pixel, so they still have smooth edges
                    val v = if (aliased) (if (n <= 2 || d <= r) 1.0 else 0.0) else max(if (r <= 1) (r - d + 0.5).coerceIn(0.0, 1.0) else 0.0, falloff(d / r, hardness))
                    row[x] = u8(v * flow).toByte()
                }
            }
        }
    }

    /** Merges the stroke into the layer as one undo step. */
    public fun commit(doc: Doc, label: String, background: RGB = RGB.WHITE) {
        val r = dirty ?: return
        val l = doc.find(live.layerId) ?: return
        if (live.target == Doc.Target.MASK) { doc.maskEdit(l, r, label) { strokeOnto(buf, it, r, live.op, live.alpha, live.clip) }; return }
        // with transparency locked, painting keeps to existing pixels and erasing paints the background colour
        val src = if (l.lockAlpha && live.op == LiveEdit.Op.ERASE) buf.alphaMask().bitmap(background) else buf
        doc.pixelEdit(l, r, label) { b, ox, oy -> strokeOnto(src, b, ox, oy, r, if (l.lockAlpha) LiveEdit.Op.ATOP else live.op, live.alpha, live.clip) }
    }

    /**
     * Commits a healing stroke: the copied texture is shifted to match the colours around the stroke.
     * With [spot], a nearby matching patch is found first and the stroke only marks the area.
     */
    public fun commitHeal(doc: Doc, label: String, spot: Boolean) {
        val d = dirty ?: return
        val l = doc.find(live.layerId) ?: return
        val flat = doc.renderAlone(l)
        val area = buf.alphaMask().let { a -> live.clip?.let { a.with(it, ::mul255) } ?: a }
        val clone = paint as? Paint.Clone
        val (dx, dy) = if (spot) matchingPatch(flat, area, d) else if (clone != null) clone.dx to clone.dy else 0 to 0
        val src = if (spot || clone == null) flat else clone.from
        val r = d.inset(-3).intersection(doc.bounds) ?: return
        doc.pixelEdit(l, r, label) { b, ox, oy ->
            val dst = b.crop(r.offset(-ox, -oy))
            heal(dst, src.crop(r.offset(dx, dy)), area.crop(r))
            b.paste(dst, r.x - ox, r.y - oy)
        }
    }

    /** Offset to the nearby patch whose surroundings look most like those of the marked area. */
    private fun matchingPatch(b: Bitmap, m: Mask, r: IntRect): Pair<Int, Int> {
        val step = max(1, max(r.w, r.h) / 40)
        val ring = ArrayList<IntArray>()
        val inner = ArrayList<IntArray>()
        for (y in r.y until r.maxY step step) for (x in r.x until r.maxX step step) (if (m[x, y] == 0) ring else inner).add(intArrayOf(x, y))
        val reach = max(r.w, r.h) * 1.1
        var best = 0 to 0
        var bestScore = Int.MAX_VALUE
        for (k in 0 until 16) for (f in doubleArrayOf(1.0, 1.6)) {
            val a = k / 16.0 * 2 * PI
            val ox = (cos(a) * reach * f).roundInt()
            val oy = (sin(a) * reach * f).roundInt()
            val t = r.offset(ox, oy)
            if (t.x < 0 || t.y < 0 || t.maxX > b.w || t.maxY > b.h) continue
            var score = 0
            for ((x, y) in inner) score += (255 - (b[x + ox, y + oy] ushr 24)) / 2
            for ((x, y) in ring) { val p = b[x, y]; val q = b[x + ox, y + oy]; for (c in 0 until 24 step 8) score += abs((p shr c and 255) - (q shr c and 255)) }
            if (score < bestScore) { bestScore = score; best = ox to oy }
        }
        // nothing fits inside the image: mirror to the side with more room
        return if (bestScore == Int.MAX_VALUE) (if (r.x + r.w / 2 < b.w / 2) r.w else -r.w) to 0 else best
    }
}

/** Seamless copy: spreads the colour difference along the border smoothly across the masked area. */
private fun heal(dst: Bitmap, src: Bitmap, mask: Mask) {
    val w = dst.w
    val h = dst.h
    val n = w * h
    val d0 = IntArray(n)
    val s0 = IntArray(n)
    val m = ByteArray(n)
    for (y in 0 until h) { dst.read(0, y, w, d0, y * w); src.read(0, y, w, s0, y * w); mask.read(0, y, w, m, y * w) }
    val inside = BooleanArray(n) { m[it].toInt() and 255 > 8 }
    val sweeps = min(400, max(60, max(w, h) * 3 / 2))
    val diffs = Array(3) { FloatArray(n) }
    parallel(3) { c ->
        val d = diffs[c]
        for (i in 0 until n) if (!inside[i]) d[i] = ((d0[i] shr c * 8 and 255) - (s0[i] shr c * 8 and 255)).toFloat()
        var sum = 0f
        var count = 0
        for (y in 0 until h) for (x in 0 until w) {
            val i = y * w + x
            if (!inside[i] && ((x > 0 && inside[i - 1]) || (x < w - 1 && inside[i + 1]) || (y > 0 && inside[i - w]) || (y < h - 1 && inside[i + w]))) { sum += d[i]; count++ }
        }
        val mean = if (count > 0) sum / count else 0f
        for (i in 0 until n) if (inside[i]) d[i] = mean
        repeat(sweeps) {
            for (y in 0 until h) for (x in 0 until w) {
                val i = y * w + x
                if (!inside[i]) continue
                val v = d[i]
                val s = (if (x > 0) d[i - 1] else v) + (if (x < w - 1) d[i + 1] else v) + (if (y > 0) d[i - w] else v) + (if (y < h - 1) d[i + w] else v)
                d[i] = v + 1.9f * (s / 4 - v)
            }
        }
    }
    for (i in 0 until n) {
        if (!inside[i]) continue
        val k = (m[i].toInt() and 255) / 255f
        val da = (d0[i] ushr 24).toFloat()
        val a = da + ((s0[i] ushr 24) - da) * k
        var o = u8(a) shl 24
        for (c in 0..2) { val v = (d0[i] shr c * 8 and 255).toFloat(); o = o or (u8(min(a, v + ((s0[i] shr c * 8 and 255) + diffs[c][i] - v) * k)) shl c * 8) }
        d0[i] = o
    }
    for (y in 0 until h) dst.write(0, y, w, d0, y * w)
}

public enum class ToneRange { SHADOWS, MIDTONES, HIGHLIGHTS }

/** A stroke that changes the layer's pixels as it goes: dodge, burn, blur, sharpen, smudge. [strength] is 0..1 (exposure for dodge and burn). */
public class DirectStroke(
    private val doc: Doc, private val layer: Layer, private val effect: Effect, private val settings: BrushSettings, private val strength: Double, private val range: ToneRange = ToneRange.MIDTONES,
) {
    public enum class Effect { DODGE, BURN, BLUR, SHARPEN, SMUDGE }
    private val b = layer.bitmap ?: throw EditError("Select a pixel layer first")
    private val before = b.copy()
    private val selection = doc.selection
    private val spacer = Spacer()
    private var dirty: IntRect? = null
    private var carried: Bitmap? = null

    /** Adds a point and returns the document area that changed. */
    public fun add(p: StrokePoint): IntRect? {
        var changed: IntRect? = null
        spacer.step(p, max(1.0, settings.size * 0.1)) { q ->
            val size = max(1.0, if (settings.pressure) settings.size * q.pressure else settings.size)
            dab(q.x - layer.x, q.y - layer.y, size / 2)?.let { changed = it.union(changed) }
        }
        val c = changed ?: return null
        dirty = c.union(dirty)
        layer.bump()
        return c.offset(layer.x, layer.y)
    }

    private fun dab(cx: Double, cy: Double, r: Double): IntRect? {
        val box = IntRect.covering(cx - r, cy - r, 2 * r, 2 * r).intersection(b.bounds) ?: return null
        val hard = min(0.99, settings.hardness)
        val lx = layer.x
        val ly = layer.y
        fun weight(x: Int, y: Int): Double {
            val d = hypot(x + 0.5 - cx, y + 0.5 - cy) / r
            if (d >= 1) return 0.0
            val k = if (d <= hard) 1.0 else 1 - (d - hard) / (1 - hard)
            val s = selection ?: return k
            return if (s.bounds.contains(x + lx, y + ly)) k * s[x + lx, y + ly] / 255 else 0.0
        }
        when (effect) {
            Effect.DODGE, Effect.BURN -> parallelRows(box.h) { from, to ->
                val row = IntArray(box.w)
                for (y in box.y + from until box.y + to) {
                    b.read(box.x, y, box.w, row)
                    for (i in row.indices) {
                        val p = row[i]
                        val a = p ushr 24
                        val k = weight(box.x + i, y) * strength * 0.12
                        if (k == 0.0 || a == 0) continue
                        var o = a shl 24
                        for (c in 0 until 24 step 8) {
                            val v = (p shr c and 255).toDouble()
                            val t = v / a
                            val tone = when (range) { ToneRange.SHADOWS -> max(0.0, 1 - t * 1.6); ToneRange.HIGHLIGHTS -> max(0.0, (t - 0.375) * 1.6); ToneRange.MIDTONES -> 1 - abs(t - 0.5) * 1.4 }
                            o = o or (min(a, u8(if (effect == Effect.DODGE) v + (a - v) * k * tone else v - v * k * tone)) shl c)
                        }
                        row[i] = o
                    }
                    b.write(box.x, y, box.w, row)
                }
            }
            Effect.BLUR, Effect.SHARPEN -> {
                val blur = effect == Effect.BLUR
                val s = strength * if (blur) 0.6 else 0.5
                val src = b.crop(box.inset(-1))
                parallelRows(box.h) { from, to ->
                    val row = IntArray(box.w)
                    for (y in box.y + from until box.y + to) {
                        b.read(box.x, y, box.w, row)
                        for (i in row.indices) {
                            val x = box.x + i
                            val k = weight(x, y) * s
                            if (k == 0.0) continue
                            var lo = 0
                            var hi = 0
                            var n = 0
                            for (yy in max(0, y - 1)..min(b.h - 1, y + 1)) for (xx in max(0, x - 1)..min(b.w - 1, x + 1)) {
                                val q = src[xx - box.x + 1, yy - box.y + 1]
                                lo += q and 0xFF00FF
                                hi += q ushr 8 and 0xFF00FF
                                n++
                            }
                            fun mean(c: Int) = ((if (c and 1 == 0) lo else hi) ushr (c shr 1) * 16 and 0xFFFF) / n.toDouble()
                            val a0 = row[i] ushr 24
                            val a = if (blur) u8(a0 + (mean(3) - a0) * k) else a0
                            var o = a shl 24
                            for (c in 0..2) { val v = (row[i] shr c * 8 and 255).toDouble(); o = o or (min(a, u8(if (blur) v + (mean(c) - v) * k else v + (v - mean(c)) * k * 2)) shl c * 8) }
                            row[i] = o
                        }
                        b.write(box.x, y, box.w, row)
                    }
                }
            }
            Effect.SMUDGE -> {
                // the brush carries colour along, relative to its centre
                val n = ceil(r).toInt() * 2 + 1
                val whole = IntRect(floor(cx).toInt() - n / 2, floor(cy).toInt() - n / 2, n, n)
                val held = carried
                if (held == null || held.w != n) { carried = b.crop(whole); return null }
                val area = whole.intersection(b.bounds) ?: return null
                val keep = 1 - strength * 0.9
                for (y in area.y until area.maxY) for (x in area.x until area.maxX) {
                    val k = weight(x, y) * strength
                    if (k == 0.0) continue
                    val p = b[x, y]
                    val q = held[x - whole.x, y - whole.y]
                    var np = 0
                    var nq = 0
                    for (c in 0 until 32 step 8) {
                        val qv = (q ushr c and 255).toDouble()
                        val pv = (p ushr c and 255).toDouble()
                        val v = pv + (qv - pv) * k
                        np = np or (u8(v) shl c)
                        nq = nq or (u8(qv + (v - qv) * keep) shl c)
                    }
                    b[x, y] = np
                    held[x - whole.x, y - whole.y] = nq
                }
                return area
            }
        }
        return box
    }

    /** Records the stroke as one undo step. */
    public fun commit(label: String) {
        val d = dirty ?: return
        // rewind to the original pixels so the shared edit path can record before and after
        val after = b.crop(d)
        b.paste(before.crop(d), d.x, d.y)
        val area = d.offset(layer.x, layer.y).intersection(doc.bounds) ?: return
        doc.pixelEdit(layer, area, label) { b, ox, oy -> b.paste(after.crop(area.offset(-ox - d.x, -oy - d.y)), area.x - ox, area.y - oy) }
    }
    /** Puts the original pixels back. */
    public fun cancel() {
        val d = dirty ?: return
        b.paste(before.crop(d), d.x, d.y)
        layer.bump()
    }
}
