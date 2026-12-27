package dev.hamzawi.halftone.core

import java.util.concurrent.atomic.AtomicInteger

/** [id] is the Canvas operation name used in `.halftone` files. */
public enum class BlendMode(public val id: String, public val label: String) {
    NORMAL("source-over", "Normal"), DARKEN("darken", "Darken"), MULTIPLY("multiply", "Multiply"), COLOR_BURN("color-burn", "Color Burn"),
    LIGHTEN("lighten", "Lighten"), SCREEN("screen", "Screen"), COLOR_DODGE("color-dodge", "Color Dodge"), ADD("lighter", "Linear Dodge (Add)"),
    OVERLAY("overlay", "Overlay"), SOFT_LIGHT("soft-light", "Soft Light"), HARD_LIGHT("hard-light", "Hard Light"),
    DIFFERENCE("difference", "Difference"), EXCLUSION("exclusion", "Exclusion"),
    HUE("hue", "Hue"), SATURATION("saturation", "Saturation"), COLOR("color", "Color"), LUMINOSITY("luminosity", "Luminosity");

    public companion object { public fun of(id: String?): BlendMode? = entries.firstOrNull { it.id == id } }
}

/** Constants whose lower-case names are used in files. */
internal inline fun <reified T : Enum<T>> named(id: Any?): T? = enumValues<T>().firstOrNull { it.id == id }
internal val Enum<*>.id: String get() = name.lowercase()

public enum class LayerKind { RASTER, GROUP, TEXT, SHAPE, ADJUSTMENT }

public data class TextData(
    val text: String = "", val font: String = "Roboto", val size: Double = 48.0, val color: String = "#000000", val bold: Boolean = false, val italic: Boolean = false,
    val align: Align = Align.LEFT, val x: Double = 0.0, val y: Double = 0.0, val lineHeight: Double = 1.2, val letterSpacing: Double = 0.0,
) {
    public enum class Align { LEFT, CENTER, RIGHT }
}

/** A point, its incoming handle (i) and its outgoing handle (o), all in document space. */
public data class PathPoint(val x: Double, val y: Double, val ix: Double = x, val iy: Double = y, val ox: Double = x, val oy: Double = y)

public data class ShapeData(
    val kind: Kind = Kind.RECT, val x: Double = 0.0, val y: Double = 0.0, val w: Double = 0.0, val h: Double = 0.0, val sides: Int = 6, val radius: Double = 0.0,
    val points: List<PathPoint> = emptyList(), val closed: Boolean = false, val fill: String? = null, val stroke: String? = null, val strokeWidth: Double = 4.0,
) {
    public enum class Kind { RECT, ELLIPSE, POLYGON, LINE, PATH }

    internal fun transformed(m: Affine, strokeScale: Double): ShapeData {
        val p = m.apply(Pt(x, y))
        return copy(x = p.x, y = p.y, w = w * m.a, h = h * m.d, strokeWidth = strokeWidth * strokeScale, radius = radius * strokeScale, points = points.map { q ->
            val a = m.apply(Pt(q.x, q.y))
            val i = m.apply(Pt(q.ix, q.iy))
            val o = m.apply(Pt(q.ox, q.oy))
            PathPoint(a.x, a.y, i.x, i.y, o.x, o.y)
        })
    }
}

// layer styles

public data class GradientStop(val pos: Double, val color: String, val opacity: Double = 1.0)
public enum class GradientStyle { LINEAR, RADIAL, ANGLE, REFLECTED, DIAMOND }

/** A repeating tile; [data] is w*h*4 straight RGBA bytes. */
public class PatternData(public val id: String, public val name: String, public val w: Int, public val h: Int, public val data: ByteArray) {
    override fun equals(other: Any?): Boolean = other is PatternData && id == other.id && name == other.name && w == other.w && h == other.h && data.contentEquals(other.data)
    override fun hashCode(): Int = id.hashCode()
}

public data class LayerStyles(
    val dropShadow: Shadow = Shadow(), val innerShadow: Shadow = Shadow(distance = 5.0, size = 8.0), val stroke: Stroke = Stroke(),
    val outerGlow: Glow = Glow(), val innerGlow: Glow = Glow(color = "#ffffff", opacity = 0.6, size = 10.0), val bevel: Bevel = Bevel(),
    val colorOverlay: ColorOverlay = ColorOverlay(), val satin: Satin = Satin(), val gradientOverlay: GradientOverlay = GradientOverlay(), val patternOverlay: PatternOverlay = PatternOverlay(),
) {
    public data class Shadow(val enabled: Boolean = false, val color: String = "#000000", val opacity: Double = 0.6, val angle: Double = 120.0, val distance: Double = 8.0, val size: Double = 12.0)
    public data class Stroke(val enabled: Boolean = false, val color: String = "#000000", val opacity: Double = 1.0, val size: Double = 3.0, val position: Position = Position.OUTSIDE) {
        public enum class Position { OUTSIDE, INSIDE, CENTER }
    }
    public data class Glow(val enabled: Boolean = false, val color: String = "#ffe08a", val opacity: Double = 0.75, val size: Double = 16.0)
    public data class Bevel(
        val enabled: Boolean = false, val size: Double = 8.0, val depth: Double = 100.0, val angle: Double = 120.0,
        val highlight: String = "#ffffff", val shadow: String = "#000000", val opacity: Double = 0.6,
    )
    public data class ColorOverlay(val enabled: Boolean = false, val color: String = "#ff8a3d", val opacity: Double = 1.0)
    public data class Satin(
        val enabled: Boolean = false, val color: String = "#000000", val opacity: Double = 0.4, val angle: Double = 20.0,
        val distance: Double = 10.0, val size: Double = 14.0, val invert: Boolean = false,
    )
    public data class GradientOverlay(
        val enabled: Boolean = false, val opacity: Double = 1.0, val style: GradientStyle = GradientStyle.LINEAR, val angle: Double = 90.0, val scale: Double = 100.0,
        val reverse: Boolean = false, val stops: List<GradientStop> = listOf(GradientStop(0.0, "#000000"), GradientStop(1.0, "#ffffff")),
    )
    public data class PatternOverlay(val enabled: Boolean = false, val opacity: Double = 1.0, val scale: Double = 100.0, val pattern: PatternData = builtinPatterns[0])

    val anyEnabled: Boolean
        get() = dropShadow.enabled || innerShadow.enabled || stroke.enabled || outerGlow.enabled || innerGlow.enabled || bevel.enabled ||
            colorOverlay.enabled || satin.enabled || gradientOverlay.enabled || patternOverlay.enabled
}

