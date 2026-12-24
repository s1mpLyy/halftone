package dev.hamzawi.halftone.core

import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.IntBuffer
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min

/** Something the person can be told about, such as a damaged file or a command that doesn't fit the layer. */
public class EditError(message: String) : Exception(message)

/** Integer rectangle in document or bitmap pixels (top-left origin). */
public data class IntRect(val x: Int, val y: Int, val w: Int, val h: Int) {
    val maxX: Int get() = x + w
    val maxY: Int get() = y + h
    val isEmpty: Boolean get() = w <= 0 || h <= 0
    val area: Long get() = if (isEmpty) 0 else w.toLong() * h

    public fun intersection(o: IntRect): IntRect? {
        val x0 = max(x, o.x)
        val y0 = max(y, o.y)
        val x1 = min(maxX, o.maxX)
        val y1 = min(maxY, o.maxY)
        return if (x1 > x0 && y1 > y0) IntRect(x0, y0, x1 - x0, y1 - y0) else null
    }
    public fun union(o: IntRect?): IntRect {
        if (o == null || o.isEmpty) return this
        if (isEmpty) return o
        val x0 = min(x, o.x)
        val y0 = min(y, o.y)
        return IntRect(x0, y0, max(maxX, o.maxX) - x0, max(maxY, o.maxY) - y0)
    }
    public fun offset(dx: Int, dy: Int): IntRect = IntRect(x + dx, y + dy, w, h)
    public fun inset(d: Int): IntRect = IntRect(x + d, y + d, w - 2 * d, h - 2 * d)
    public fun contains(px: Int, py: Int): Boolean = px >= x && py >= y && px < maxX && py < maxY

    public companion object {
        /** Smallest whole-pixel rect containing the given one. */
        public fun covering(x: Double, y: Double, w: Double, h: Double): IntRect {
            val x0 = floor(x).toInt()
            val y0 = floor(y).toInt()
            return IntRect(x0, y0, ceil(x + w).toInt() - x0, ceil(y + h).toInt() - y0)
        }
    }
}

/**
 * Where pixels live. A 24-megapixel layer takes 96 MB, far more than Android lets an app keep in ordinary (heap) memory,
 * so large buffers come from outside it. The app replaces [source] with one that suits the device.
 */
public object PixelMemory {
    public interface Source {
        /** A zeroed buffer. */
        public fun allocate(bytes: Int): ByteBuffer
        /** Called for temporary buffers that are certainly no longer used. Others are left to the garbage collector. */
        public fun release(b: ByteBuffer) {}
    }
    @Volatile public var source: Source = object : Source {
        override fun allocate(bytes: Int): ByteBuffer = ByteBuffer.allocateDirect(bytes)
    }
    private const val SMALL = 1 shl 16

    internal fun allocate(bytes: Long): ByteBuffer {
        if (bytes > Int.MAX_VALUE) throw EditError("The image is too large")
        val b = if (bytes <= SMALL) ByteBuffer.allocate(bytes.toInt()) else source.allocate(bytes.toInt())
        return b.order(ByteOrder.LITTLE_ENDIAN)
    }
    internal fun release(b: ByteBuffer) { if (b.capacity() > SMALL) source.release(b) }
}

/**
 * An RGBA image, 8 bits per channel, colour premultiplied by alpha, rows packed.
 *
 * A pixel is read as an Int with red in the lowest byte and alpha in the highest. Working on whole rows with [read] and
 * [write] is many times faster than going pixel by pixel.
 *
 * Undo snapshots keep bitmaps by reference, so outside [Doc.pixelEdit] replace a layer's bitmap instead of drawing into it.
 */
public class Bitmap(w: Int, h: Int) {
    public val w: Int = max(1, w)
    public val h: Int = max(1, h)
    private val bytes: ByteBuffer = PixelMemory.allocate(this.w.toLong() * this.h * 4)
    private val px: IntBuffer = bytes.asIntBuffer()
    /** Goes up when pixels are written, so that [Mips] and thumbnails notice edits made in place. */
    @Volatile public var edits: Int = 0
        private set

    public constructor(w: Int, h: Int, fill: RGB, alpha: Double = 1.0) : this(w, h) { fill(fill, alpha) }

