package dev.hamzawi.halftone.core

import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.charset.Charset
import java.util.zip.DataFormatException
import java.util.zip.Inflater
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min

/**
 * PSD documents: layers, groups, masks, blend modes, adjustment layers and layer effects.
 * Written from Adobe's published file format specification.
 */
public object PSD {
    public class Result(public val doc: Doc, public val warnings: List<String>)

    /** Opens a file. [data] may be a mapped file, so that it never has to fit in memory. */
    public fun read(data: ByteBuffer, name: String): Result = PsdReader(data).read(name)
    /** Writes a layered PSD and returns what couldn't be kept. Text and shapes are written as pixels. */
    public fun write(doc: Doc, out: java.io.OutputStream): List<String> = PsdWriter(doc).write(out)

    public fun isPSD(start: ByteArray): Boolean = start.size >= 4 && String(start, 0, 4, Charsets.ISO_8859_1) == "8BPS"

    internal val blends = listOf(
        "norm" to BlendMode.NORMAL, "dark" to BlendMode.DARKEN, "mul " to BlendMode.MULTIPLY, "idiv" to BlendMode.COLOR_BURN, "lite" to BlendMode.LIGHTEN, "scrn" to BlendMode.SCREEN,
        "div " to BlendMode.COLOR_DODGE, "lddg" to BlendMode.ADD, "over" to BlendMode.OVERLAY, "sLit" to BlendMode.SOFT_LIGHT, "hLit" to BlendMode.HARD_LIGHT, "diff" to BlendMode.DIFFERENCE,
        "smud" to BlendMode.EXCLUSION, "hue " to BlendMode.HUE, "sat " to BlendMode.SATURATION, "colr" to BlendMode.COLOR, "lum " to BlendMode.LUMINOSITY,
    )
}

private fun damaged(): Nothing = throw EditError("This PSD file is damaged or cut short")

/** Reads big-endian values between two positions of a buffer. */
private class Source(private val d: ByteBuffer, private var p: Int, private val end: Int) {
    val left get() = end - p
    fun fresh() = Source(d, p, end)
    fun need(n: Int) { if (n < 0 || n > left) damaged() }
    fun u8(): Int { need(1); return d.get(p++).toInt() and 255 }
    fun u16(): Int { need(2); p += 2; return d.getShort(p - 2).toInt() and 0xFFFF }
    fun i16(): Int = u16().toShort().toInt()
    fun i32(): Int { need(4); p += 4; return d.getInt(p - 4) }
    /** A length or a count. Anything over 2 GB can't be right. */
    fun size(): Int { val n = i32(); if (n < 0) damaged(); return n }
    fun f32() = sane(Float.fromBits(i32()).toDouble())
    fun f64(): Double { need(8); p += 8; return sane(d.getDouble(p - 8)) }
    /** Damaged files can hold numbers that no later step could work with. */
    private fun sane(v: Double) = if (v.isFinite()) v.coerceIn(-1e6, 1e6) else 0.0
    /** A number of things that each take at least one byte. */
    fun count(): Int { val n = size(); need(n); return n }
    fun bytes(into: ByteArray, n: Int) { need(n); val b = d.duplicate(); b.position(p); b.get(into, 0, n); p += n }
    fun data(n: Int): ByteArray { need(n); return ByteArray(n).also { bytes(it, n) } }
    fun tag() = String(data(4), Charsets.ISO_8859_1)
    fun skip(n: Int) { need(n); p += n }
    /** The next [n] bytes, which are skipped here. */
    fun block(n: Int): Source { need(n); p += n; return Source(d, p - n, p) }
    fun unicode(): String {
        val n = size()
        if (n > left / 2) damaged()
        return String(CharArray(n) { u16().toChar() }).trimEnd('\u0000')
    }
}

private class Record {
    var rect = IntRect(0, 0, 0, 0)
    val channels = ArrayList<Pair<Int, Int>>()
    var blend = "norm"
    var opacity = 255
    var clip = false
    var flags = 0
    var maskRect: IntRect? = null
    var maskDefault = 0
    var maskOff = false
    var name = ""
    val blocks = HashMap<String, Source>()
    var bitmap: Bitmap? = null
    var maskPixels: Mask? = null
    fun block(vararg keys: String): Source? = keys.firstNotNullOfOrNull { blocks[it] }?.fresh()
}

