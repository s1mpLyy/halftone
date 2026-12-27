package dev.hamzawi.halftone.core

import java.io.ByteArrayOutputStream
import java.io.OutputStream

/** Big-endian values. */
private class Sink {
    val d = ByteArrayOutputStream()
    fun u8(v: Int) = d.write(v)
    fun u16(v: Int) { d.write(v shr 8); d.write(v) }
    fun u32(v: Int) { u16(v shr 16); u16(v) }
    fun f64(v: Double) { val b = v.toBits(); u32((b shr 32).toInt()); u32(b.toInt()) }
    fun tag(s: String) = d.write(s.toByteArray(Charsets.UTF_8))
    fun unicode(s: String) { u32(s.length + 1); s.forEach { u16(it.code) }; u16(0) }
    /** A length, then the content padded to a multiple of [pad]. */
    inline fun sized(pad: Int = 1, f: Sink.() -> Unit) {
        val w = Sink().apply(f)
        while (w.d.size() % pad != 0) w.u8(0)
        u32(w.d.size())
        w.d.writeTo(d)
    }
    inline fun block(key: String, f: Sink.() -> Unit) { tag("8BIM"); tag(key); sized(4, f) }

    fun key(k: String) { u32(if (k.length == 4) 0 else k.length); tag(k) }
    fun obj(o: Obj) { unicode(""); key(o.cls); u32(o.items.size); for ((k, v) in o.items) { key(k); value(v) } }
    fun value(v: Any): Unit = when (v) {
        is Obj -> { tag("Objc"); obj(v) }
        is List<*> -> { tag("VlLs"); u32(v.size); v.forEach { value(it!!) } }
        is Double -> { tag("doub"); f64(v) }
        is Quantity -> { tag("UntF"); tag(v.unit); f64(v.n) }
        is String -> { tag("TEXT"); unicode(v) }
        is Choice -> { tag("enum"); key(v.type); key(v.value) }
        is Int -> { tag("long"); u32(v) }
        is Boolean -> { tag("bool"); u8(if (v) 1 else 0) }
        else -> throw IllegalArgumentException("Can’t write $v")
    }
}
private class Obj(val cls: String, val items: List<Pair<String, Any>>) { constructor(cls: String, vararg items: Pair<String, Any>) : this(cls, items.toList()) }
private class Quantity(val unit: String, val n: Double)
private class Choice(val type: String, val value: String)

/** One 8-bit channel of a layer or mask, read a row at a time and packed twice: once to learn the sizes and once to write. */
private class Channel(val id: Int, val w: Int, val h: Int, val row: (Int, IntArray, ByteArray) -> Unit) {
    /** Packed size of every row. */
    val counts = IntArray(h).also { c -> parallelRows(h) { from, to -> each(from, to) { y, _, n -> c[y] = n } } }
    val size get() = if (h == 0) 2 else 2 + h * 2 + counts.sum()

    private inline fun each(from: Int, to: Int, f: (Int, ByteArray, Int) -> Unit) {
        val px = IntArray(w)
        val plain = ByteArray(w)
        val packed = ByteArray(w * 2 + 2)
        for (y in from until to) { row(y, px, plain); f(y, packed, pack(plain, packed)) }
    }
    fun writeCounts(out: OutputStream) { val b = ByteArray(h * 2); for (y in 0 until h) { b[y * 2] = (counts[y] shr 8).toByte(); b[y * 2 + 1] = counts[y].toByte() }; out.write(b) }
    fun writeRows(out: OutputStream) = each(0, h) { _, b, n -> out.write(b, 0, n) }

    /** PackBits; returns the packed size. */
    private fun pack(p: ByteArray, out: ByteArray): Int {
        var o = 0
        var i = 0
        while (i < w) {
            var run = 1
            while (i + run < w && run < 128 && p[i + run] == p[i]) run++
            if (run > 2) { out[o++] = (257 - run).toByte(); out[o++] = p[i]; i += run; continue }
            var j = i
            // literal bytes up to the next run of three
            while (j < w && j - i < 128 && !(j + 2 < w && p[j] == p[j + 1] && p[j] == p[j + 2])) j++
            out[o++] = (j - i - 1).toByte()
            p.copyInto(out, o, i, j)
            o += j - i
            i = j
        }
        return o
    }
}
/** A channel of the part [r] of a bitmap, not premultiplied: 0..2 for colour, -1 for alpha. */
private fun channel(b: Bitmap?, r: IntRect, id: Int) = Channel(id, r.w, r.h) { y, px, out ->
    b!!.read(r.x, r.y + y, r.w, px)
    val shift = if (id < 0) 24 else id * 8
    for (x in out.indices) out[x] = (unpremultiply(px[x]) ushr shift).toByte()
}