    public val byteCount: Int get() = w * h * 4
    public val bounds: IntRect get() = IntRect(0, 0, w, h)
    /** The raw pixels, as red, green, blue and alpha bytes. */
    public val buffer: ByteBuffer get() = bytes.duplicate().order(ByteOrder.LITTLE_ENDIAN).also { it.clear(); edits++ }

    public operator fun get(x: Int, y: Int): Int = px.get(y * w + x)
    public operator fun set(x: Int, y: Int, v: Int) { px.put(y * w + x, v); edits++ }

    public fun read(x: Int, y: Int, n: Int, into: IntArray, at: Int = 0) { val b = px.duplicate(); b.position(y * w + x); b.get(into, at, n) }
    public fun write(x: Int, y: Int, n: Int, from: IntArray, at: Int = 0) { val b = px.duplicate(); b.position(y * w + x); b.put(from, at, n); edits++ }

    public fun fill(c: RGB, alpha: Double = 1.0) {
        val row = IntArray(w)
        row.fill(c.premultiplied(u8(alpha * 255)))
        for (y in 0 until h) write(0, y, w, row)
    }
    public fun copy(): Bitmap {
        val b = Bitmap(w, h)
        b.px.duplicate().put(px.duplicate())
        return b
    }

    /** Copy of [r]; parts outside the bitmap are transparent. */
    public fun crop(r: IntRect): Bitmap {
        val out = Bitmap(r.w, r.h)
        val i = r.intersection(bounds) ?: return out
        val row = IntArray(i.w)
        for (y in i.y until i.maxY) { read(i.x, y, i.w, row); out.write(i.x - r.x, y - r.y, i.w, row) }
        return out
    }
    /** Overwrites pixels with [src] placed at (x, y). */
    public fun paste(src: Bitmap, x: Int, y: Int) {
        val i = IntRect(x, y, src.w, src.h).intersection(bounds) ?: return
        val row = IntArray(i.w)
        for (yy in i.y until i.maxY) { src.read(i.x - x, yy - y, i.w, row); write(i.x, yy, i.w, row) }
    }

    /** One pixel, not premultiplied. */
    public fun color(x: Int, y: Int): Int = unpremultiply(this[x, y])

    /** Tight bounds of pixels with alpha above [threshold]. */
    public fun alphaBounds(threshold: Int = 0): IntRect? = boundsOf(w, h) { y, hit ->
        val row = IntArray(w)
        read(0, y, w, row)
        var a = 0
        while (a < w && row[a] ushr 24 <= threshold) a++
        if (a < w) { var b = w - 1; while (row[b] ushr 24 <= threshold) b--; hit(a, b) }
    }

    /** The alpha channel as a mask. */
    public fun alphaMask(): Mask {
        val m = Mask(w, h)
        parallelRows(h) { from, to ->
            val row = IntArray(w)
            val o = ByteArray(w)
            for (y in from until to) { read(0, y, w, row); for (x in 0 until w) o[x] = (row[x] ushr 24).toByte(); m.write(0, y, w, o) }
        }
        return m
    }

    /** Runs [f] on every row, several at a time, and stores what it leaves in the array. */
    internal inline fun mapRows(crossinline f: (y: Int, row: IntArray) -> Unit) {
        parallelRows(h) { from, to ->
            val row = IntArray(w)
            for (y in from until to) { read(0, y, w, row); f(y, row); write(0, y, w, row) }
        }
    }
    public fun samePixels(o: Bitmap): Boolean = w == o.w && h == o.h && px.duplicate() == o.px.duplicate()
}

/** One 8-bit coverage value per pixel. Used for layer masks and selections; 255 reveals / is selected. */
public class Mask(w: Int, h: Int, fill: Int = 0) {
    public val w: Int = max(1, w)
    public val h: Int = max(1, h)
    private val px: ByteBuffer = PixelMemory.allocate(this.w.toLong() * this.h)
    @Volatile public var edits: Int = 0
        private set

    init {
        if (fill != 0) { val row = ByteArray(this.w); row.fill(fill.toByte()); for (y in 0 until this.h) write(0, y, this.w, row) }
    }
    public val byteCount: Int get() = w * h
    public val bounds: IntRect get() = IntRect(0, 0, w, h)
    public val buffer: ByteBuffer get() = px.duplicate().also { it.clear(); edits++ }