private class PsdReader(data: ByteBuffer) {
    private val r = Source(data.duplicate().order(ByteOrder.BIG_ENDIAN), data.position(), data.limit())
    private val warnings = LinkedHashSet<String>()
    private fun warn(s: String) { warnings += s }

    fun read(name: String): PSD.Result {
        if (r.left < 4 || r.tag() != "8BPS") throw EditError("This isn’t a PSD file")
        if (r.u16() != 1) throw EditError("Large document files (PSB) can’t be opened yet")
        r.skip(6)
        val channels = r.u16()
        val h = r.size()
        val w = r.size()
        val depth = r.u16()
        val mode = r.u16()
        if (depth != 8 && depth != 16) throw EditError("Only 8-bit and 16-bit PSD files can be opened")
        if (mode != 3 && mode != 1) throw EditError("Only RGB and grayscale PSD files can be opened")
        Doc.sizeProblem(w, h)?.let { throw EditError(it) }
        if (depth == 16) warn("16-bit colour was converted to 8-bit")
        val gray = mode == 1
        val wide = depth == 16
        r.skip(r.size())
        val doc = Doc(w, h, name)
        val light = resources(r.block(r.size()), doc)

        val info = r.block(r.size())
        var records = emptyList<Record>()
        if (info.left >= 4) {
            var li = info.block(info.size())
            if (li.left < 2 && info.left >= 4) { // 16-bit files keep their layers in a tagged block instead
                info.skip(min(info.left, info.size()))
                while (info.left >= 12) {
                    info.tag()
                    val key = info.tag()
                    val n = info.size()
                    val b = info.block(min(n, info.left))
                    if (key == "Lr16") li = b
                    if (n % 4 != 0) info.skip(min(info.left, 4 - n % 4))
                }
            }
            if (li.left >= 2) records = layers(li, wide, gray)
        }

        val stack = arrayListOf(ArrayList<Layer>())
        for (rec in records) {
            var section = 0
            var blend = rec.blend
            rec.block("lsct", "lsdk")?.let { b -> section = b.i32(); if (b.left >= 8) { b.skip(4); blend = b.tag() } }
            if (section == 3) { stack.add(ArrayList()); continue }
            val l = if (section == 1 || section == 2) Layer(LayerKind.GROUP, rec.name).also { g ->
                g.expanded = section == 1
                if (stack.size > 1) g.children = stack.removeAt(stack.size - 1)
            } else layer(rec) ?: continue
            val mode = PSD.blends.firstOrNull { it.first == blend }?.second
            if (mode == null && blend != "pass") warn("Some blend modes aren’t supported and are shown as Normal")
            val mask = rec.maskRect?.let { mr -> Mask(w, h, rec.maskDefault).also { m -> rec.maskPixels?.let { m.paste(it, mr.x, mr.y) } } }
            l.props = l.props.copy(
                blend = mode ?: BlendMode.NORMAL, opacity = rec.opacity / 255.0, visible = rec.flags and 2 == 0, clip = rec.clip, lockAlpha = rec.flags and 1 != 0,
                mask = mask, maskEnabled = mask == null || !rec.maskOff,
            )
            if (l.kind != LayerKind.ADJUSTMENT) rec.block("lfx2", "lmfx")?.let { b ->
                try { b.skip(4); l.styles = styles(versioned(b), light) } catch (_: EditError) { warn("The effects of “${rec.name}” couldn’t be read") }
            }
            stack.last().add(l)
        }
        doc.layers = stack.flatten().ifEmpty { listOf(Layer(LayerKind.RASTER, "Background", flat(doc, channels, wide, gray))) }
        doc.activeId = doc.layers.last().id
        return PSD.Result(doc, warnings.toList())
    }