// layers

/** Everything about a layer that undo restores, apart from its place in the tree. */
public data class LayerProps(
    val name: String,
    val kind: LayerKind,
    /** Pixels of a raster layer, or the rendered cache of a text or shape layer, placed at (x, y). */
    val bitmap: Bitmap? = null,
    val x: Int = 0, val y: Int = 0,
    val visible: Boolean = true, val opacity: Double = 1.0, val blend: BlendMode = BlendMode.NORMAL,
    val locked: Boolean = false, val lockAlpha: Boolean = false, val clip: Boolean = false,
    /** Document-sized; 255 reveals. */
    val mask: Mask? = null,
    val maskEnabled: Boolean = true, val expanded: Boolean = true,
    val text: TextData? = null, val shape: ShapeData? = null, val adjust: Adjustment? = null, val styles: LayerStyles? = null,
    val preset: PresetMark? = null,
) {
    val isVector: Boolean get() = kind == LayerKind.TEXT || kind == LayerKind.SHAPE

    /** Same look and settings. Bitmaps compare by identity; the drawn pixels of text and shapes are ignored. */
    internal fun same(o: LayerProps): Boolean = this === o || if (isVector) copy(bitmap = null, x = 0, y = 0) == o.copy(bitmap = null, x = 0, y = 0) else this == o
}

public class Layer(kind: LayerKind, name: String, bitmap: Bitmap? = null, x: Int = 0, y: Int = 0) {
    public val id: Int = counter.incrementAndGet()
    /** Changes whenever the layer's look does; caches key on it. */
    @Volatile public var version: Int = id
        private set
    public var props: LayerProps = LayerProps(name, kind, bitmap, x, y)
        set(v) { field = v; bump() }
    /** Groups only, bottom to top. */
    public var children: List<Layer> = emptyList()

    public fun bump() { version = counter.incrementAndGet() }

    public val kind: LayerKind get() = props.kind
    public val bitmap: Bitmap? get() = props.bitmap
    public val x: Int get() = props.x
    public val y: Int get() = props.y
    public var name: String get() = props.name; set(v) { props = props.copy(name = v) }
    public var visible: Boolean get() = props.visible; set(v) { props = props.copy(visible = v) }
    public var opacity: Double get() = props.opacity; set(v) { props = props.copy(opacity = v) }
    public var blend: BlendMode get() = props.blend; set(v) { props = props.copy(blend = v) }
    public var locked: Boolean get() = props.locked; set(v) { props = props.copy(locked = v) }
    public var lockAlpha: Boolean get() = props.lockAlpha; set(v) { props = props.copy(lockAlpha = v) }
    public var clip: Boolean get() = props.clip; set(v) { props = props.copy(clip = v) }
    public var mask: Mask? get() = props.mask; set(v) { props = props.copy(mask = v) }
    public var maskEnabled: Boolean get() = props.maskEnabled; set(v) { props = props.copy(maskEnabled = v) }
    public var expanded: Boolean get() = props.expanded; set(v) { props = props.copy(expanded = v) }
    public var text: TextData? get() = props.text; set(v) { props = props.copy(text = v) }
    public var shape: ShapeData? get() = props.shape; set(v) { props = props.copy(shape = v) }
    public var adjust: Adjustment? get() = props.adjust; set(v) { props = props.copy(adjust = v) }
    public var styles: LayerStyles? get() = props.styles; set(v) { props = props.copy(styles = v) }

    /** Replaces the pixels and where they sit in the document. */
    public fun setPixels(b: Bitmap, x: Int = this.x, y: Int = this.y) { props = props.copy(bitmap = b, x = x, y = y) }

    public val isGroup: Boolean get() = kind == LayerKind.GROUP
    public val isVector: Boolean get() = props.isVector
    public val hasStyles: Boolean get() = props.styles?.anyEnabled ?: false
    /** Where the bitmap sits in the document. */
    public val frame: IntRect? get() = props.bitmap?.let { IntRect(props.x, props.y, it.w, it.h) }

    public fun duplicate(renamed: Boolean = true): Layer {
        val l = Layer(kind, name)
        l.props = props.copy(name = if (renamed) "$name copy" else name, bitmap = bitmap?.copy(), mask = mask?.copy())
        l.children = children.map { it.duplicate(false) }
        return l
    }
    /** Turns text or a shape into plain pixels. */
    internal fun rasterize() { if (isVector) props = props.copy(kind = LayerKind.RASTER, text = null, shape = null) }

    private companion object { val counter = AtomicInteger() }
}
