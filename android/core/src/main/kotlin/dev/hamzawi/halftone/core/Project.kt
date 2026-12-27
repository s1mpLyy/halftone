package dev.hamzawi.halftone.core

import java.io.File
import java.io.InputStream
import java.io.OutputStream
import java.util.Base64
import kotlin.math.abs
import kotlin.math.max

/** PNG reading and writing, supplied by the app or by tests. */
public interface ImageCodec {
    public fun encodePNG(b: Bitmap, out: OutputStream)
    public fun decode(input: InputStream): Bitmap
}


/** The `.halftone` project format, shared with the web editor and the iOS app: JSON with images as PNG data URLs. */
public object Project {
    /** Keeps encoded layers in [folder] between saves, so autosave only encodes what changed. Use one per open document. */
    public class Cache(private val folder: File) {
        internal class Item(val version: Int, val file: File)
        private val items = HashMap<String, Item>()
        @Synchronized internal fun find(key: String, version: Int): File? = items[key]?.takeIf { it.version == version }?.file
        @Synchronized internal fun store(key: String, version: Int, write: (OutputStream) -> Unit): File {
            folder.mkdirs()
            val f = File.createTempFile("layer", ".png", folder)
            f.outputStream().buffered().use(write)
            items.put(key, Item(version, f))?.file?.delete()
            return f
        }
        @Synchronized internal fun keepOnly(keys: Set<String>) { items.entries.removeAll { (k, v) -> (k !in keys).also { gone -> if (gone) v.file.delete() } } }
        public fun clear() { keepOnly(emptySet()) }
    }

    /** A document ready to be encoded away from the main thread. */
    public class Snapshot internal constructor(internal val json: Map<String, Any?>, internal val layers: List<Node>) {
        internal class Image(val key: String, val version: Int, val pixels: Bitmap?, val file: File?)
        internal class Node(val json: Map<String, Any?>, val image: Image?, val mask: Image?, val children: List<Node>)
    }

    /** Copies what is needed to save. Layers that [cache] already holds are not copied. */
    public fun snapshot(d: Doc, cache: Cache? = null): Snapshot {
        fun node(l: Layer): Snapshot.Node {
            val p = l.props
            fun image(key: String, pixels: () -> Bitmap?): Snapshot.Image? { val f = cache?.find(key, l.version); return Snapshot.Image(key, l.version, if (f == null) pixels() ?: return null else null, f) }
            val json = mapOf(
                "name" to p.name, "kind" to p.kind.id, "x" to p.x, "y" to p.y, "visible" to p.visible, "opacity" to p.opacity, "blend" to p.blend.id,
                "locked" to p.locked, "lockAlpha" to p.lockAlpha, "clip" to p.clip, "maskEnabled" to p.maskEnabled, "expanded" to p.expanded,
                "text" to p.text?.let(::json), "shape" to p.shape?.let(::json), "adjust" to p.adjust?.let(::json), "styles" to p.styles?.let(::json),
            ) + (p.preset?.let { mapOf("preset" to mapOf("id" to it.id, "amount" to it.amount)) } ?: emptyMap())
            return Snapshot.Node(json, if (p.kind == LayerKind.RASTER || p.kind == LayerKind.TEXT) image("${l.id}") { p.bitmap?.copy() } else null, p.mask?.let { m -> image("${l.id}m") { m.bitmap() } }, l.children.map(::node))
        }
        return Snapshot(
            mapOf("format" to "halftone", "version" to 1, "name" to d.name, "w" to d.w, "h" to d.h, "guidesH" to d.guidesH, "guidesV" to d.guidesV, "activeIndex" to max(0, d.all.indexOfFirst { it.id == d.activeId })),
            d.layers.map(::node),
        )
    }