    /** Reads the guides, and returns the angle of the light that effects share. */
    private fun resources(res: Source, doc: Doc): Double {
        var light = 120.0
        while (res.left >= 12) {
            if (res.tag() != "8BIM") break
            val id = res.u16()
            val n = res.u8()
            res.skip(n + (n + 1) % 2)
            val size = res.size()
            val b = res.block(size)
            if (size % 2 == 1 && res.left > 0) res.skip(1)
            if (id == 1037 && size >= 4) light = b.i32().toDouble()
            if (id == 1032 && size >= 16) {
                b.skip(12)
                repeat(min(b.size(), b.left / 5)) { val at = b.i32() / 32.0; if (b.u8() == 1) doc.guidesH += at else doc.guidesV += at }
            }
        }
        return light
    }

    /** A pixel, text or adjustment layer, or null for kinds that are left out. */
    private fun layer(rec: Record): Layer? {
        adjustment(rec)?.let { a -> return Layer(LayerKind.ADJUSTMENT, rec.name).also { it.adjust = a } }
        if (rec.block("blwh", "mixr", "phfl", "grdm", "selc", "clrL") != null) { warn("“${rec.name}” is a kind of adjustment Halftone doesn’t have, so it was left out"); return null }
        val l = Layer(LayerKind.RASTER, rec.name, rec.bitmap ?: Bitmap(1, 1), rec.rect.x, rec.rect.y)
        if (rec.block("SoCo", "GdFl", "PtFl", "vmsk", "vsms") != null) warn(if (rec.rect.isEmpty) "“${rec.name}” is a fill or shape without pixels in the file and appears empty" else "Shape and fill layers were opened as pixels")
        val t = rec.block("TySh")?.let { try { text(it) } catch (_: EditError) { null } }
        if (t != null) l.props = l.props.copy(kind = LayerKind.TEXT, text = t)
        return l
    }

    private fun layers(r: Source, wide: Boolean, gray: Boolean): List<Record> {
        val out = List(abs(r.i16())) { record(r) }
        for (l in out) {
            val ids = l.channels.map { it.first }
            for ((id, size) in l.channels) {
                val b = r.block(size)
                val box = (if (id == -2) l.maskRect else l.rect) ?: continue
                if (box.isEmpty || id < -2 || id > 2 || b.left < 2 || (gray && id > 0)) continue
                val kind = b.u16()
                if (id == -2) {
                    val m = Mask(box.w, box.h)
                    l.maskPixels = m
                    rows(b, kind, box.w, box.h, wide) { y, row -> m.write(0, y, box.w, row) }
                } else if (l.adjusts) continue
                else {
                    val p = l.bitmap ?: Bitmap(box.w, box.h).also { l.bitmap = it }
                    rows(b, kind, box.w, box.h, wide, plane(p, id, gray))
                }
            }
            if (0 !in ids) l.bitmap = null
            l.bitmap?.let { finish(it, gray, 1 in ids, 2 in ids, -1 in ids) }
        }
        return out
    }
    private val Record.adjusts get() = rect.isEmpty

    /** Stores rows of one channel in the matching byte of each pixel. */
    private fun plane(b: Bitmap, id: Int, gray: Boolean): (Int, ByteArray) -> Unit {
        val px = IntArray(b.w)
        val shift = if (id < 0) 24 else id * 8
        return { y, row ->
            b.read(0, y, b.w, px)
            for (x in px.indices) { val v = row[x].toInt() and 255; px[x] = px[x] or if (gray && id == 0) v * 0x10101 else v shl shift }
            b.write(0, y, b.w, px)
        }
    }
    /** Fills in channels the file doesn't have, then premultiplies. */
    private fun finish(b: Bitmap, gray: Boolean, green: Boolean, blue: Boolean, alpha: Boolean) = b.mapRows { _, row ->
        for (x in row.indices) {
            var p = row[x]
            if (!gray && !green) p = p or (p and 255 shl 8)
            if (!gray && !blue) p = p or (p and 255 shl 16)
            row[x] = premultiply(if (alpha) p else p or (255 shl 24))
        }
    }

    /** The flattened image, for files without layers. */
    private fun flat(doc: Doc, channels: Int, wide: Boolean, gray: Boolean): Bitmap {
        val kind = r.u16()
        val ids = (if (gray) listOf(0, -1) else listOf(0, 1, 2, -1)).take(channels)
        if (kind != 0 && kind != 1) throw EditError("This PSD’s compression isn’t supported")
        val b = Bitmap(doc.w, doc.h)
        val counts = if (kind == 1) { if (channels.toLong() * doc.h * 2 > r.left) damaged(); IntArray(doc.h * channels) { r.u16() } } else null
        ids.forEachIndexed { c, id ->
            val put = plane(b, id, gray)
            if (counts != null) unpackRows(r, counts.copyOfRange(c * doc.h, (c + 1) * doc.h), doc.w, wide, put) else rawRows(r, doc.w, doc.h, wide, put)
        }
        finish(b, gray, 1 in ids, 2 in ids, -1 in ids)
        return b
    }

