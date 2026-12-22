package dev.hamzawi.halftone.core

import java.util.concurrent.ConcurrentHashMap
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.floor
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin
import kotlin.math.sqrt

// patterns and gradients

private fun pattern(id: String, name: String, n: Int, f: (Int, Int) -> Triple<Double, Double, Double>): PatternData {
    val d = ByteArray(n * n * 4)
    for (y in 0 until n) for (x in 0 until n) {
        val (r, g, b) = f(x, y)
        val i = (y * n + x) * 4
        d[i] = u8(r).toByte(); d[i + 1] = u8(g).toByte(); d[i + 2] = u8(b).toByte(); d[i + 3] = -1
    }
    return PatternData(id, name, n, n, d)
}
private fun gray(v: Double) = Triple(v, v, v)
private fun ink(dark: Boolean) = gray(if (dark) 40.0 else 235.0)

/** The same tiles, with the same ids, as the web editor. */
public val builtinPatterns: List<PatternData> = listOf(
    pattern("halftone-checker", "Checker", 16) { x, y -> ink((x shr 3) + (y shr 3) and 1 == 1) },
    pattern("halftone-stripes", "Diagonal stripes", 16) { x, y -> ink(x + y and 15 < 6) },
    pattern("halftone-dots", "Dots", 12) { x, y -> gray(235 - 195 * (3.5 - hypot(x - 5.5, y - 5.5)).coerceIn(0.0, 1.0)) },
    pattern("halftone-grid", "Grid", 16) { x, y -> ink(x == 0 || y == 0) },
    pattern("halftone-linen", "Linen", 32) { x, y ->
        var h = x * 374_761_393 + y * 668_265_263
        h = (h xor (h ushr 13)) * 1_274_126_177
        h = h xor (h shr 16)
        val v = 200.0 + (h and 255) % 40 - ((x and 1) * 12 + (y and 1) * 8)
        Triple(v, v - 6, v - 16)
    },
)

/** 256 premultiplied pixels for a list of stops; the ends extend flat. */
public fun gradientLut(stops: List<GradientStop>, reverse: Boolean = false): IntArray {
    val s = stops.sortedBy { it.pos }
    if (s.isEmpty()) return IntArray(256)
    val cols = s.map { RGB.of(it.color) }
    return IntArray(256) {
        val t = if (reverse) 1 - it / 255.0 else it / 255.0
        var k = 0
        while (k < s.size - 1 && s[k + 1].pos < t) k++
        val n = min(k + 1, s.size - 1)
        val span = s[n].pos - s[k].pos
        val f = if (t <= s[0].pos) 0.0 else if (span > 0) ((t - s[k].pos) / span).coerceIn(0.0, 1.0) else 1.0
        fun mix(a: Number, b: Number) = a.toDouble() + (b.toDouble() - a.toDouble()) * f
        RGB(u8(mix(cols[k].r, cols[n].r)), u8(mix(cols[k].g, cols[n].g)), u8(mix(cols[k].b, cols[n].b))).premultiplied(u8(mix(s[k].opacity, s[n].opacity) * 255))
    }
}

/** Fills a bitmap through a gradient table; [t] maps a pixel centre to a position along the gradient. */
internal inline fun fillGradient(b: Bitmap, lut: IntArray, crossinline t: (Double, Double) -> Double) {
    b.mapRows { y, row -> for (x in row.indices) row[x] = lut[(t(x + 0.5, y + 0.5).coerceIn(0.0, 1.0) * 255).roundInt()] }
}

// distance

/** Lower envelope of parabolas (Felzenszwalb and Huttenlocher), on one line of squared distances. */
private class Envelope(n: Int) {
    private val v = IntArray(n)
    private val z = FloatArray(n + 1)
    fun run(a: FloatArray, out: FloatArray, n: Int) {
        var k = 0
        v[0] = 0
        z[0] = Float.NEGATIVE_INFINITY
        z[1] = Float.POSITIVE_INFINITY
        for (q in 1 until n) {
            while (true) {
                val p = v[k]
                val s = ((a[q] + q.toFloat() * q) - (a[p] + p.toFloat() * p)) / (2f * (q - p))
                if (s <= z[k] && k > 0) { k--; continue }
                k++
                v[k] = q; z[k] = s; z[k + 1] = Float.POSITIVE_INFINITY
                break
            }
        }
        k = 0
        for (q in 0 until n) { while (z[k + 1] < q) k++; val d = (q - v[k]).toFloat(); out[q] = d * d + a[v[k]] }
    }
}