internal class PsdWriter(private val doc: Doc) {
    private class Entry(val layer: Layer?, val name: String, val section: Int, val rect: IntRect, val channels: List<Channel>)
    private val warnings = LinkedHashSet<String>()
    private val none = IntRect(0, 0, 0, 0)

    private fun entries(list: List<Layer>): List<Entry> = list.flatMap { l ->
        if (l.adjust?.type == AdjustType.BLACK_WHITE) { warnings += "“${l.name}”: Black & White adjustment layers can’t be saved to PSD yet"; return@flatMap emptyList() }
        if (l.isVector) warnings += "Text and shapes are saved as pixels in PSD files"
        if (l.styles?.patternOverlay?.enabled == true) warnings += "Pattern overlays aren’t saved to PSD files yet"
        val b = l.bitmap.takeUnless { l.isGroup }
        val f = b?.alphaBounds()
        val channels = listOf(-1, 0, 1, 2).map { channel(b, f ?: none, it) } + listOfNotNull(l.mask?.let { m -> Channel(-2, m.w, m.h) { y, _, out -> m.read(0, y, m.w, out) } })
        val own = Entry(l, l.name, if (!l.isGroup) 0 else if (l.expanded) 1 else 2, f?.offset(l.x, l.y) ?: none, channels)
        if (l.isGroup) listOf(Entry(null, "</Layer group>", 3, none, listOf(-1, 0, 1, 2).map { channel(null, none, it) })) + entries(l.children) + own else listOf(own)
    }

    fun write(file: OutputStream): List<String> {
        val out = file.buffered(1 shl 16)
        val entries = entries(doc.layers)
        val head = Sink()
        with(head) {
            tag("8BPS"); u16(1); repeat(6) { u8(0) }; u16(4); u32(doc.h); u32(doc.w); u16(8); u16(3)
            u32(0)
            sized {
                fun resource(id: Int, f: Sink.() -> Unit) { tag("8BIM"); u16(id); u16(0); sized(2, f) }
                resource(1037) { u32(120) }
                if (doc.guidesH.isNotEmpty() || doc.guidesV.isNotEmpty()) resource(1032) {
                    u32(1); u32(576); u32(576); u32(doc.guidesH.size + doc.guidesV.size)
                    for (g in doc.guidesH) { u32((g * 32).roundInt()); u8(1) }
                    for (g in doc.guidesV) { u32((g * 32).roundInt()); u8(0) }
                }
            }
        }
        val records = Sink()
        records.u16(-entries.size) // negative: the merged image's fourth channel is transparency
        for (e in entries) record(records, e)
        val size = records.d.size() + entries.sumOf { e -> e.channels.sumOf { it.size.toLong() } }
        val pad = ((4 - size % 4) % 4).toInt()
        if (size > Int.MAX_VALUE - 1000) throw EditError("This image is too large for a PSD file")
        head.u32((size + pad).toInt() + 8)
        head.u32((size + pad).toInt())
        head.d.writeTo(out)
        records.d.writeTo(out)
        for (e in entries) for (c in e.channels) { out.write(0); out.write(if (c.h == 0) 0 else 1); c.writeCounts(out); c.writeRows(out) }
        repeat(pad + 4) { out.write(0) }
        // merged image
        val m = doc.composite()
        val merged = listOf(0, 1, 2, -1).map { channel(m, m.bounds, it) }
        out.write(0)
        out.write(1)
        merged.forEach { it.writeCounts(out) }
        merged.forEach { it.writeRows(out) }
        out.flush()
        return warnings.toList()
    }

    private fun record(w: Sink, e: Entry) = with(w) {
        val l = e.layer
        u32(e.rect.y); u32(e.rect.x); u32(e.rect.maxY); u32(e.rect.maxX)
        u16(e.channels.size)
        for (c in e.channels) { u16(c.id); u32(c.size) }
        val blend = PSD.blends.first { it.second == (l?.blend ?: BlendMode.NORMAL) }.first
        tag("8BIM"); tag(blend); u8(u8((l?.opacity ?: 1.0) * 255)); u8(if (l?.clip == true) 1 else 0)
        u8((if (l?.lockAlpha == true) 1 else 0) or (if (l?.visible == false) 2 else 0) or 8); u8(0)
        sized(2) {
            sized { val m = l?.mask; if (m != null) { u32(0); u32(0); u32(m.h); u32(m.w); u8(0); u8(if (l.maskEnabled) 0 else 2); u16(0) } }
            u32(0)
            val ascii = e.name.map { if (it.code < 128) it else '?' }.joinToString("").take(255)
            u8(ascii.length); tag(ascii)
            repeat((4 - (ascii.length + 1) % 4) % 4) { u8(0) }
            block("luni") { unicode(e.name) }
            if (e.section != 0) block("lsct") { u32(e.section); if (e.section != 3) { tag("8BIM"); tag(blend) } }
            l?.adjust?.let { adjustment(this, it) }
            l?.styles?.let { effects(this, it) }
        }
    }

