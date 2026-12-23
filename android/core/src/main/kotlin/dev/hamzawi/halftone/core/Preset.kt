package dev.hamzawi.halftone.core

import java.io.InputStream
import java.io.OutputStream
import java.util.UUID
import kotlin.math.min

/** A named look: adjustments that are added together as layers, so everything about them stays editable. */
public data class Preset(val name: String, val steps: List<Step>, val id: String = UUID.randomUUID().toString()) {
    public data class Step(val adjust: Adjustment, val opacity: Double = 1.0) {
        /** This step at another strength: 0 changes nothing, 1 is as designed and 2 goes twice as far. */
        internal fun scaled(amount: Double): Step {
            var a = adjust
            when (a.type) {
                // on or off, so these fade
                AdjustType.BLACK_WHITE, AdjustType.INVERT, AdjustType.THRESHOLD, AdjustType.POSTERIZE -> return Step(a, opacity * min(1.0, amount))
                AdjustType.CURVES -> for ((c, points) in adjust.curves) a = a.withCurve(c, points.map { CurvePoint(it.x, (it.x + (it.y - it.x) * amount).coerceIn(0.0, 255.0)) })
                else -> {
                    if (a["colorize"] >= 0.5) return Step(a, opacity * min(1.0, amount))
                    for (p in a.type.params) a = a.with(p.key, (p.def + (a[p.key] - p.def) * amount).coerceIn(p.min, p.max))
                }
            }
            return Step(a, opacity)
        }
    }

    /** A copy of a small picture with this look, for a thumbnail. */
    public fun applied(b: Bitmap, amount: Double = 1.0): Bitmap {
        val d = Doc(b.w, b.h)
        d.layers = listOf(Layer(LayerKind.RASTER, "", b)) + steps.map { it.scaled(amount) }.map { s -> Layer(LayerKind.ADJUSTMENT, "").also { it.props = it.props.copy(adjust = s.adjust, opacity = s.opacity) } }
        return d.composite()
    }

    public companion object { public val STRENGTH: ClosedFloatingPointRange<Double> = 0.0..2.0 }
}

public data class PresetGroup(val name: String, val presets: List<Preset>) {
    public companion object {
        /** The looks that come with Halftone. The iOS app reads the same file. */
        public val builtIn: List<PresetGroup> by lazy { PresetGroup::class.java.getResourceAsStream("/presets.json")!!.use(::decode) }

        /** Presets made with a newer version, with adjustments that don't exist here, are left out. */
        public fun decode(input: InputStream): List<PresetGroup> {
            val j = JsonReader(input, emptySet()) { null }.read() as? Json
            if (j?.get("format") != "halftone-presets") throw EditError("This isn’t a file with Halftone presets, or it is damaged")
            return Project.list(j["groups"]).filterIsInstance<Json>().map { g ->
                PresetGroup(g["name"] as? String ?: "", Project.list(g["presets"]).filterIsInstance<Json>().mapNotNull { p ->
                    val id = p["id"] as? String
                    val name = p["name"] as? String
                    val list = Project.list(p["steps"]).filterIsInstance<Json>()
                    val steps = list.mapNotNull { s -> Project.adjust(s)?.let { Preset.Step(it, (Project.num(s["opacity"]) ?: 1.0).coerceIn(0.0, 1.0)) } }
                    if (id == null || name == null || steps.isEmpty() || steps.size < list.size) null else Preset(name, steps, id)
                })
            }
        }
        public fun encode(groups: List<PresetGroup>, out: OutputStream): Unit = writeJson(out, mapOf("format" to "halftone-presets", "version" to 1, "groups" to groups.map { g ->
            mapOf("name" to g.name, "presets" to g.presets.map { p -> mapOf("id" to p.id, "name" to p.name, "steps" to p.steps.map { Project.json(it.adjust) + ("opacity" to it.opacity) }) })
        }))
    }
}

/** Which preset a layer belongs to and how strong it is, so the preset can be changed or replaced later. */
public data class PresetMark(val id: String, val amount: Double)

/** Layers added by the current preset, bottom to top. */
public val Doc.presetLayers: List<Layer> get() = layers.filter { it.props.preset != null }
/** The preset in use. */
public val Doc.presetMark: PresetMark? get() = presetLayers.lastOrNull()?.props?.preset

/**
 * Shows a preset instead of the one in use, or none. It goes on top of the picture, limited to the selection if there is one.
 * Not an undo step by itself, because it runs for every move of the strength slider.
 */
public fun Doc.use(p: Preset?, amount: Double = 1.0) {
    val old = presetLayers
    val steps = p?.steps.orEmpty().map { it.scaled(amount) }
    val mark = p?.let { PresetMark(it.id, amount) }
    // the same preset at another strength keeps its layers
    if (p != null && old.all { it.props.preset?.id == p.id } && old.map { it.adjust?.type } == steps.map { it.adjust.type }) {
        for ((l, s) in old zip steps) l.props = l.props.copy(adjust = s.adjust, opacity = s.opacity, preset = mark)
    } else {
        val mask = selection ?: old.firstOrNull()?.mask
        val at = old.firstOrNull()?.let(layers::indexOf) ?: layers.size
        val new = steps.map { s -> Layer(LayerKind.ADJUSTMENT, "${p?.name}: ${s.adjust.type.label}").also { it.props = it.props.copy(adjust = s.adjust, opacity = s.opacity, preset = mark, mask = mask?.copy()) } }
        layers = layers.take(at) + new + layers.drop(at).filter { it.props.preset == null }
        // the layer being worked on stays active, so painting and filters keep working on the photo
        if (active == null) activeId = (layers.getOrNull(at - 1) ?: layers.lastOrNull())?.id ?: 0
    }
    onLayers?.invoke()
    onChange?.invoke(null)
}

/** Adjustments a new preset can be made from. Those inside groups or clipped to a layer change only that part of the picture. */
public val Doc.presetSources: List<Layer> get() = layers.filter { it.kind == LayerKind.ADJUSTMENT && it.adjust != null && it.visible && !it.clip && it.opacity > 0 }

/** Makes a preset from adjustment layers, which then count as this preset. */
public fun Doc.makePreset(name: String, sources: List<Layer>): Preset {
    val p = Preset(name, sources.map { Preset.Step(it.adjust!!, it.opacity) })
    for (l in layers) { val mark = if (l in sources) PresetMark(p.id, 1.0) else null; if (mark != l.props.preset) l.props = l.props.copy(preset = mark) }
    onLayers?.invoke()
    return p
}