/** Grows coverage outward by [r] pixels with a soft one-pixel edge. */
internal fun dilated(m: Mask, r: Double): Mask {
    if (r <= 0 || m.isEmpty) return m.copy()
    val w = m.w
    val h = m.h
    // squared distance from every pixel to the nearest one in its column with coverage of at least half
    val held = PixelMemory.allocate(w.toLong() * h * 4)
    val field = held.asFloatBuffer()
    val strip = 32
    parallelRows((w + strip - 1) / strip, 1) { from, to ->
        val bytes = ByteArray(strip)
        val a = Array(strip) { FloatArray(h) }
        val o = Array(strip) { FloatArray(h) }
        val line = FloatArray(strip)
        val e = Envelope(h)
        val f = field.duplicate()
        for (s in from until to) {
            val x0 = s * strip
            val n = min(strip, w - x0)
            for (y in 0 until h) { m.read(x0, y, n, bytes); for (i in 0 until n) a[i][y] = if (bytes[i].toInt() and 255 >= 128) 0f else 1e12f }
            for (i in 0 until n) e.run(a[i], o[i], h)
            for (y in 0 until h) { for (i in 0 until n) line[i] = o[i][y]; f.position(y * w + x0); f.put(line, 0, n) }
        }
    }
    // then along the rows
    val out = m.copy()
    parallelRows(h, 16) { from, to ->
        val a = FloatArray(w)
        val d = FloatArray(w)
        val row = ByteArray(w)
        val e = Envelope(w)
        val f = field.duplicate()
        for (y in from until to) {
            f.position(y * w)
            f.get(a)
            e.run(a, d, w)
            m.read(0, y, w, row)
            for (x in 0 until w) row[x] = max(row[x].toInt() and 255, u8((r.toFloat() + 0.5f - sqrt(d[x])) * 255)).toByte()
            out.write(0, y, w, row)
        }
    }
    PixelMemory.release(held)
    return out
}

// layer styles

/** Drawn layer styles and prepared adjustments, per layer. Filled before tiles render, only read while they do. */
internal class StyleCache {
    class Entry(val key: List<Int>, val under: PlacedImage?, val over: PlacedImage?)
    private val entries = ConcurrentHashMap<Int, Entry>()
    private val kernels = ConcurrentHashMap<Int, Pair<Adjustment, AdjustKernel>>()

    fun result(l: Layer): Entry? = entries[l.id]
    fun kernel(l: Layer): AdjustKernel? = kernels[l.id]?.second
    fun prepareKernel(l: Layer, a: Adjustment) { if (kernels[l.id]?.first != a) kernels[l.id] = a to kernel(a) }

    fun update(doc: Doc, l: Layer, o: RenderOptions) {
        val st = l.styles ?: return
        val key = mutableListOf(doc.w, doc.h, o.hideId ?: 0)
        fun walk(x: Layer) { key += x.version; x.children.forEach(::walk) }
        walk(l)
        val e = entries[l.id]
        if (e != null) {
            if (e.key == key) return
            // while a stroke is being drawn the styles keep their last look
            fun holds(x: Layer, id: Int): Boolean = x.id == id || x.children.any { holds(it, id) }
            if (o.live != null && holds(l, o.live.layerId)) return
        }
        val r = draw(doc, l, st, o)
        entries[l.id] = Entry(key, r.first, r.second)
    }

    /** Forgets drawings of layers that are gone. */
    fun keepOnly(ids: Set<Int>) { entries.keys.retainAll(ids); kernels.keys.retainAll(ids) }