    private fun adjustment(w: Sink, a: Adjustment) = with(w) {
        fun i(k: String) = a[k].roundInt()
        when (a.type) {
            AdjustType.BRIGHTNESS_CONTRAST -> block("brit") { u16(i("brightness")); u16(i("contrast")); u16(127); u16(0) }
            AdjustType.LEVELS -> block("levl") {
                fun plain() = listOf(0, 255, 0, 255, 100).forEach(::u16)
                u16(2)
                listOf(i("inBlack"), i("inWhite"), i("outBlack"), i("outWhite"), (a["gamma"] * 100).roundInt()).forEach(::u16)
                repeat(28) { plain() }
                tag("Lvls"); u16(3); u16(62)
                repeat(33) { plain() }
            }
            AdjustType.CURVES -> block("curv") {
                val c = Adjustment.CHANNELS.map { a.curves[it] ?: Adjustment.IDENTITY }
                fun points(p: List<CurvePoint>) { u16(p.size); for (q in p) { u16(q.y.roundInt()); u16(q.x.roundInt()) } }
                u8(0); u16(1); u32(15); c.forEach(::points)
                tag("Crv "); u16(4); u32(4)
                c.forEachIndexed { n, p -> u16(n); points(p) }
            }
            AdjustType.EXPOSURE -> block("expA") { u16(1); for (k in listOf("exposure", "offset", "gamma")) u32(a[k].toFloat().toBits()) }
            AdjustType.VIBRANCE -> block("vibA") { u32(16); obj(Obj("null", "vibrance" to i("vibrance"), "Strt" to i("saturation"))) }
            AdjustType.HUE_SATURATION -> block("hue2") {
                val on = a["colorize"] >= 0.5
                val hue = i("hue") + 180
                u16(2); u8(if (on) 1 else 0); u8(0)
                u16(if (!on) 0 else if (hue > 180) hue - 360 else hue); u16(if (on) (25 + a["saturation"] * 0.75).roundInt().coerceIn(0, 100) else 25); u16(if (on) i("lightness") else 0)
                u16(i("hue")); u16(i("saturation")); u16(i("lightness"))
                // the six colour ranges, unchanged
                for (k in 0 until 6) { listOf(315, 345, 15, 45).forEach { u16((it + k * 60) % 360) }; repeat(3) { u16(0) } }
            }
            AdjustType.COLOR_BALANCE -> block("blnc") { for (t in listOf("s", "m", "h")) for (c in listOf("CR", "MG", "YB")) u16(i(t + c)); u8(1); u8(0) }
            AdjustType.INVERT -> block("nvrt") {}
            AdjustType.POSTERIZE -> block("post") { u16(i("levels")); u16(0) }
            AdjustType.THRESHOLD -> block("thrs") { u16(i("level")); u16(0) }
            AdjustType.BLACK_WHITE -> {}
        }
    }