    /** Writes a snapshot. Slow for large images; call it from a background thread (one at a time per cache). */
    public fun encode(s: Snapshot, out: OutputStream, codec: ImageCodec, cache: Cache? = null) {
        val used = HashSet<String>()
        fun picture(i: Snapshot.Image): Picture {
            used += i.key
            return Picture { o ->
                val b = i.pixels
                if (b != null && cache == null) codec.encodePNG(b, o)
                else (i.file ?: cache!!.store(i.key, i.version) { codec.encodePNG(b!!, it) }).inputStream().use { it.copyTo(o) }
            }
        }
        fun json(n: Snapshot.Node): Map<String, Any?> = buildMap {
            putAll(n.json)
            n.image?.let { put("canvas", picture(it)) }
            put("mask", n.mask?.let(::picture))
            put("children", n.children.map(::json))
        }
        val b = out.buffered()
        writeJson(b, s.json + ("layers" to s.layers.map(::json)))
        b.flush()
        cache?.keepOnly(used)
    }

    public fun decode(input: InputStream, codec: ImageCodec): Doc {
        val j = JsonReader(input, setOf("canvas", "mask"), codec::decode).read() as? Json
        val w = int(j?.get("w"))
        val h = int(j?.get("h"))
        if (j == null || j["format"] != "halftone" || w == null || h == null) throw EditError("This isn’t a Halftone project, or it is damaged")
        Doc.sizeProblem(w, h)?.let { throw EditError(it) }
        val d = Doc(w, h, j["name"] as? String ?: "Untitled")
        d.guidesH = list(j["guidesH"]).mapNotNull(::num)
        d.guidesV = list(j["guidesV"]).mapNotNull(::num)
        fun layer(j: Json): Layer {
            val kind = named<LayerKind>(j["kind"]) ?: throw EditError("This project was made with a newer version of Halftone")
            val l = Layer(kind, j["name"] as? String ?: "Layer")
            val bitmap = j["canvas"] as? Bitmap
            l.props = l.props.copy(
                bitmap = bitmap ?: if (kind == LayerKind.RASTER) Bitmap(1, 1) else null, x = int(j["x"]) ?: 0, y = int(j["y"]) ?: 0,
                visible = bool(j["visible"], true), opacity = (num(j["opacity"]) ?: 1.0).coerceIn(0.0, 1.0), blend = BlendMode.of(j["blend"] as? String) ?: BlendMode.NORMAL,
                locked = bool(j["locked"]), lockAlpha = bool(j["lockAlpha"]), clip = bool(j["clip"]), maskEnabled = bool(j["maskEnabled"], true), expanded = bool(j["expanded"], true),
                mask = (j["mask"] as? Bitmap)?.alphaMask()?.let { if (it.w == w && it.h == h) it else it.crop(d.bounds) },
                text = (j["text"] as? Json)?.let(::text), shape = (j["shape"] as? Json)?.let(::shape), adjust = (j["adjust"] as? Json)?.let(::adjust), styles = (j["styles"] as? Json)?.let(::styles),
                preset = (j["preset"] as? Json)?.let { m -> (m["id"] as? String)?.let { PresetMark(it, (num(m["amount"]) ?: 1.0).coerceIn(0.0, 2.0)) } },
            )
            l.children = list(j["children"]).filterIsInstance<Json>().map(::layer)
            if (kind == LayerKind.SHAPE || (kind == LayerKind.TEXT && bitmap == null)) d.renderVector(l)
            return l
        }
        d.layers = list(j["layers"]).filterIsInstance<Json>().map(::layer)
        val all = d.all
        d.activeId = (int(j["activeIndex"])?.let(all::getOrNull) ?: all.lastOrNull())?.id ?: 0
        return d
    }

    // values

    internal fun num(v: Any?): Double? = (v as? Double)?.takeIf { it.isFinite() }
    private fun int(v: Any?): Int? = num(v)?.takeIf { abs(it) < 1e9 }?.roundInt()
    private fun bool(v: Any?, def: Boolean = false) = v as? Boolean ?: def
    internal fun list(v: Any?) = v as? List<*> ?: emptyList<Any?>()

