package dev.hamzawi.halftone.core

import kotlin.math.abs
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.sqrt

/** A slider in the UI for one named parameter. */
public class ParamDef(public val key: String, public val label: String, public val min: Double, public val max: Double, public val def: Double, public val step: Double = 1.0) {
    internal constructor(key: String, label: String, min: Int, max: Int, def: Int) : this(key, label, min.toDouble(), max.toDouble(), def.toDouble())
    /** 0/1 parameters are shown as switches. */
    public val isToggle: Boolean get() = min == 0.0 && max == 1.0 && step == 1.0
}

/** [id] is the name used in `.halftone` files. */
public enum class AdjustType(public val id: String, public val label: String, public vararg val params: ParamDef) {
    BRIGHTNESS_CONTRAST("brightnessContrast", "Brightness/Contrast", ParamDef("brightness", "Brightness", -150, 150, 0), ParamDef("contrast", "Contrast", -100, 100, 0)),
    LEVELS("levels", "Levels", ParamDef("inBlack", "Input black", 0, 253, 0), ParamDef("gamma", "Midtones", 0.1, 9.99, 1.0, 0.01), ParamDef("inWhite", "Input white", 2, 255, 255),
        ParamDef("outBlack", "Output black", 0, 255, 0), ParamDef("outWhite", "Output white", 0, 255, 255)),
    CURVES("curves", "Curves"),
    EXPOSURE("exposure", "Exposure", ParamDef("exposure", "Exposure", -5.0, 5.0, 0.0, 0.01), ParamDef("offset", "Offset", -0.5, 0.5, 0.0, 0.001), ParamDef("gamma", "Gamma", 0.1, 9.99, 1.0, 0.01)),
    HUE_SATURATION("hueSaturation", "Hue/Saturation", ParamDef("hue", "Hue", -180, 180, 0), ParamDef("saturation", "Saturation", -100, 100, 0),
        ParamDef("lightness", "Lightness", -100, 100, 0), ParamDef("colorize", "Colorize", 0, 1, 0)),
    COLOR_BALANCE("colorBalance", "Color Balance",
        ParamDef("sCR", "Shadows: cyan – red", -100, 100, 0), ParamDef("sMG", "Shadows: magenta – green", -100, 100, 0), ParamDef("sYB", "Shadows: yellow – blue", -100, 100, 0),
        ParamDef("mCR", "Midtones: cyan – red", -100, 100, 0), ParamDef("mMG", "Midtones: magenta – green", -100, 100, 0), ParamDef("mYB", "Midtones: yellow – blue", -100, 100, 0),
        ParamDef("hCR", "Highlights: cyan – red", -100, 100, 0), ParamDef("hMG", "Highlights: magenta – green", -100, 100, 0), ParamDef("hYB", "Highlights: yellow – blue", -100, 100, 0)),
    VIBRANCE("vibrance", "Vibrance", ParamDef("vibrance", "Vibrance", -100, 100, 0), ParamDef("saturation", "Saturation", -100, 100, 0)),
    BLACK_WHITE("blackWhite", "Black & White", ParamDef("reds", "Reds", -200, 300, 40), ParamDef("yellows", "Yellows", -200, 300, 60), ParamDef("greens", "Greens", -200, 300, 40),
        ParamDef("cyans", "Cyans", -200, 300, 60), ParamDef("blues", "Blues", -200, 300, 20), ParamDef("magentas", "Magentas", -200, 300, 80)),
    INVERT("invert", "Invert"),
    THRESHOLD("threshold", "Threshold", ParamDef("level", "Level", 1, 255, 128)),
    POSTERIZE("posterize", "Posterize", ParamDef("levels", "Levels", 2, 255, 4));

    public companion object { public fun of(id: String?): AdjustType? = entries.firstOrNull { it.id == id } }
}

public data class CurvePoint(val x: Double, val y: Double)

/** An adjustment and its settings. [curves] holds control points per channel ("rgb", "r", "g", "b"), for curves only. */
@ConsistentCopyVisibility
public data class Adjustment private constructor(val type: AdjustType, val values: Map<String, Double>, val curves: Map<String, List<CurvePoint>>) {
    public constructor(type: AdjustType, vararg values: Pair<String, Double>) :
        this(type, type.params.associate { it.key to it.def } + values, if (type == AdjustType.CURVES) CHANNELS.associateWith { IDENTITY } else emptyMap())

    public operator fun get(k: String): Double = values[k] ?: type.params.firstOrNull { it.key == k }?.def ?: 0.0
    public fun with(k: String, v: Double): Adjustment = Adjustment(type, values + (k to v), curves)
    public fun withCurve(channel: String, points: List<CurvePoint>): Adjustment = Adjustment(type, values, curves + (channel to points))

    public companion object {
        public val CHANNELS: List<String> = listOf("rgb", "r", "g", "b")
        public val IDENTITY: List<CurvePoint> = listOf(CurvePoint(0.0, 0.0), CurvePoint(255.0, 255.0))
    }
}

