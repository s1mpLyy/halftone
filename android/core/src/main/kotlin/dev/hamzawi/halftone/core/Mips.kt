package dev.hamzawi.halftone.core

import java.util.WeakHashMap

/** Halved copies of layers and masks for drawing the document small. Keeps the last size used of each. */
internal class Mips {
    private class Entry<T>(val level: Int, val edits: Int, val x: Int, val y: Int, val image: T)
    private val bitmaps = WeakHashMap<Bitmap, Entry<PlacedImage>>()
    private val masks = WeakHashMap<Mask, Entry<Mask>>()

    /** [b], whose corner is at (x, y) in the document, halved [level] times on the document's pixel grid. */
    @Synchronized fun of(b: Bitmap, x: Int, y: Int, level: Int): PlacedImage {
        val had = bitmaps[b]?.takeIf { it.edits == b.edits && it.x == x && it.y == y && it.level <= level }
        if (had?.level == level) return had.image
        val edits = b.edits
        var p = had?.image ?: PlacedImage(b, x, y)
        repeat(level - (had?.level ?: 0)) { p = PlacedImage(halved(p.bitmap, p.x and 1, p.y and 1), p.x shr 1, p.y shr 1) }
        bitmaps[b] = Entry(level, edits, x, y, p)
        return p
    }
    @Synchronized fun of(m: Mask, level: Int): Mask {
        val had = masks[m]?.takeIf { it.edits == m.edits && it.level <= level }
        if (had?.level == level) return had.image
        val edits = m.edits
        var s = had?.image ?: m
        repeat(level - (had?.level ?: 0)) { s = halved(s) }
        masks[m] = Entry(level, edits, 0, 0, s)
        return s
    }

    private fun halved(s: Mask): Mask {
        val o = Mask((s.w + 1) / 2, (s.h + 1) / 2)
        o.mapRows { y, row ->
            val a = ByteArray(s.w)
            val b = ByteArray(s.w)
            s.read(0, y * 2, s.w, a)
            s.read(0, minOf(s.h - 1, y * 2 + 1), s.w, b)
            for (x in row.indices) {
                val x0 = x * 2
                val x1 = minOf(s.w - 1, x0 + 1)
                row[x] = ((a[x0].toInt() and 255) + (a[x1].toInt() and 255) + (b[x0].toInt() and 255) + (b[x1].toInt() and 255) + 2 shr 2).toByte()
            }
        }
        return o
    }
}