    public operator fun get(x: Int, y: Int): Int = px.get(y * w + x).toInt() and 255
    public operator fun set(x: Int, y: Int, v: Int) { px.put(y * w + x, v.toByte()); edits++ }
    public fun read(x: Int, y: Int, n: Int, into: ByteArray, at: Int = 0) { val b = px.duplicate(); b.position(y * w + x); b.get(into, at, n) }
    public fun write(x: Int, y: Int, n: Int, from: ByteArray, at: Int = 0) { val b = px.duplicate(); b.position(y * w + x); b.put(from, at, n); edits++ }

    public fun copy(): Mask {
        val m = Mask(w, h)
        m.buffer.put(buffer)
        return m
    }
    /** Copy of [r]; parts outside are [outside]. */
    public fun crop(r: IntRect, outside: Int = 0): Mask {
        val out = Mask(r.w, r.h, outside)
        val i = r.intersection(bounds) ?: return out
        val row = ByteArray(i.w)
        for (y in i.y until i.maxY) { read(i.x, y, i.w, row); out.write(i.x - r.x, y - r.y, i.w, row) }
        return out
    }
    public fun paste(src: Mask, x: Int, y: Int) {
        val i = IntRect(x, y, src.w, src.h).intersection(bounds) ?: return
        val row = ByteArray(i.w)
        for (yy in i.y until i.maxY) { src.read(i.x - x, yy - y, i.w, row); write(i.x, yy, i.w, row) }
    }
    public fun alphaBounds(threshold: Int = 0): IntRect? = boundsOf(w, h) { y, hit ->
        val row = ByteArray(w)
        read(0, y, w, row)
        var a = 0
        while (a < w && row[a].toInt() and 255 <= threshold) a++
        if (a < w) { var b = w - 1; while (row[b].toInt() and 255 <= threshold) b--; hit(a, b) }
    }
    public val isEmpty: Boolean get() = alphaBounds() == null
    /** Hides nothing. */
    public val isFull: Boolean get() { val row = ByteArray(w); return (0 until h).all { y -> read(0, y, w, row); row.all { it == (-1).toByte() } } }

    /** Same mask as a solid-colour bitmap (used to save masks and preview them). */
    public fun bitmap(c: RGB = RGB.BLACK): Bitmap {
        val b = Bitmap(w, h)
        val table = IntArray(256) { c.premultiplied(it) }
        parallelRows(h) { from, to ->
            val row = ByteArray(w)
            val o = IntArray(w)
            for (y in from until to) { read(0, y, w, row); for (x in 0 until w) o[x] = table[row[x].toInt() and 255]; b.write(0, y, w, o) }
        }
        return b
    }
    /** Runs [f] on every row, several at a time, and stores what it leaves in the array. */
    internal inline fun mapRows(crossinline f: (y: Int, row: ByteArray) -> Unit) {
        parallelRows(h) { from, to ->
            val row = ByteArray(w)
            for (y in from until to) { read(0, y, w, row); f(y, row); write(0, y, w, row) }
        }
    }
    /** A new mask made value by value from this one and another of the same size. */
    internal inline fun with(o: Mask, crossinline f: (Int, Int) -> Int): Mask {
        val out = copy()
        out.mapRows { y, row ->
            val b = ByteArray(w)
            o.read(0, y, w, b)
            for (x in 0 until w) row[x] = f(row[x].toInt() and 255, b[x].toInt() and 255).toByte()
        }
        return out
    }
    internal fun inverted(): Mask = copy().also { it.mapRows { _, r -> for (x in r.indices) r[x] = (255 - (r[x].toInt() and 255)).toByte() } }
    /** Moves the content; what comes in from outside is [outside]. */
    internal fun shifted(dx: Double, dy: Double, outside: Int = 0): Mask = crop(IntRect(-dx.roundInt(), -dy.roundInt(), w, h), outside)
    internal fun blurred(sigma: Double): Mask { gaussianBlur(this, sigma); return this }
}