/** Rounds half up, then clamps, like the web version. */
private inline fun lut(f: (Double) -> Double) = IntArray(256) { val v = floor(f(it.toDouble()) + 0.5); if (v.isNaN() || v <= 0) 0 else if (v >= 255) 255 else v.toInt() }

/** Monotone cubic interpolation through the control points, as a 256-entry table. */
public fun curveLut(points: List<CurvePoint>): IntArray {
    val p = points.sortedBy { it.x }
    val n = p.size
    if (n < 2) return lut { it }
    val dx = DoubleArray(n - 1) { val d = p[it + 1].x - p[it].x; if (d == 0.0) 1e-6 else d }
    val m = DoubleArray(n - 1) { (p[it + 1].y - p[it].y) / dx[it] }
    val t = DoubleArray(n)
    t[0] = m[0]
    t[n - 1] = m[n - 2]
    for (i in 1 until n - 1) t[i] = if (m[i - 1] * m[i] <= 0) 0.0 else (m[i - 1] + m[i]) / 2
    for (i in 0 until n - 1) {
        if (m[i] == 0.0) { t[i] = 0.0; t[i + 1] = 0.0; continue }
        val a = t[i] / m[i]
        val b = t[i + 1] / m[i]
        val s = a * a + b * b
        if (s > 9) { val k = 3 / sqrt(s); t[i] = k * a * m[i]; t[i + 1] = k * b * m[i] }
    }
    return lut { x ->
        if (x <= p[0].x) p[0].y else if (x >= p[n - 1].x) p[n - 1].y else {
            var i = 0
            while (x > p[i + 1].x) i++
            val h = dx[i]
            val u = (x - p[i].x) / h
            val u2 = u * u
            val u3 = u2 * u
            (2 * u3 - 3 * u2 + 1) * p[i].y + (u3 - 2 * u2 + u) * h * t[i] + (-2 * u3 + 3 * u2) * p[i + 1].y + (u3 - u2) * h * t[i + 1]
        }
    }
}

private fun hue2rgb(p: Double, q: Double, t0: Double): Double {
    val t = if (t0 < 0) t0 + 1 else if (t0 > 1) t0 - 1 else t0
    return if (t < 1 / 6.0) p + (q - p) * 6 * t else if (t < 0.5) q else if (t < 2 / 3.0) p + (q - p) * (2 / 3.0 - t) * 6 else p
}
/** Hue as 0..6, or 0 for grays. */
private fun hue6(r: Int, g: Int, b: Int, mx: Int, mn: Int): Double {
    if (mx == mn) return 0.0
    val d = (mx - mn).toDouble()
    return if (mx == r) (g - b) / d + (if (g < b) 6 else 0) else if (mx == g) (b - r) / d + 2 else (r - g) / d + 4
}

/**
 * An adjustment with its tables prepared. Changes n straight RGBA pixels of an array in place; alpha is kept.
 * Every pixel is independent, so it can run on any part of an image and from several threads.
 */
internal fun interface AdjustKernel { fun run(px: IntArray, n: Int) }

private fun table(r: IntArray, g: IntArray = r, b: IntArray = r) = AdjustKernel { d, n ->
    for (i in 0 until n) { val p = d[i]; d[i] = r[p and 255] or (g[p shr 8 and 255] shl 8) or (b[p shr 16 and 255] shl 16) or (p and (255 shl 24)) }
}
private inline fun each(crossinline f: (Int, Int, Int) -> Int) = AdjustKernel { d, n ->
    for (i in 0 until n) { val p = d[i]; d[i] = f(p and 255, p shr 8 and 255, p shr 16 and 255) or (p and (255 shl 24)) }
}
private fun rgb(r: Int, g: Int, b: Int) = r or (g shl 8) or (b shl 16)

