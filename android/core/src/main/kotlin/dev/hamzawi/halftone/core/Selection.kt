package dev.hamzawi.halftone.core

import kotlin.math.abs
import kotlin.math.max
import kotlin.math.sqrt

public enum class SelectionMode { NEW, ADD, SUBTRACT, INTERSECT }

public object Select {
    /** Combines a new area with the current selection. Null means nothing is selected. */
    public fun combine(old: Mask?, add: Mask, mode: SelectionMode): Mask? {
        if (old == null || mode == SelectionMode.NEW) return if (mode == SelectionMode.SUBTRACT) null else add
        val o = when (mode) {
            SelectionMode.ADD -> old.with(add) { a, b -> a + mul255(b, 255 - a) }
            SelectionMode.SUBTRACT -> old.with(add) { a, b -> mul255(a, 255 - b) }
            else -> old.with(add, ::mul255)
        }
        return o.takeUnless { it.isEmpty }
    }
    public fun invert(m: Mask): Mask = m.inverted()
    public fun feather(m: Mask, r: Double): Mask = m.copy().blurred(r)
    public fun grow(m: Mask, r: Double): Mask = dilated(m, r)
    public fun shrink(m: Mask, r: Double): Mask = dilated(m.inverted(), r).inverted()
    public fun border(m: Mask, r: Double): Mask = grow(m, r / 2).with(shrink(m, r / 2)) { g, s -> mul255(g, 255 - s) }

    /** Pixels like the one at (sx, sy): connected ones only, or everywhere. */
    public fun wand(b: Bitmap, sx: Int, sy: Int, tolerance: Double, contiguous: Boolean, smooth: Boolean = true): Mask {
        val w = b.w
        val h = b.h
        val out = Mask(w, h)
        if (!b.bounds.contains(sx, sy)) return out
        val like = b.color(sx, sy)
        val r = like and 255
        val g = like shr 8 and 255
        val bl = like shr 16 and 255
        val a0 = like ushr 24
        val t = tolerance.toInt()
        fun match(p: Int): Boolean {
            val a = p ushr 24
            if (abs(a - a0) > t) return false
            if (a == 0) return a0 == 0 || max(r, max(g, bl)) <= t
            val c = unpremultiply(p)
            return abs((c and 255) - r) <= t && abs((c shr 8 and 255) - g) <= t && abs((c shr 16 and 255) - bl) <= t
        }
        if (!contiguous) {
            out.mapRows { y, row -> val p = IntArray(w); b.read(0, y, w, p); for (x in 0 until w) if (match(p[x])) row[x] = -1 }
        } else { // scanline flood fill
            var stack = IntArray(1024)
            var n = 0
            fun push(x: Int, y: Int) { if (n + 2 > stack.size) stack = stack.copyOf(stack.size * 2); stack[n++] = x; stack[n++] = y }
            fun open(x: Int, y: Int) = out[x, y] == 0 && match(b[x, y])
            push(sx, sy)
            while (n > 0) {
                val y = stack[--n]
                var x = stack[--n]
                if (out[x, y] != 0) continue
                while (x >= 0 && open(x, y)) x--
                x++
                var up = false
                var down = false
                while (x < w && open(x, y)) {
                    out[x, y] = 255
                    if (y > 0) { val m = open(x, y - 1); if (m && !up) push(x, y - 1); up = m }
                    if (y < h - 1) { val m = open(x, y + 1); if (m && !down) push(x, y + 1); down = m }
                    x++
                }
            }
        }
        return if (smooth) out.blurred(0.5) else out
    }

    /** Pixels close to a colour, with a soft falloff. [fuzz] is 0..255. */
    public fun colorRange(b: Bitmap, c: RGB, fuzz: Double): Mask {
        val f = max(1.0, fuzz)
        return Mask(b.w, b.h).also {
            it.mapRows { y, row ->
                val px = IntArray(b.w)
                b.read(0, y, b.w, px)
                for (x in row.indices) {
                    val p = unpremultiply(px[x])
                    val dr = (p and 255) - c.r
                    val dg = (p shr 8 and 255) - c.g
                    val db = (p shr 16 and 255) - c.b
                    val d = sqrt((dr * dr + dg * dg + db * db) / 3.0)
                    row[x] = u8(((f - d) / (f * 0.5)).coerceIn(0.0, 1.0) * (p ushr 24)).toByte()
                }
            }
        }
    }

    /** Edges of the half-selected contour as horizontal and vertical runs, for marching ants: x0, y0, x1, y1 of each. */
    public fun outline(m: Mask): IntArray {
        val b = m.alphaBounds(127) ?: return IntArray(0)
        var out = IntArray(256)
        var n = 0
        fun add(x0: Int, y0: Int, x1: Int, y1: Int) { if (n + 4 > out.size) out = out.copyOf(out.size * 2); out[n++] = x0; out[n++] = y0; out[n++] = x1; out[n++] = y1 }
        // one more column and row on each side, so edges at the border are found too
        var above = BooleanArray(b.w + 2)
        var row = BooleanArray(b.w + 2)
        val bytes = ByteArray(b.w)
        val open = IntArray(b.w + 2) { -1 } // where the vertical edge left of each column began
        for (y in b.y..b.maxY) {
            row.fill(false)
            if (y < b.maxY) { m.read(b.x, y, b.w, bytes); for (x in 0 until b.w) row[x + 1] = bytes[x].toInt() and 255 >= 128 }
            var run = -1
            for (x in 1..b.w + 1) {
                val e = row[x] != above[x]
                if (e && run < 0) run = x else if (!e && run >= 0) { add(b.x + run - 1, y, b.x + x - 1, y); run = -1 }
                val v = row[x] != row[x - 1]
                if (v && open[x] < 0) open[x] = y else if (!v && open[x] >= 0) { add(b.x + x - 1, open[x], b.x + x - 1, y); open[x] = -1 }
            }
            val t = above
            above = row
            row = t
        }
        return out.copyOf(n)
    }
}