    private fun json(t: TextData) = mapOf(
        "text" to t.text, "font" to t.font, "size" to t.size, "color" to t.color, "bold" to t.bold, "italic" to t.italic, "align" to t.align.id,
        "x" to t.x, "y" to t.y, "lineHeight" to t.lineHeight, "letterSpacing" to t.letterSpacing,
    )
    private fun text(j: Json): TextData {
        val d = TextData()
        return TextData(
            j["text"] as? String ?: "", j["font"] as? String ?: d.font, max(1.0, num(j["size"]) ?: d.size), j["color"] as? String ?: d.color, bool(j["bold"]), bool(j["italic"]),
            named<TextData.Align>(j["align"]) ?: d.align, num(j["x"]) ?: 0.0, num(j["y"]) ?: 0.0, num(j["lineHeight"]) ?: d.lineHeight, num(j["letterSpacing"]) ?: 0.0,
        )
    }
    private fun json(s: ShapeData) = mapOf(
        "kind" to s.kind.id, "x" to s.x, "y" to s.y, "w" to s.w, "h" to s.h, "sides" to s.sides, "radius" to s.radius, "closed" to s.closed, "strokeWidth" to s.strokeWidth, "fill" to s.fill, "stroke" to s.stroke,
        "points" to s.points.map { mapOf("x" to it.x, "y" to it.y, "ix" to it.ix, "iy" to it.iy, "ox" to it.ox, "oy" to it.oy) },
    )
    private fun shape(j: Json) = ShapeData(
        named<ShapeData.Kind>(j["kind"]) ?: ShapeData.Kind.RECT, num(j["x"]) ?: 0.0, num(j["y"]) ?: 0.0, num(j["w"]) ?: 0.0, num(j["h"]) ?: 0.0, int(j["sides"]) ?: 6, num(j["radius"]) ?: 0.0,
        list(j["points"]).filterIsInstance<Json>().map { p ->
            val x = num(p["x"]) ?: 0.0
            val y = num(p["y"]) ?: 0.0
            PathPoint(x, y, num(p["ix"]) ?: x, num(p["iy"]) ?: y, num(p["ox"]) ?: x, num(p["oy"]) ?: y)
        },
        bool(j["closed"]), j["fill"] as? String, j["stroke"] as? String, num(j["strokeWidth"]) ?: 0.0,
    )
    internal fun json(a: Adjustment): Map<String, Any?> {
        val curves = if (a.type == AdjustType.CURVES) mapOf("channel" to "rgb") + a.curves.mapValues { (_, v) -> v.map { listOf(it.x, it.y) } } else emptyMap()
        return mapOf("type" to a.type.id, "params" to a.values + curves)
    }
    internal fun adjust(j: Json): Adjustment? {
        val t = AdjustType.of(j["type"] as? String) ?: return null
        val p = j["params"] as? Json ?: emptyMap<Any, Any>()
        var a = Adjustment(t)
        for (d in t.params) num(p[d.key])?.let { a = a.with(d.key, it) }
        if (t == AdjustType.CURVES) for (c in Adjustment.CHANNELS) {
            val points = list(p[c]).mapNotNull { q -> val l = list(q); val x = num(l.getOrNull(0)); val y = num(l.getOrNull(1)); if (x == null || y == null) null else CurvePoint(x, y) }
            if (points.size > 1) a = a.withCurve(c, points)
        }
        return a
    }

    private fun json(s: LayerStyles): Map<String, Any?> {
        fun shadow(v: LayerStyles.Shadow) = mapOf("enabled" to v.enabled, "color" to v.color, "opacity" to v.opacity, "angle" to v.angle, "distance" to v.distance, "size" to v.size)
        fun glow(v: LayerStyles.Glow) = mapOf("enabled" to v.enabled, "color" to v.color, "opacity" to v.opacity, "size" to v.size)
        val g = s.gradientOverlay
        val p = s.patternOverlay
        val b = s.bevel
        val t = s.satin
        return mapOf(
            "dropShadow" to shadow(s.dropShadow), "innerShadow" to shadow(s.innerShadow), "outerGlow" to glow(s.outerGlow), "innerGlow" to glow(s.innerGlow),
            "stroke" to mapOf("enabled" to s.stroke.enabled, "color" to s.stroke.color, "opacity" to s.stroke.opacity, "size" to s.stroke.size, "position" to s.stroke.position.id),
            "bevel" to mapOf("enabled" to b.enabled, "size" to b.size, "depth" to b.depth, "angle" to b.angle, "highlight" to b.highlight, "shadow" to b.shadow, "opacity" to b.opacity),
            "colorOverlay" to mapOf("enabled" to s.colorOverlay.enabled, "color" to s.colorOverlay.color, "opacity" to s.colorOverlay.opacity),
            "satin" to mapOf("enabled" to t.enabled, "color" to t.color, "opacity" to t.opacity, "angle" to t.angle, "distance" to t.distance, "size" to t.size, "invert" to t.invert),
            "gradientOverlay" to mapOf(
                "enabled" to g.enabled, "opacity" to g.opacity, "style" to g.style.id, "angle" to g.angle, "scale" to g.scale, "reverse" to g.reverse,
                "stops" to g.stops.map { mapOf("pos" to it.pos, "color" to it.color, "opacity" to it.opacity) },
            ),
            "patternOverlay" to mapOf(
                "enabled" to p.enabled, "opacity" to p.opacity, "scale" to p.scale,
                "pattern" to mapOf("id" to p.pattern.id, "name" to p.pattern.name, "w" to p.pattern.w, "h" to p.pattern.h, "data" to Base64.getEncoder().encodeToString(p.pattern.data)),
            ),
        )
    }