    private fun record(r: Source): Record {
        val l = Record()
        fun rect(r: Source): IntRect {
            val t = r.i32()
            val lf = r.i32()
            val b = r.i32()
            val rt = r.i32()
            if (listOf(t, lf, b, rt).any { abs(it.toLong()) > 1_000_000 }) damaged()
            val q = IntRect(lf, t, max(0, rt - lf), max(0, b - t))
            if (q.w > 60000 || q.h > 60000 || q.area > 200_000_000) throw EditError("This PSD has a layer that is too large")
            return q
        }
        l.rect = rect(r)
        repeat(r.u16()) { l.channels += r.i16() to r.size() }
        if (r.tag() != "8BIM") damaged()
        l.blend = r.tag()
        l.opacity = r.u8()
        l.clip = r.u8() != 0
        l.flags = r.u8()
        r.skip(1)
        val x = r.block(r.size())
        val m = x.block(x.size())
        if (m.left >= 18) { l.maskRect = rect(m); l.maskDefault = m.u8(); l.maskOff = m.u8() and 2 != 0 }
        x.skip(x.size())
        val n = x.u8()
        l.name = String(x.data(n), macRoman)
        x.skip(min(x.left, (4 - (n + 1) % 4) % 4))
        while (x.left >= 12) {
            val sig = x.tag()
            if (sig != "8BIM" && sig != "8B64") break
            val key = x.tag()
            val size = x.size()
            l.blocks[key] = x.block(size)
            if (size % 2 == 1 && x.left > 0) x.skip(1)
        }
        l.block("luni")?.let { try { l.name = it.unicode() } catch (_: EditError) { /* the short name will do */ } }
        return l
    }

    // pixel rows, always handed on as 8-bit samples

    private fun rows(b: Source, kind: Int, w: Int, h: Int, wide: Boolean, put: (Int, ByteArray) -> Unit) = when (kind) {
        0 -> rawRows(b, w, h, wide, put)
        1 -> unpackRows(b, IntArray(h) { b.u16() }, w, wide, put)
        2, 3 -> inflateRows(b, w, h, wide, kind == 3, put)
        else -> damaged()
    }
    private fun narrow(row: ByteArray, w: Int, wide: Boolean) { if (wide) for (x in 0 until w) row[x] = row[x * 2] }
    private fun rawRows(b: Source, w: Int, h: Int, wide: Boolean, put: (Int, ByteArray) -> Unit) {
        val row = ByteArray(if (wide) w * 2 else w)
        for (y in 0 until h) { b.bytes(row, row.size); narrow(row, w, wide); put(y, row) }
    }
    /** PackBits. */
    private fun unpackRows(b: Source, counts: IntArray, w: Int, wide: Boolean, put: (Int, ByteArray) -> Unit) {
        val row = ByteArray(if (wide) w * 2 else w)
        var s = ByteArray(0)
        for ((y, n) in counts.withIndex()) {
            if (s.size < n) s = ByteArray(n)
            b.bytes(s, n)
            row.fill(0)
            var i = 0
            var o = 0
            while (i < n && o < row.size) {
                val c = s[i++].toInt()
                if (c >= 0) { val k = min(c + 1, min(n - i, row.size - o)); s.copyInto(row, o, i, i + k); i += k; o += k }
                else if (c > -128 && i < n) { val k = min(1 - c, row.size - o); row.fill(s[i++], o, o + k); o += k }
            }
            narrow(row, w, wide)
            put(y, row)
        }
    }
    private fun inflateRows(b: Source, w: Int, h: Int, wide: Boolean, predicted: Boolean, put: (Int, ByteArray) -> Unit) {
        val z = Inflater()
        val chunk = ByteArray(1 shl 14)
        val row = ByteArray(if (wide) w * 2 else w)
        try {
            for (y in 0 until h) {
                var o = 0
                while (o < row.size) {
                    val n = z.inflate(row, o, row.size - o)
                    o += n
                    if (n == 0) {
                        if (z.finished() || z.needsDictionary() || b.left == 0) damaged()
                        val k = min(b.left, chunk.size)
                        b.bytes(chunk, k)
                        z.setInput(chunk, 0, k)
                    }
                }
                if (predicted) { // each value is stored as the difference from the one to its left
                    if (!wide) for (x in 1 until w) row[x] = (row[x] + row[x - 1]).toByte() else {
                        var last = 0
                        for (x in 0 until w) { last += (row[x * 2].toInt() and 255 shl 8) + (row[x * 2 + 1].toInt() and 255); row[x * 2] = (last shr 8).toByte(); row[x * 2 + 1] = last.toByte() }
                    }
                }
                narrow(row, w, wide)
                put(y, row)
            }
        } catch (_: DataFormatException) { damaged() } finally { z.end() }
    }