/** [row] calls its second argument with the first and last column that count, if there are any. */
private inline fun boundsOf(w: Int, h: Int, crossinline row: (Int, (Int, Int) -> Unit) -> Unit): IntRect? {
    var left = w
    var right = -1
    var top = h
    var bottom = -1
    val lock = Any()
    parallelRows(h, 64) { from, to ->
        var l = w
        var r = -1
        var t = h
        var b = -1
        for (y in from until to) row(y) { x0, x1 -> if (x0 < l) l = x0; if (x1 > r) r = x1; if (y < t) t = y; b = y }
        synchronized(lock) { left = min(left, l); right = max(right, r); top = min(top, t); bottom = max(bottom, b) }
    }
    return if (right < 0) null else IntRect(left, top, right - left + 1, bottom - top + 1)
}

// small numeric helpers

@Suppress("NOTHING_TO_INLINE") internal inline fun u8(v: Double): Int = if (v <= 0) 0 else if (v >= 255) 255 else (v + 0.5).toInt()
@Suppress("NOTHING_TO_INLINE") internal inline fun u8(v: Float): Int = if (v <= 0) 0 else if (v >= 255) 255 else (v + 0.5f).toInt()

/** a*b/255, correctly rounded. */
@Suppress("NOTHING_TO_INLINE") internal inline fun mul255(a: Int, b: Int): Int { val t = a * b + 128; return (t + (t shr 8)) shr 8 }

/** Scales all four channels of a pixel by k/255, correctly rounded, two channels at a time. */
@Suppress("NOTHING_TO_INLINE") internal inline fun mulPixel(p: Int, k: Int): Int {
    val m = 0xFF00FF
    val lo = (p and m) * k + 0x800080
    val hi = (p ushr 8 and m) * k + 0x800080
    return (lo + (lo ushr 8 and m) ushr 8 and m) or (hi + (hi ushr 8 and m) and m.inv())
}
/** Source over, premultiplied. */
@Suppress("NOTHING_TO_INLINE") internal inline fun over(s: Int, d: Int): Int { val a = s ushr 24; return if (a == 255) s else s + mulPixel(d, 255 - a) }
/** Source over where the destination has pixels; its alpha stays. */
internal fun atop(s: Int, d: Int): Int {
    val da = d ushr 24
    val x = mulPixel(s, da)
    val y = mulPixel(d, 255 - (s ushr 24))
    return rgba(min(da, (x and 255) + (y and 255)), min(da, (x shr 8 and 255) + (y shr 8 and 255)), min(da, (x shr 16 and 255) + (y shr 16 and 255)), da)
}
@Suppress("NOTHING_TO_INLINE") internal inline fun rgba(r: Int, g: Int, b: Int, a: Int): Int = r or (g shl 8) or (b shl 16) or (a shl 24)
@Suppress("NOTHING_TO_INLINE") internal inline fun unmul(c: Int, a: Int): Int = min(255, (c * 255 + a / 2) / a)

public fun unpremultiply(p: Int): Int {
    val a = p ushr 24
    return if (a == 255) p else if (a == 0) 0 else rgba(unmul(p and 255, a), unmul(p shr 8 and 255, a), unmul(p shr 16 and 255, a), a)
}
public fun premultiply(p: Int): Int {
    val a = p ushr 24
    return if (a == 255) p else mulPixel(p and 0xFFFFFF, a) or (a shl 24)
}

/** Rounds halves away from zero (Kotlin's `round` goes to the even number). */
internal fun Double.rounded(): Double = if (this < 0) -floor(-this + 0.5) else floor(this + 0.5)
internal fun Double.roundInt(): Int = rounded().toInt()

public data class RGB(val r: Int, val g: Int, val b: Int) {
    val hex: String get() = "#" + listOf(r, g, b).joinToString("") { it.toString(16).padStart(2, '0') }
    val luminance: Double get() = 0.299 * r + 0.587 * g + 0.114 * b
    internal fun premultiplied(a: Int): Int = rgba(mul255(r, a), mul255(g, a), mul255(b, a), a)

    public companion object {
        public val BLACK: RGB = RGB(0, 0, 0)
        public val WHITE: RGB = RGB(255, 255, 255)
        /** "#rrggbb" or "#rgb"; anything unreadable is black. */
        public fun of(hex: String): RGB {
            var s = hex.removePrefix("#")
            if (s.length == 3) s = s.map { "$it$it" }.joinToString("")
            val n = s.take(6).toIntOrNull(16) ?: 0
            return RGB(n shr 16 and 255, n shr 8 and 255, n and 255)
        }
    }
}