    private fun draw(doc: Doc, l: Layer, st: LayerStyles, o: RenderOptions): Pair<PlacedImage?, PlacedImage?> {
        val nothing = null to null
        val full: Bitmap
        if (l.isGroup) { full = Bitmap(doc.w, doc.h); Renderer(doc, RenderOptions(hideId = o.hideId)).render(l.children, full, doc.bounds) } else full = l.bitmap ?: return nothing
        val fx = if (l.isGroup) 0 else l.x
        val fy = if (l.isGroup) 0 else l.y
        val content = full.alphaBounds()?.offset(fx, fy) ?: return nothing
        var pad = 2.0
        if (st.dropShadow.enabled) pad = max(pad, st.dropShadow.distance + st.dropShadow.size * 1.6)
        if (st.outerGlow.enabled) pad = max(pad, st.outerGlow.size * 2)
        if (st.stroke.enabled) pad = max(pad, st.stroke.size)
        val box = content.inset(-pad.toInt() - 2).intersection(doc.bounds) ?: return nothing
        val alpha = full.crop(box.offset(-fx, -fy)).alphaMask()
        val w = box.w
        val h = box.h
        var under: Bitmap? = null
        var over: Bitmap? = null

        fun rad(d: Double) = d * PI / 180
        fun below(m: Mask, color: String, op: Double) { val b = under ?: Bitmap(w, h); under = b; tint(b, m, RGB.of(color), op, null) }
        fun above(m: Mask, color: String, op: Double) { val b = over ?: Bitmap(w, h); over = b; tint(b, m, RGB.of(color), op, alpha) }
        fun above(s: Bitmap, op: Double) {
            val b = over ?: Bitmap(w, h)
            over = b
            b.mapRows { y, row -> val r = IntArray(w); val c = ByteArray(w); s.read(0, y, w, r); alpha.read(0, y, w, c); strokeRow(r, row, 0, w, LiveEdit.Op.PAINT, op, c) }
        }

        if (st.dropShadow.enabled) {
            val s = st.dropShadow
            val a = rad(s.angle)
            below(alpha.shifted(-cos(a) * s.distance, sin(a) * s.distance).blurred(s.size / 2), s.color, s.opacity)
        }
        if (st.outerGlow.enabled) {
            val s = st.outerGlow
            val m = dilated(alpha, s.size / 3).blurred(s.size / 2)
            repeat(2) { below(m, s.color, s.opacity) }
        }
        val center = st.stroke.position == LayerStyles.Stroke.Position.CENTER
        val strokeSize = if (center) st.stroke.size / 2 else st.stroke.size
        if (st.stroke.enabled && st.stroke.position != LayerStyles.Stroke.Position.INSIDE) below(dilated(alpha, strokeSize), st.stroke.color, st.stroke.opacity)

        // over the content, bottom to top: fills, then shading, then the inner stroke and bevel
        if (st.patternOverlay.enabled) above(patternFill(st.patternOverlay.pattern, st.patternOverlay.scale, box), st.patternOverlay.opacity)
        if (st.gradientOverlay.enabled) {
            val s = st.gradientOverlay
            val b = Bitmap(w, h)
            val a = rad(s.angle)
            val ux = cos(a)
            val uy = -sin(a)
            val scale = max(0.01, s.scale / 100)
            val cx = content.x - box.x + content.w / 2.0
            val cy = content.y - box.y + content.h / 2.0
            val len = max(0.5, (abs(content.w * ux) + abs(content.h * uy)) / 2 * scale)
            val radius = max(0.5, hypot(content.w.toDouble(), content.h.toDouble()) / 2 * scale)
            fillGradient(b, gradientLut(s.stops, s.reverse)) { x, y ->
                val dx = x - cx
                val dy = y - cy
                val along = dx * ux + dy * uy
                when (s.style) {
                    GradientStyle.LINEAR -> (along + len) / (2 * len)
                    GradientStyle.RADIAL -> hypot(dx, dy) / radius
                    GradientStyle.REFLECTED -> abs(along) / len
                    GradientStyle.DIAMOND -> (abs(along) + abs(-dx * uy + dy * ux)) / len
                    GradientStyle.ANGLE -> { val t = (atan2(-dy, dx) - a) / (2 * PI); t - floor(t) }
                }
            }
            above(b, s.opacity)
        }
        if (st.colorOverlay.enabled) above(Mask(w, h, 255), st.colorOverlay.color, st.colorOverlay.opacity)
        if (st.satin.enabled) {
            // the shape against itself, shifted both ways: shaded where exactly one copy covers a pixel
            val s = st.satin
            val dx = cos(rad(s.angle)) * s.distance
            val dy = -sin(rad(s.angle)) * s.distance
            val m = alpha.shifted(dx, dy).with(alpha.shifted(-dx, -dy)) { p, q -> min(255, mul255(p, 255 - q) + mul255(q, 255 - p)) }.blurred(s.size / 2)
            above(if (s.invert) m.inverted() else m, s.color, s.opacity)
        }
        if (st.innerGlow.enabled) above(alpha.inverted().blurred(st.innerGlow.size / 2), st.innerGlow.color, st.innerGlow.opacity)
        if (st.innerShadow.enabled) {
            val s = st.innerShadow
            val a = rad(s.angle)
            above(alpha.inverted().shifted(-cos(a) * s.distance, sin(a) * s.distance, 255).blurred(s.size / 2), s.color, s.opacity)
        }
        if (st.stroke.enabled && st.stroke.position != LayerStyles.Stroke.Position.OUTSIDE) above(dilated(alpha.inverted(), strokeSize), st.stroke.color, st.stroke.opacity)
        if (st.bevel.enabled) {
            val s = st.bevel
            val height = alpha.copy().blurred(s.size / 2)
            val lx = cos(rad(s.angle))
            val ly = -sin(rad(s.angle))
            val k = s.depth / 25
            val light = Mask(w, h)
            val dark = Mask(w, h)
            if (w > 2 && h > 2) parallelRows(h - 2) { from, to ->
                val rows = Array(4) { ByteArray(w) }
                val l0 = ByteArray(w)
                val d0 = ByteArray(w)
                for (y in from + 1..to) {
                    for (i in 0..2) height.read(0, y - 1 + i, w, rows[i])
                    alpha.read(0, y, w, rows[3])
                    l0.fill(0); d0.fill(0)
                    for (x in 1 until w - 1) {
                        if (rows[3][x].toInt() == 0) continue
                        fun at(r: Int, x: Int) = rows[r][x].toInt() and 255
                        val gx = (at(1, x + 1) - at(1, x - 1)) / 255.0
                        val gy = (at(2, x) - at(0, x)) / 255.0
                        val v = (-(gx * lx + gy * ly) * k).coerceIn(-1.0, 1.0)
                        (if (v > 0) l0 else d0)[x] = u8(abs(v) * 255).toByte()
                    }
                    light.write(0, y, w, l0)
                    dark.write(0, y, w, d0)
                }
            }
            above(light, s.highlight, s.opacity)
            above(dark, s.shadow, s.opacity)
        }
        return under?.let { PlacedImage(it, box.x, box.y) } to over?.let { PlacedImage(it, box.x, box.y) }
    }
}