    // adjustments

    private fun adjustment(r: Record): Adjustment? {
        val a = rawAdjustment(r) ?: return null
        return a.type.params.fold(a) { x, p -> x.with(p.key, x[p.key].coerceIn(p.min, p.max)) }
    }
    private fun rawAdjustment(r: Record): Adjustment? {
        val newer = r.block("CgEd")?.let { try { versioned(it) } catch (_: EditError) { null } }
        (newer?.get("Brgh") as? Double)?.let { return Adjustment(AdjustType.BRIGHTNESS_CONTRAST, "brightness" to it, "contrast" to (newer["Cntr"] as? Double ?: 0.0)) }
        fun Source.n() = i16().toDouble()
        r.block("brit")?.let { return Adjustment(AdjustType.BRIGHTNESS_CONTRAST, "brightness" to it.n(), "contrast" to it.n()) }
        r.block("levl")?.let { b -> b.skip(2); return Adjustment(AdjustType.LEVELS, "inBlack" to b.n(), "inWhite" to b.n(), "outBlack" to b.n(), "outWhite" to b.n(), "gamma" to b.n() / 100) }
        r.block("curv")?.let { b ->
            var a = Adjustment(AdjustType.CURVES)
            if (b.u8() != 0) return a
            val version = b.u16()
            val mask = b.i32()
            for (i in 0..3) if (if (version == 1) mask shr i and 1 == 1 else i < mask) {
                val points = List(b.u16()) { val y = b.u16().toDouble(); CurvePoint(b.u16().toDouble(), y) }
                if (points.size > 1) a = a.withCurve(Adjustment.CHANNELS[i], points)
            }
            return a
        }
        r.block("expA")?.let { b -> b.skip(2); return Adjustment(AdjustType.EXPOSURE, "exposure" to b.f32(), "offset" to b.f32(), "gamma" to b.f32()) }
        r.block("vibA")?.let { val d = versioned(it); return Adjustment(AdjustType.VIBRANCE, "vibrance" to (d["vibrance"] as? Double ?: 0.0), "saturation" to (d["Strt"] as? Double ?: 0.0)) }
        r.block("hue2")?.let { b ->
            b.skip(2)
            val on = b.u8() != 0
            b.skip(1)
            val v = List(6) { b.n() }
            return if (on && (v[0] != 0.0 || v[1] != 0.0 || v[2] != 0.0)) Adjustment(
                AdjustType.HUE_SATURATION, "hue" to (if (v[0] < 0) v[0] + 360 else v[0]) - 180, "saturation" to ((v[1] / 100 - 0.25) / 0.75 * 100).rounded().coerceIn(-100.0, 100.0), "lightness" to v[2], "colorize" to 1.0,
            ) else Adjustment(AdjustType.HUE_SATURATION, "hue" to v[3], "saturation" to v[4], "lightness" to v[5], "colorize" to if (on) 1.0 else 0.0)
        }
        r.block("blnc")?.let { b -> return Adjustment(AdjustType.COLOR_BALANCE, *listOf("s", "m", "h").flatMap { t -> listOf("CR", "MG", "YB").map { t + it to b.n() } }.toTypedArray()) }
        r.block("nvrt")?.let { return Adjustment(AdjustType.INVERT) }
        r.block("post")?.let { return Adjustment(AdjustType.POSTERIZE, "levels" to it.n()) }
        r.block("thrs")?.let { return Adjustment(AdjustType.THRESHOLD, "level" to it.n()) }
        return null
    }