    private fun effects(w: Sink, s: LayerStyles) {
        fun rgb(hex: String): Obj { val c = RGB.of(hex); return Obj("RGBC", "Rd  " to c.r.toDouble(), "Grn " to c.g.toDouble(), "Bl  " to c.b.toDouble()) }
        fun px(v: Double) = Quantity("#Pxl", v)
        fun pc(v: Double) = Quantity("#Prc", v * 100)
        fun deg(v: Double) = Quantity("#Ang", v)
        fun corner(v: Double) = Obj("CrPt", "Hrzn" to v, "Vrtc" to v)
        val normal = Choice("BlnM", "Nrml")
        val contour = Obj("ShpC", "Nm  " to "Linear", "Crv " to listOf(corner(0.0), corner(255.0)))
        fun base(on: Boolean) = listOf<Pair<String, Any>>("enab" to on, "present" to true, "showInDialog" to true)
        fun shadow(v: LayerStyles.Shadow, c: String) = Obj(c, base(v.enabled) + listOf(
            "Md  " to normal, "Clr " to rgb(v.color), "Opct" to pc(v.opacity), "uglg" to false, "lagl" to deg(v.angle), "Dstn" to px(v.distance), "Ckmt" to px(0.0),
            "blur" to px(v.size), "Nose" to pc(0.0), "AntA" to false, "TrnS" to contour,
        ) + if (c == "DrSh") listOf("layerConceals" to true) else emptyList())
        fun glow(v: LayerStyles.Glow, c: String) = Obj(c, base(v.enabled) + listOf(
            "Md  " to normal, "Clr " to rgb(v.color), "Opct" to pc(v.opacity), "GlwT" to Choice("BETE", "SfBL"), "Ckmt" to px(0.0), "blur" to px(v.size), "Nose" to pc(0.0), "ShdN" to pc(0.0), "AntA" to false,
        ) + (if (c == "IrGl") listOf("glwS" to Choice("IGSr", "SrcE")) else emptyList()) + listOf("TrnS" to contour, "Inpr" to pc(0.5)))
        // only effects that differ from their switched-off defaults are worth writing
        val off = LayerStyles()
        val fx = ArrayList<Pair<String, Any>>()
        fun add(o: Obj) { fx += o.cls to o }
        if (s.dropShadow != off.dropShadow) add(shadow(s.dropShadow, "DrSh"))
        if (s.innerShadow != off.innerShadow) add(shadow(s.innerShadow, "IrSh"))
        if (s.outerGlow != off.outerGlow) add(glow(s.outerGlow, "OrGl"))
        if (s.innerGlow != off.innerGlow) add(glow(s.innerGlow, "IrGl"))
        if (s.bevel != off.bevel) {
            val b = s.bevel
            add(Obj("ebbl", base(b.enabled) + listOf(
                "hglM" to normal, "hglC" to rgb(b.highlight), "hglO" to pc(b.opacity), "sdwM" to normal, "sdwC" to rgb(b.shadow), "sdwO" to pc(b.opacity),
                "bvlT" to Choice("bvlT", "SfBL"), "bvlS" to Choice("BESl", "InrB"), "uglg" to false, "lagl" to deg(b.angle), "Lald" to deg(30.0), "srgR" to Quantity("#Prc", b.depth),
                "blur" to px(b.size), "bvlD" to Choice("BESs", "In  "), "TrnS" to contour, "antialiasGloss" to false, "Sftn" to px(0.0), "useShape" to false, "useTexture" to false,
            )))
        }
        if (s.colorOverlay != off.colorOverlay) add(Obj("SoFi", base(s.colorOverlay.enabled) + listOf("Md  " to normal, "Opct" to pc(s.colorOverlay.opacity), "Clr " to rgb(s.colorOverlay.color))))
        if (s.gradientOverlay != off.gradientOverlay) {
            val g = s.gradientOverlay
            val type = when (g.style) { GradientStyle.LINEAR -> "Lnr "; GradientStyle.RADIAL -> "Rdl "; GradientStyle.ANGLE -> "Angl"; GradientStyle.REFLECTED -> "Rflc"; GradientStyle.DIAMOND -> "Dmnd" }
            val stops = g.stops.sortedBy { it.pos }
            fun at(p: Double) = arrayOf<Pair<String, Any>>("Lctn" to (p * 4096).roundInt(), "Mdpn" to 50)
            val grad = Obj("Grdn", "Nm  " to "Custom", "GrdF" to Choice("GrdF", "CstS"), "Intr" to 4096.0,
                "Clrs" to stops.map { Obj("Clrt", "Clr " to rgb(it.color), "Type" to Choice("Clry", "UsrS"), *at(it.pos)) }, "Trns" to stops.map { Obj("TrnS", "Opct" to pc(it.opacity), *at(it.pos)) })
            add(Obj("GrFl", base(g.enabled) + listOf(
                "Md  " to normal, "Opct" to pc(g.opacity), "Grad" to grad, "Angl" to deg(g.angle), "Type" to Choice("GrdT", type), "Rvrs" to g.reverse, "Dthr" to false, "Algn" to true,
                "Scl " to Quantity("#Prc", g.scale), "Ofst" to Obj("Pnt ", "Hrzn" to pc(0.0), "Vrtc" to pc(0.0)),
            )))
        }
        if (s.satin != off.satin) {
            val t = s.satin
            add(Obj("ChFX", base(t.enabled) + listOf("Md  " to normal, "Clr " to rgb(t.color), "AntA" to false, "Invr" to t.invert, "Opct" to pc(t.opacity), "lagl" to deg(t.angle), "Dstn" to px(t.distance), "blur" to px(t.size), "MpgS" to contour)))
        }
        if (s.stroke != off.stroke) {
            val k = s.stroke
            val at = when (k.position) { LayerStyles.Stroke.Position.OUTSIDE -> "OutF"; LayerStyles.Stroke.Position.INSIDE -> "InsF"; LayerStyles.Stroke.Position.CENTER -> "CtrF" }
            add(Obj("FrFX", base(k.enabled) + listOf("Styl" to Choice("FStl", at), "PntT" to Choice("FrFl", "SClr"), "Md  " to normal, "Opct" to pc(k.opacity), "Sz  " to px(k.size), "Clr " to rgb(k.color), "overprint" to false)))
        }
        if (fx.isNotEmpty()) w.block("lfx2") { u32(0); u32(16); obj(Obj("null", listOf<Pair<String, Any>>("Scl " to pc(1.0), "masterFXSwitch" to true) + fx)) }
    }
}