/** Paints a colour through a mask (and optionally only inside another). */
private fun tint(b: Bitmap, m: Mask, c: RGB, op: Double, inside: Mask?) {
    val k = u8(op * 255)
    b.mapRows { y, row ->
        val a = ByteArray(b.w)
        m.read(0, y, b.w, a)
        val i = inside?.let { ByteArray(b.w).also { r -> it.read(0, y, b.w, r) } }
        for (x in row.indices) {
            var v = mul255(a[x].toInt() and 255, k)
            if (i != null) v = mul255(v, i[x].toInt() and 255)
            if (v != 0) row[x] = over(c.premultiplied(v), row[x])
        }
    }
}

/** Tiles a pattern from the document's corner over [box]. */
internal fun patternFill(p: PatternData, scale: Double, box: IntRect): Bitmap {
    val out = Bitmap(box.w, box.h)
    if (p.w <= 0 || p.h <= 0 || p.data.size < p.w * p.h * 4) return out
    var t = Bitmap(p.w, p.h)
    for (y in 0 until p.h) for (x in 0 until p.w) {
        val i = (y * p.w + x) * 4
        fun c(k: Int) = p.data[i + k].toInt() and 255
        t[x, y] = premultiply(rgba(c(0), c(1), c(2), c(3)))
    }
    val sc = max(0.01, scale / 100)
    val tw = max(1, (p.w * sc).roundInt())
    val th = max(1, (p.h * sc).roundInt())
    if (tw != p.w || th != p.h) t = resized(t, tw, th)
    out.mapRows { y, row -> val r = IntArray(tw); t.read(0, (y + box.y) % th, tw, r); for (x in row.indices) row[x] = r[(x + box.x) % tw] }
    return out
}