    // descriptors

    private fun versioned(r: Source): Json { r.skip(4); return descriptor(r, 0) }
    private fun key(r: Source): String { val n = r.size(); return if (n == 0) r.tag() else String(r.data(n), Charsets.UTF_8) }
    private fun descriptor(r: Source, depth: Int): Json {
        if (depth > 40) damaged()
        r.unicode()
        key(r)
        val out = HashMap<String, Any>()
        repeat(r.count()) { val k = key(r); out[k] = value(r, r.tag(), depth) }
        return out
    }
    private fun value(r: Source, type: String, depth: Int): Any = when (type) {
        "Objc", "GlbO" -> descriptor(r, depth + 1)
        "VlLs" -> { if (depth > 40) damaged(); List(r.count()) { value(r, r.tag(), depth + 1) } }
        "doub" -> r.f64()
        "UntF" -> { r.skip(4); r.f64() }
        "TEXT" -> r.unicode()
        "enum" -> { key(r); key(r) }
        "long" -> r.i32().toDouble()
        "comp" -> { r.skip(4); (r.i32().toLong() and 0xFFFFFFFF).toDouble() }
        "bool" -> r.u8() != 0
        "tdta", "alis" -> r.data(r.size())
        "type", "GlbC" -> { r.unicode(); key(r) }
        else -> throw EditError("Unknown value in PSD")
    }

    private fun styles(d: Json, light: Double): LayerStyles? {
        val shown = d["masterFXSwitch"] as? Boolean ?: true
        val scale = (d["Scl "] as? Double ?: 100.0) / 100
        var any = false
        fun <T> sec(k: String, multi: String?, def: T, f: (Json, Boolean) -> T): T {
            val list = d[multi] as? List<*>
            val e = (list?.firstOrNull() ?: d[k]) as? Json ?: return def
            if (list != null && list.size > 1) warn("Only the first of several identical effects on a layer is kept")
            any = true
            return f(e, shown && e["enab"] as? Boolean ?: true)
        }
        fun rgb(e: Json, k: String = "Clr ", def: String = "#000000"): String {
            val c = e[k] as? Json ?: return def
            return RGB(u8(c["Rd  "] as? Double ?: return def), u8(c["Grn "] as? Double ?: return def), u8(c["Bl  "] as? Double ?: return def)).hex
        }
        fun pct(e: Json, k: String, def: Double) = (((e[k] as? Double ?: (def * 100)) * 10).rounded() / 1000).coerceIn(0.0, 1.0)
        fun px(e: Json, k: String, def: Double) = (e[k] as? Double)?.let { (it * scale).coerceIn(0.0, 1000.0) } ?: def
        fun angle(e: Json) = if (e["uglg"] as? Boolean == true) light else e["lagl"] as? Double ?: light
        fun shadow(e: Json, on: Boolean) = LayerStyles.Shadow(on, rgb(e), pct(e, "Opct", 0.75), angle(e), px(e, "Dstn", 5.0), px(e, "blur", 5.0))
        fun glow(e: Json, on: Boolean) = LayerStyles.Glow(on, rgb(e, "Clr ", "#ffffbe"), pct(e, "Opct", 0.75), px(e, "blur", 5.0))
        val o = LayerStyles()
        val s = LayerStyles(
            dropShadow = sec("DrSh", "dropShadowMulti", o.dropShadow, ::shadow), innerShadow = sec("IrSh", "innerShadowMulti", o.innerShadow, ::shadow),
            outerGlow = sec("OrGl", null, o.outerGlow, ::glow), innerGlow = sec("IrGl", null, o.innerGlow, ::glow),
            stroke = sec("FrFX", "frameFXMulti", o.stroke) { e, on ->
                val at = when (e["Styl"]) { "InsF" -> LayerStyles.Stroke.Position.INSIDE; "CtrF" -> LayerStyles.Stroke.Position.CENTER; else -> LayerStyles.Stroke.Position.OUTSIDE }
                LayerStyles.Stroke(on, rgb(e), pct(e, "Opct", 1.0), px(e, "Sz  ", 3.0), at)
            },
            colorOverlay = sec("SoFi", "solidFillMulti", o.colorOverlay) { e, on -> LayerStyles.ColorOverlay(on, rgb(e), pct(e, "Opct", 1.0)) },
            bevel = sec("ebbl", null, o.bevel) { e, on ->
                LayerStyles.Bevel(on, px(e, "blur", 5.0), (e["srgR"] as? Double ?: 100.0).coerceIn(0.0, 1000.0), angle(e), rgb(e, "hglC", "#ffffff"), rgb(e, "sdwC"), pct(e, "hglO", 0.75))
            },
            satin = sec("ChFX", null, o.satin) { e, on -> LayerStyles.Satin(on, rgb(e), pct(e, "Opct", 0.5), e["lagl"] as? Double ?: 19.0, px(e, "Dstn", 11.0), px(e, "blur", 14.0), e["Invr"] as? Boolean ?: false) },
            gradientOverlay = sec("GrFl", "gradientFillMulti", o.gradientOverlay) { e, on ->
                var size = e["Scl "] as? Double ?: 100.0
                if (size > 1000) size /= 100 // files from the web editor can say 10000% for 100%
                LayerStyles.GradientOverlay(
                    on, pct(e, "Opct", 1.0),
                    when (e["Type"]) { "Rdl " -> GradientStyle.RADIAL; "Angl" -> GradientStyle.ANGLE; "Rflc" -> GradientStyle.REFLECTED; "Dmnd" -> GradientStyle.DIAMOND; else -> GradientStyle.LINEAR },
                    e["Angl"] as? Double ?: 90.0, size.coerceIn(1.0, 1000.0), e["Rvrs"] as? Boolean ?: false, stops(e["Grad"] as? Json, ::rgb, ::pct) ?: o.gradientOverlay.stops,
                )
            },
        )
        if (d["patternFill"] != null) warn("Pattern overlays in PSD files aren’t kept yet")
        return if (any) s else null
    }