    /** One effect's settings, with the default for anything missing. */
    private class Section(val j: Json) {
        val on get() = bool(j["enabled"])
        fun n(k: String, def: Double) = num(j[k]) ?: def
        fun c(k: String, def: String) = j[k] as? String ?: def
    }
    private fun styles(j: Json): LayerStyles {
        val d = LayerStyles()
        fun <T> sec(k: String, def: T, f: Section.(T) -> T): T = (j[k] as? Json)?.let { Section(it).f(def) } ?: def
        fun shadow(k: String, def: LayerStyles.Shadow) = sec(k, def) { LayerStyles.Shadow(on, c("color", it.color), n("opacity", it.opacity), n("angle", it.angle), n("distance", it.distance), n("size", it.size)) }
        fun glow(k: String, def: LayerStyles.Glow) = sec(k, def) { LayerStyles.Glow(on, c("color", it.color), n("opacity", it.opacity), n("size", it.size)) }
        return LayerStyles(
            shadow("dropShadow", d.dropShadow), shadow("innerShadow", d.innerShadow),
            sec("stroke", d.stroke) { LayerStyles.Stroke(on, c("color", it.color), n("opacity", it.opacity), n("size", it.size), named<LayerStyles.Stroke.Position>(this.j["position"]) ?: it.position) },
            glow("outerGlow", d.outerGlow), glow("innerGlow", d.innerGlow),
            sec("bevel", d.bevel) { LayerStyles.Bevel(on, n("size", it.size), n("depth", it.depth), n("angle", it.angle), c("highlight", it.highlight), c("shadow", it.shadow), n("opacity", it.opacity)) },
            sec("colorOverlay", d.colorOverlay) { LayerStyles.ColorOverlay(on, c("color", it.color), n("opacity", it.opacity)) },
            sec("satin", d.satin) { LayerStyles.Satin(on, c("color", it.color), n("opacity", it.opacity), n("angle", it.angle), n("distance", it.distance), n("size", it.size), bool(this.j["invert"])) },
            sec("gradientOverlay", d.gradientOverlay) {
                val stops = list(this.j["stops"]).filterIsInstance<Json>().map { s -> GradientStop(num(s["pos"]) ?: 0.0, s["color"] as? String ?: "#000000", num(s["opacity"]) ?: 1.0) }
                LayerStyles.GradientOverlay(on, n("opacity", it.opacity), named<GradientStyle>(this.j["style"]) ?: it.style, n("angle", it.angle), n("scale", it.scale), bool(this.j["reverse"]), stops.ifEmpty { it.stops })
            },
            sec("patternOverlay", d.patternOverlay) { LayerStyles.PatternOverlay(on, n("opacity", it.opacity), n("scale", it.scale), (this.j["pattern"] as? Json)?.let(::pattern) ?: it.pattern) },
        )
    }
    private fun pattern(p: Json): PatternData? {
        val w = int(p["w"]) ?: return null
        val h = int(p["h"]) ?: return null
        val data = try { Base64.getDecoder().decode(p["data"] as? String ?: return null) } catch (_: IllegalArgumentException) { return null }
        if (w !in 1..4096 || h !in 1..4096 || data.size < w * h * 4) return null
        return PatternData(p["id"] as? String ?: "pattern", p["name"] as? String ?: "Pattern", w, h, data)
    }
}