internal fun kernel(a: Adjustment): AdjustKernel = when (a.type) {
    AdjustType.BRIGHTNESS_CONTRAST -> {
        val b = a["brightness"]
        val c = a["contrast"] / 100
        val k = if (c > 0) 1 / (1 - c * 0.99) else 1 + c
        table(lut { (it + b - 127.5) * k + 127.5 })
    }
    AdjustType.LEVELS -> {
        val ib = a["inBlack"]
        val iw = a["inWhite"]
        val g = max(0.01, a["gamma"])
        val ob = a["outBlack"]
        val ow = a["outWhite"]
        table(lut { ob + ((it - ib) / max(1.0, iw - ib)).coerceIn(0.0, 1.0).pow(1 / g) * (ow - ob) })
    }
    AdjustType.CURVES -> {
        val t = Adjustment.CHANNELS.map { curveLut(a.curves[it] ?: Adjustment.IDENTITY) }
        fun via(c: IntArray) = IntArray(256) { t[0][c[it]] }
        table(via(t[1]), via(t[2]), via(t[3]))
    }
    AdjustType.EXPOSURE -> {
        val k = 2.0.pow(a["exposure"])
        val off = a["offset"]
        val g = max(0.01, a["gamma"])
        table(lut { max(0.0, (it / 255).pow(2.2) * k + off).pow(1 / g).pow(1 / 2.2) * 255 })
    }
    AdjustType.HUE_SATURATION -> {
        val dh = a["hue"] / 360
        val ds = a["saturation"] / 100
        val dl = a["lightness"] / 100
        val colorize = a["colorize"] >= 0.5
        val hc = (a["hue"] + 180) / 360
        val sc = (0.25 + ds * 0.75).coerceIn(0.0, 1.0)
        each { r, g, b ->
            val mx = max(r, max(g, b))
            val mn = min(r, min(g, b))
            var l = (mx + mn) / 510.0
            var h = hc
            var s = sc
            if (!colorize) {
                h = (hue6(r, g, b, mx, mn) / 6 + dh + 1) % 1
                s = if (mx == mn) 0.0 else (mx - mn) / 255.0 / (if (l > 0.5) 2 - 2 * l else 2 * l)
                s = if (ds > 0) (if (s > 0) s + (1 - s) * ds else s) else s * (1 + ds)
            }
            l = if (dl > 0) l + (1 - l) * dl else l * (1 + dl)
            if (s == 0.0) { val v = u8(l * 255); rgb(v, v, v) } else {
                val q = if (l < 0.5) l * (1 + s) else l + s - l * s
                val p = 2 * l - q
                rgb(u8(hue2rgb(p, q, h + 1 / 3.0) * 255), u8(hue2rgb(p, q, h) * 255), u8(hue2rgb(p, q, h - 1 / 3.0) * 255))
            }
        }
    }
    AdjustType.COLOR_BALANCE -> {
        val (tr, tg, tb) = listOf("CR", "MG", "YB").map { ch ->
            val s = a["s$ch"]
            val m = a["m$ch"]
            val h = a["h$ch"]
            lut { v ->
                val x = v / 255
                v + (s * max(0.0, 1 - x / 0.33) + m * max(0.0, 1 - abs(x - 0.5) * 2) + h * max(0.0, (x - 0.67) / 0.33)) * 0.5
            }
        }
        each { r0, g0, b0 ->
            val r = tr[r0]
            val g = tg[g0]
            val b = tb[b0]
            val k = 0.299 * (r0 - r) + 0.587 * (g0 - g) + 0.114 * (b0 - b) // keep luminosity
            rgb(u8(r + k), u8(g + k), u8(b + k))
        }
    }
    AdjustType.VIBRANCE -> {
        val vib = a["vibrance"] / 100
        val sat = a["saturation"] / 100
        each { r, g, b ->
            val avg = (r + g + b) / 3.0
            val amt = 1 + sat + vib * (1 - (max(r, max(g, b)) - min(r, min(g, b))) / 255.0) * 1.5
            rgb(u8(avg + (r - avg) * amt), u8(avg + (g - avg) * amt), u8(avg + (b - avg) * amt))
        }
    }
    AdjustType.BLACK_WHITE -> {
        val w = listOf("reds", "yellows", "greens", "cyans", "blues", "magentas").map { a[it] / 100 }.toDoubleArray()
        each { r, g, b ->
            val mx = max(r, max(g, b))
            val mn = min(r, min(g, b))
            val h = hue6(r, g, b, mx, mn)
            val i = h.toInt() % 6
            val f = h - floor(h)
            val v = u8(mn + (mx - mn) * (w[i] * (1 - f) + w[(i + 1) % 6] * f))
            rgb(v, v, v)
        }
    }
    AdjustType.INVERT -> table(lut { 255 - it })
    AdjustType.THRESHOLD -> {
        val level = a["level"]
        each { r, g, b -> if (0.299 * r + 0.587 * g + 0.114 * b >= level) 0xFFFFFF else 0 }
    }
    AdjustType.POSTERIZE -> {
        val n = max(2.0, a["levels"].rounded())
        table(lut { ((it / 255 * (n - 1)).rounded() * 255 / (n - 1)).rounded() })
    }
}

/** An adjusted copy of an image. */
public fun adjusted(src: Bitmap, a: Adjustment): Bitmap {
    val k = kernel(a)
    val out = src.copy()
    out.mapRows { _, row ->
        for (i in row.indices) row[i] = unpremultiply(row[i])
        k.run(row, row.size)
        for (i in row.indices) row[i] = premultiply(row[i])
    }
    return out
}

/** 256-bin luminance histogram of visible pixels (sampled on large images). */
public fun histogram(b: Bitmap): IntArray {
    val h = IntArray(256)
    val n = b.w.toLong() * b.h
    val step = max(1, n / 400_000)
    for (i in 0 until n step step) {
        val p = b.color((i % b.w).toInt(), (i / b.w).toInt())
        if (p ushr 24 != 0) h[u8(0.299 * (p and 255) + 0.587 * (p shr 8 and 255) + 0.114 * (p shr 16 and 255))]++
    }
    return h
}