    private fun stops(g: Json?, rgb: (Json, String, String) -> String, pct: (Json, String, Double) -> Double): List<GradientStop>? {
        fun at(d: Json) = ((d["Lctn"] as? Double ?: 0.0) / 4096 * 1000).rounded().coerceIn(0.0, 1000.0) / 1000
        fun items(k: String) = (g?.get(k) as? List<*>).orEmpty().filterIsInstance<Json>()
        val colors = items("Clrs").map { at(it) to RGB.of(rgb(it, "Clr ", "#000000")) }.sortedBy { it.first }
        val opacities = items("Trns").map { at(it) to pct(it, "Opct", 1.0) }.sortedBy { it.first }
        if (colors.isEmpty()) { warn("Noise gradients are shown as black to white"); return null }
        // colours and opacities have separate stops; merge them into one list
        fun <T> mix(l: List<Pair<Double, T>>, t: Double, f: (T, T, Double) -> T): T {
            val i = l.indexOfFirst { it.first >= t }
            if (i < 0) return l.last().second
            if (i == 0) return l[0].second
            return f(l[i - 1].second, l[i].second, (t - l[i - 1].first) / max(1e-9, l[i].first - l[i - 1].first))
        }
        return (colors.map { it.first } + opacities.map { it.first }).distinct().sorted().map { t ->
            val c = mix(colors, t) { a, b, f -> RGB(u8(a.r + (b.r - a.r) * f), u8(a.g + (b.g - a.g) * f), u8(a.b + (b.b - a.b) * f)) }
            GradientStop(t, c.hex, if (opacities.isEmpty()) 1.0 else mix(opacities, t) { a, b, f -> a + (b - a) * f })
        }
    }

    // text

    /** Text settings of a type layer. Mixed styles use the first one. */
    private fun text(r: Source): TextData? {
        r.skip(2)
        val m = List(6) { r.f64() }
        r.skip(2)
        val d = versioned(r)
        val string = d["Txt "] as? String ?: return null
        val raw = d["EngineData"] as? ByteArray ?: return null
        if (d["Ornt"] == "Vrtc") return null
        // Rotated or skewed text can't be redrawn by Halftone, so it stays as pixels.
        if (abs(m[1]) > 1e-3 || abs(m[2]) > 1e-3) { warn("Rotated text was opened as pixels"); return null }
        val e = String(raw, Charsets.ISO_8859_1)
        val run = e.indexOf("/StyleRun").takeIf { it >= 0 }?.let { e.indexOf("/RunArray", it) }?.takeIf { it >= 0 }?.let(e::substring) ?: e
        fun find(k: String, s: String): String? { val i = s.indexOf("/$k "); return if (i < 0) null else s.substring(i + k.length + 2).takeWhile { it != '\n' && it != '\r' && it != '/' }.trim() }
        fun number(k: String) = find(k, run)?.toDoubleOrNull()?.takeIf { it.isFinite() }
        val fontSize = number("FontSize") ?: 12.0
        val size = max(1.0, (fontSize * abs(m[3]) * 1000).rounded() / 1000)
        val rgb = run.indexOf("/FillColor").takeIf { it >= 0 }?.let { find("Values", run.substring(it, min(run.length, it + 210))) }?.trim('[', ']', ' ')?.split(' ')?.mapNotNull { it.toDoubleOrNull() }
        val leading = number("Leading").takeIf { find("AutoLeading", run) == "false" && fontSize > 0 }
        val (font, bold, italic) = e.indexOf("/FontSet").takeIf { it >= 0 }?.let { fontNames(raw, it).getOrNull(find("Font", run)?.toIntOrNull() ?: 0) }?.let(::family) ?: Triple(TextData().font, false, false)
        val t = TextData(
            string.replace("\r\n", "\n").replace('\r', '\n'), font, size, if (rgb?.size == 4) RGB(u8(rgb[1] * 255), u8(rgb[2] * 255), u8(rgb[3] * 255)).hex else "#000000",
            bold || find("FauxBold", run) == "true", italic || find("FauxItalic", run) == "true",
            when (find("Justification", e)) { "1" -> TextData.Align.RIGHT; "2" -> TextData.Align.CENTER; else -> TextData.Align.LEFT },
            m[4], m[5], leading?.let { it / fontSize } ?: 1.2, (number("Tracking") ?: 0.0) / 1000 * size,
        )
        return t.copy(y = t.y - (Doc.vectors?.baseline(t) ?: (t.size * (t.lineHeight - 1) / 2 + t.size * 0.8)))
    }
    /** Every `/Name (…)` string; they are UTF-16 with a byte order mark, with ( ) \ escaped. */
    private fun fontNames(b: ByteArray, from: Int): List<String> {
        val key = "/Name (".toByteArray()
        val out = ArrayList<String>()
        var i = from
        while (i + key.size < b.size) {
            if (!key.indices.all { b[i + it] == key[it] }) { i++; continue }
            i += key.size
            val s = ArrayList<Byte>()
            while (i < b.size && b[i] != ')'.code.toByte()) { if (b[i] == '\\'.code.toByte() && ++i >= b.size) break; s += b[i++] }
            val bytes = s.toByteArray()
            out += String(bytes, if (bytes.size > 1 && bytes[0] == 0xFE.toByte() && bytes[1] == 0xFF.toByte()) Charsets.UTF_16 else Charsets.UTF_8)
        }
        return out
    }
    private companion object {
        val macRoman: Charset = listOf("x-MacRoman", "macintosh").firstNotNullOfOrNull { n -> try { Charset.forName(n) } catch (_: IllegalArgumentException) { null } } ?: Charsets.ISO_8859_1
    }
}

/** "OpenSans-BoldItalic" to ("Open Sans", true, true). */
internal fun family(postScript: String): Triple<String, Boolean, Boolean> {
    val style = postScript.substringAfter('-', "").lowercase()
    var f = postScript.substringBefore('-')
    listOf("PSMT", "MT", "PS").firstOrNull { f.endsWith(it) && f.length > it.length }?.let { f = f.removeSuffix(it) }
    return Triple(f.replace(Regex("([a-z])([A-Z])"), "$1 $2"), listOf("bold", "black", "heavy", "demi").any { it in style }, "italic" in style || "oblique" in style)
}

