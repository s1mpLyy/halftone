package dev.hamzawi.halftone.core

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

// whole document

/** Applies a transform to every layer, mask, the selection and the guides. */
private fun Doc.transformAll(label: String, nw: Int, nh: Int, m: Affine, rasterize: Boolean = false, smooth: Boolean = true) {
    Doc.sizeProblem(nw, nh)?.let { throw EditError(it) }
    val clip = IntRect(0, 0, nw, nh)
    fun moved(k: Mask): Mask {
        if (m.isWholeMove) return k.crop(clip.offset(-m.tx.toInt(), -m.ty.toInt()))
        val out = Mask(nw, nh)
        transformed(k.bitmap(), 0, 0, m, clip, smooth)?.let { out.paste(it.bitmap.alphaMask(), it.x, it.y) }
        return out
    }
    transact(label) {
        setSize(nw, nh)
        for (l in all) {
            if (rasterize) l.rasterize()
            val b = l.bitmap
            if (l.isVector) {
                val k = sqrt(abs(m.a * m.d))
                l.text?.let { t -> val p = m.apply(Pt(t.x, t.y)); l.text = t.copy(x = p.x, y = p.y, size = t.size * k, letterSpacing = t.letterSpacing * k) }
                l.shape?.let { l.shape = it.transformed(m, k) }
                renderVector(l)
            } else if (l.kind == LayerKind.RASTER && b != null) {
                val r = transformed(b, l.x, l.y, m, clip, smooth) ?: PlacedImage(Bitmap(1, 1), 0, 0)
                l.setPixels(r.bitmap, r.x, r.y)
            }
            l.mask?.let { l.mask = moved(it) }
        }
        selection = selection?.let(::moved)
        val upright = m.b == 0.0 && m.c == 0.0
        guidesH = if (upright) guidesH.map { it * m.d + m.ty }.filter { it >= 0 && it <= nh } else emptyList()
        guidesV = if (upright) guidesV.map { it * m.a + m.tx }.filter { it >= 0 && it <= nw } else emptyList()
    }
}

public fun Doc.resizeImage(nw: Int, nh: Int, smooth: Boolean = true) { transformAll("Image Size", nw, nh, Affine.scale(nw.toDouble() / w, nh.toDouble() / h), smooth = smooth) }
/** [ax], [ay] are 0, 0.5 or 1: which edge stays in place. */
public fun Doc.resizeCanvas(nw: Int, nh: Int, ax: Double = 0.5, ay: Double = 0.5) { transformAll("Canvas Size", nw, nh, Affine.translate(((nw - w) * ax).rounded(), ((nh - h) * ay).rounded())) }
public fun Doc.crop(r: IntRect, label: String = "Crop") { transformAll(label, max(1, r.w), max(1, r.h), Affine.translate(-r.x.toDouble(), -r.y.toDouble())) }

/** Turns by [deg] around the centre of the document, which lands in the centre of the new size. */
private fun Doc.turn(label: String, deg: Double, nw: Int, nh: Int) {
    transformAll(label, nw, nh, Affine.translate(nw / 2.0, nh / 2.0).after(Affine.rotate(deg)).after(Affine.translate(-w / 2.0, -h / 2.0)), rasterize = true)
}
public fun Doc.rotate(deg: Double, expand: Boolean = true) {
    val m = Affine.rotate(deg)
    val label = "Rotate ${if (deg == deg.rounded()) deg.toInt().toString() else deg.toString()}°"
    if (expand) turn(label, deg, (abs(m.a) * w + abs(m.b) * h).roundInt(), (abs(m.b) * w + abs(m.a) * h).roundInt()) else turn(label, deg, w, h)
}
public fun Doc.flip(horizontal: Boolean) {
    transformAll(if (horizontal) "Flip Horizontal" else "Flip Vertical", w, h, if (horizontal) Affine(a = -1.0, tx = w.toDouble()) else Affine(d = -1.0, ty = h.toDouble()), rasterize = true)
}
/** Rotates and crops to the largest upright area with the same proportions. */
public fun Doc.straighten(deg: Double) {
    val a = abs(deg) * PI / 180
    val k = min(w / (w * cos(a) + h * sin(a)), h / (w * sin(a) + h * cos(a)))
    turn("Straighten", deg, max(1, floor(w * k).toInt()), max(1, floor(h * k).toInt()))
}
/** Turns the image around its centre by a small angle, then crops. [r] is the area to keep, in the coordinates of the unturned image. */
public fun Doc.crop(r: IntRect, rotatedBy: Double) {
    if (rotatedBy == 0.0) return crop(r)
    transformAll("Crop", max(1, r.w), max(1, r.h), Affine.translate(w / 2.0 - r.x, h / 2.0 - r.y).after(Affine.rotate(rotatedBy)).after(Affine.translate(-w / 2.0, -h / 2.0)), rasterize = true)
}
public fun Doc.cropToSelection() { crop(selection?.alphaBounds() ?: throw EditError("Make a selection first"), "Crop to Selection") }
public fun Doc.trim() { crop(composite().alphaBounds() ?: throw EditError("The image is empty"), "Trim") }

// layers

public fun Doc.newLayer(): Layer {
    val l = Layer(LayerKind.RASTER, nextName("Layer", LayerKind.RASTER), Bitmap(1, 1))
    transact("New Layer") { add(l) }
    return l
}
/** Adds an image as a layer, shrunk to fit and centred. */
public fun Doc.place(b: Bitmap, name: String, label: String = "Place Image") {
    val k = min(1.0, min(w.toDouble() / b.w, h.toDouble() / b.h))
    val s = if (k < 1) resized(b, (b.w * k).roundInt(), (b.h * k).roundInt()) else b
    transact(label) { add(Layer(LayerKind.RASTER, name, s, (w - s.w) / 2, (h - s.h) / 2)) }
}
public fun Doc.newGroup() { transact("New Group") { add(Layer(LayerKind.GROUP, nextName("Group", LayerKind.GROUP))) } }
public fun Doc.groupActive() {
    val l = active ?: return
    transact("Group Layer") {
        val g = Layer(LayerKind.GROUP, nextName("Group", LayerKind.GROUP))
        setSiblings(siblings(l).map { if (it === l) g else it }, parent(l))
        g.children = listOf(l)
        activeId = g.id
    }
}
public fun Doc.ungroup() {
    val g = active ?: return
    if (!g.isGroup) return
    transact("Ungroup") {
        val kids = g.children
        setSiblings(siblings(g).flatMap { if (it === g) kids else listOf(it) }, parent(g))
        activeId = (kids.lastOrNull() ?: layers.lastOrNull())?.id ?: 0
    }
}
/** Adds an adjustment above the active layer. It applies inside the selection, if there is one. */
public fun Doc.newAdjustmentLayer(type: AdjustType) {
    val l = Layer(LayerKind.ADJUSTMENT, type.label)
    l.props = l.props.copy(adjust = Adjustment(type), mask = selection?.copy() ?: Mask(w, h, 255))
    transact("New ${type.label} Layer") { add(l); selection = null }
}
public fun Doc.duplicateActive() {
    val l = active ?: return
    val d = l.duplicate()
    transact("Duplicate Layer") { setSiblings(siblings(l).flatMap { if (it === l) listOf(l, d) else listOf(it) }, parent(l)); activeId = d.id }
}
public fun Doc.deleteActive() { active?.let { transact("Delete Layer") { remove(it) } } }

/** Copies (or cuts) the selected pixels to a new layer. */
public fun Doc.layerViaCopy(cut: Boolean) {
    val l = active
    val b = l?.bitmap
    if (l == null || b == null || l.kind != LayerKind.RASTER) throw EditError("Select a pixel layer first")
    if (cut && l.locked) throw EditError("This layer is locked")
    val piece = renderAlone(l)
    val s = selection
    s?.let { piece.multiply(it) }
    val box = piece.alphaBounds() ?: throw EditError("There are no pixels here to copy")
    transact(if (cut) "Layer via Cut" else "Layer via Copy") {
        if (cut && s != null) l.setPixels(b.copy().also { it.multiply(s, l.x, l.y, inverted = true) })
        add(Layer(LayerKind.RASTER, l.name + if (cut) " cut" else " copy", piece.crop(box), box.x, box.y))
    }
}

public enum class Arrange { FRONT, FORWARD, BACKWARD, BACK }
public fun Doc.arrange(a: Arrange) {
    val l = active ?: return
    val s = siblings(l)
    val i = s.indexOf(l)
    val j = when (a) { Arrange.FRONT -> s.size - 1; Arrange.BACK -> 0; Arrange.FORWARD -> min(s.size - 1, i + 1); Arrange.BACKWARD -> max(0, i - 1) }
    if (i != j) transact("Arrange Layer") { setSiblings((s - l).toMutableList().apply { add(j, l) }, parent(l)) }
}
/** Moves a layer to a position (bottom to top) in a group, or at the top level. Ignored if it would put a group inside itself. */
public fun Doc.move(l: Layer, group: Layer?, index: Int) {
    if (generateSequence(group, ::parent).any { it === l }) return
    transact("Move Layer") {
        val from = parent(l)
        val i = siblings(l).indexOf(l)
        setSiblings(siblings(l) - l, from)
        val t = (group?.children ?: layers).toMutableList()
        t.add((if (from === group && i < index) index - 1 else index).coerceIn(0, t.size), l)
        setSiblings(t, group)
    }
}
/** Changes a layer's settings as one undo step. */
public fun Doc.set(label: String, l: Layer, change: (LayerProps) -> LayerProps) { transact(label) { l.props = change(l.props) } }

/** Shifts a layer (and everything in it) without recording undo; used while dragging. */
public fun Doc.shift(l: Layer, dx: Int, dy: Int) {
    if ((dx == 0 && dy == 0) || l.kind == LayerKind.ADJUSTMENT) return
    if (l.isGroup) { l.children.forEach { shift(it, dx, dy) }; l.bump(); return }
    val p = l.props
    l.props = p.copy(x = p.x + dx, y = p.y + dy, text = p.text?.let { it.copy(x = it.x + dx, y = it.y + dy) }, shape = p.shape?.transformed(Affine.translate(dx.toDouble(), dy.toDouble()), 1.0))
}

// masks

public fun Doc.addMask(hideAll: Boolean = false) {
    val l = active ?: return
    if (l.mask == null) transact("Add Layer Mask") {
        l.props = l.props.copy(mask = if (hideAll) Mask(w, h) else selection?.copy() ?: Mask(w, h, 255), maskEnabled = true)
        if (!hideAll) selection = null
    }
    editMask = true
    onLayers?.invoke()
}
public fun Doc.deleteMask() { val l = active ?: return; if (l.mask != null) { editMask = false; transact("Delete Layer Mask") { l.mask = null } } }
public fun Doc.applyMask() {
    val l = active ?: return
    val m = l.mask ?: return
    val b = l.bitmap?.takeIf { l.kind == LayerKind.RASTER } ?: throw EditError("Only pixel layers can have their mask applied")
    editMask = false
    transact("Apply Layer Mask") { l.setPixels(b.copy().also { it.multiply(m, l.x, l.y) }); l.mask = null }
}
/** Hides everything outside [m] with the layer's mask, keeping any mask it already has. */
public fun Doc.maskActive(m: Mask, label: String) {
    val l = active ?: return
    val n = l.mask?.with(m, ::mul255) ?: m.copy()
    editMask = false
    transact(label) { l.props = l.props.copy(mask = n, maskEnabled = true) }
}

// merging

public fun Doc.rasterizeActive() { val l = active ?: return; if (l.isVector) transact("Rasterize Layer") { l.rasterize() } }

public fun Doc.mergeDown() {
    val l = active ?: return
    val s = siblings(l)
    val i = s.indexOf(l)
    if (i <= 0) throw EditError("There is no layer below to merge into")
    val below = s[i - 1]
    if (below.isGroup || below.kind == LayerKind.ADJUSTMENT) throw EditError("Can’t merge into a group or adjustment layer")
    if (!below.visible) throw EditError("The layer below is hidden. Show it before merging.")
    // layers clipped to the merged one go with it, so they keep clipping to the same pixels
    val clipped = if (l.clip) emptyList() else s.drop(i + 1).takeWhile { it.clip }
    val was = below.props
    transact("Merge Down") {
        // the blend mode stays on the merged layer, so the lower one is drawn plainly
        below.props = was.copy(blend = BlendMode.NORMAL, clip = false)
        val out = Bitmap(w, h)
        Renderer(this, RenderOptions()).render(listOf(below, l) + clipped, out, bounds)
        val box = out.alphaBounds() ?: IntRect(0, 0, 1, 1)
        below.rasterize()
        below.props = below.props.copy(bitmap = out.crop(box), x = box.x, y = box.y, mask = null, styles = null, opacity = 1.0, blend = was.blend, clip = was.clip)
        setSiblings(s.filter { it !== l && it !in clipped }, parent(l))
        activeId = below.id
    }
}
public fun Doc.mergeVisible() {
    val l = Layer(LayerKind.RASTER, "Merged", composite())
    transact("Merge Visible") { layers = layers.filter { !it.visible } + l; activeId = l.id }
}
public fun Doc.flatten() {
    val b = composite()
    b.mapRows { _, row -> for (x in row.indices) row[x] = over(row[x], -1) }
    val l = Layer(LayerKind.RASTER, "Background", b)
    transact("Flatten Image") { layers = listOf(l); activeId = l.id }
}

// pixels

/** Replaces the active layer's pixels with [result], limited to the selection. */
public fun Doc.applyToPixels(label: String, result: Bitmap) {
    val l = active ?: return
    val b = l.bitmap ?: return
    if (result.w != b.w || result.h != b.h) return
    transact(label) { l.setPixels(selection?.let { mixed(b, result, it, l.x, l.y) } ?: result) }
}
/** [result] where selected, [b] elsewhere. Both sit at (x, y) in the document. */
public fun mixed(b: Bitmap, result: Bitmap, selection: Mask, x: Int, y: Int): Bitmap {
    val out = b.copy()
    val r = IntRect(x, y, b.w, b.h).intersection(selection.bounds) ?: return out
    parallelRows(r.h) { from, to ->
        val s = ByteArray(r.w)
        val d = IntArray(r.w)
        val n = IntArray(r.w)
        for (yy in r.y + from until r.y + to) {
            selection.read(r.x, yy, r.w, s)
            out.read(r.x - x, yy - y, r.w, d)
            result.read(r.x - x, yy - y, r.w, n)
            for (i in 0 until r.w) {
                val k = s[i].toInt() and 255
                var o = 0
                for (c in 0 until 32 step 8) o = o or (((d[i] ushr c and 255) * (255 - k) + (n[i] ushr c and 255) * k + 127) / 255 shl c)
                d[i] = o
            }
            out.write(r.x - x, yy - y, r.w, d)
        }
    }
    return out
}
/** Same, for the active layer's mask. [f] gets it as a gray image, so adjustments see the mask's values as tones. */
public fun Doc.applyToMask(label: String, f: (Bitmap) -> Bitmap) {
    val l = active ?: return
    val m = l.mask ?: return
    val g = Bitmap(m.w, m.h)
    g.mapRows { y, row -> val a = ByteArray(m.w); m.read(0, y, m.w, a); for (x in row.indices) row[x] = (a[x].toInt() and 255) * 0x10101 or (255 shl 24) }
    val r = f(g)
    val sel = selection
    val n = m.copy()
    n.mapRows { y, row ->
        val p = IntArray(m.w)
        r.read(0, y, m.w, p)
        val s = sel?.let { ByteArray(m.w).also { a -> it.read(0, y, m.w, a) } }
        for (x in row.indices) { val k = if (s == null) 255 else s[x].toInt() and 255; row[x] = (((row[x].toInt() and 255) * (255 - k) + (p[x] and 255) * k + 127) / 255).toByte() }
    }
    transact(label) { l.mask = n }
}

/** Draws rows [r] of a document-sized bitmap onto [d], which sits at (ox, oy). */
internal fun strokeOnto(b: Bitmap, d: Bitmap, ox: Int, oy: Int, r: IntRect, op: LiveEdit.Op, alpha: Double, clip: Mask?) {
    parallelRows(r.h) { from, to ->
        val s = IntArray(r.w)
        val row = IntArray(r.w)
        val c = clip?.let { ByteArray(r.w) }
        for (y in r.y + from until r.y + to) {
            b.read(r.x, y, r.w, s)
            d.read(r.x - ox, y - oy, r.w, row)
            if (c != null) clip.read(r.x, y, r.w, c)
            strokeRow(s, row, 0, r.w, op, alpha, c)
            d.write(r.x - ox, y - oy, r.w, row)
        }
    }
}
internal fun strokeOnto(b: Bitmap, m: Mask, r: IntRect, op: LiveEdit.Op, alpha: Double, clip: Mask?) {
    parallelRows(r.h) { from, to ->
        val s = IntArray(r.w)
        val row = ByteArray(r.w)
        val c = clip?.let { ByteArray(r.w) }
        for (y in r.y + from until r.y + to) {
            b.read(r.x, y, r.w, s)
            m.read(r.x, y, r.w, row)
            if (c != null) clip.read(r.x, y, r.w, c)
            maskStrokeRow(s, row, r.w, op, alpha, c)
            m.write(r.x, y, r.w, row)
        }
    }
}

/**
 * Paints a document-sized bitmap onto the active layer or mask, inside the selection.
 * On masks it reveals, or hides with [hideOnMask].
 */
public fun Doc.paint(b: Bitmap, label: String, opacity: Double = 1.0, preserveAlpha: Boolean = false, hideOnMask: Boolean = false) {
    val l = active ?: return
    val sel = selection
    if (target == Doc.Target.MASK) { maskEdit(l, bounds, label) { strokeOnto(b, it, bounds, if (hideOnMask) LiveEdit.Op.ERASE else LiveEdit.Op.PAINT, opacity, sel) }; return }
    val keep = preserveAlpha || l.lockAlpha
    val r = (if (keep) l.frame else if (sel != null) sel.alphaBounds() else b.alphaBounds())?.intersection(bounds) ?: return
    pixelEdit(l, r, label) { d, ox, oy -> strokeOnto(b, d, ox, oy, r, if (keep) LiveEdit.Op.ATOP else LiveEdit.Op.PAINT, opacity, sel) }
}
public fun Doc.fill(c: RGB, opacity: Double = 1.0, preserveAlpha: Boolean = false) { paint(Bitmap(w, h, c), "Fill", opacity, preserveAlpha, hideOnMask = c.luminance < 128) }
public fun Doc.bucket(x: Int, y: Int, c: RGB, tolerance: Double, contiguous: Boolean, allLayers: Boolean, opacity: Double) {
    val l = active ?: return
    if (!bounds.contains(x, y)) return
    val src = if (allLayers) composite() else if (target == Doc.Target.MASK) l.mask!!.bitmap() else renderAlone(l)
    paint(Select.wand(src, x, y, tolerance, contiguous, smooth = false).bitmap(c), "Paint Bucket", opacity, hideOnMask = c.luminance < 128)
}
public fun Doc.strokeSelection(c: RGB, width: Double, position: LayerStyles.Stroke.Position) {
    val s = selection ?: throw EditError("Make a selection first")
    val k = if (position == LayerStyles.Stroke.Position.CENTER) width / 2 else width
    val outer = if (position == LayerStyles.Stroke.Position.INSIDE) s else Select.grow(s, k)
    val inner = if (position == LayerStyles.Stroke.Position.OUTSIDE) s else Select.shrink(s, k)
    val ring = outer.with(inner) { o, i -> mul255(o, 255 - i) }
    val l = active ?: return
    val r = ring.alphaBounds() ?: return
    // drawn across the selection's edge on purpose, so it isn't clipped to it
    pixelEdit(l, r, "Stroke") { d, ox, oy -> strokeOnto(ring.bitmap(c), d, ox, oy, r, LiveEdit.Op.PAINT, 1.0, null) }
}
/** Erases the selected pixels (everything if nothing is selected). */
public fun Doc.clearPixels() {
    val l = active ?: return
    val sel = selection
    val r = if (sel == null) bounds else sel.alphaBounds() ?: return
    val all = Bitmap(w, h, RGB.BLACK)
    if (target == Doc.Target.MASK) { maskEdit(l, r, "Clear") { strokeOnto(all, it, r, LiveEdit.Op.ERASE, 1.0, sel) }; return }
    val a = l.frame?.intersection(r) ?: return
    pixelEdit(l, a, "Clear") { b, ox, oy -> strokeOnto(all, b, ox, oy, a, LiveEdit.Op.ERASE, 1.0, sel) }
}
/** The selected part of the active layer, or of the whole image, for copying. */
public fun Doc.copyPixels(merged: Boolean): Bitmap? {
    val b = if (merged) composite() else renderAlone(active ?: return null)
    selection?.let { b.multiply(it) }
    return b.alphaBounds()?.let(b::crop)
}

/** Average colour around a point, or null where it is transparent. */
public fun pick(b: Bitmap, x: Int, y: Int, size: Int): RGB? {
    val r = IntRect(x - size / 2, y - size / 2, size, size).intersection(b.bounds) ?: return null
    val t = LongArray(4)
    for (yy in r.y until r.maxY) for (xx in r.x until r.maxX) { val p = b[xx, yy]; for (c in 0..3) t[c] += (p ushr c * 8 and 255).toLong() }
    fun mean(c: Int) = u8(t[c] * 255.0 / t[3])
    return if (t[3] == 0L) null else RGB(mean(0), mean(1), mean(2))
}

/** Multiplies by a document-sized mask; (x, y) is where this bitmap sits in the document. */
public fun Bitmap.multiply(m: Mask, x: Int = 0, y: Int = 0, inverted: Boolean = false) {
    val i = IntRect(x, y, w, h).intersection(m.bounds)
    mapRows { yy, row ->
        val a = ByteArray(w)
        if (i != null && yy + y >= i.y && yy + y < i.maxY) m.read(i.x, yy + y, i.w, a, i.x - x)
        for (xx in row.indices) { val k = a[xx].toInt() and 255; row[xx] = mulPixel(row[xx], if (inverted) 255 - k else k) }
    }
}

// transforming one layer

private fun Doc.transformable(l: Layer?, message: String): Layer {
    if (l == null || l.isGroup || l.kind == LayerKind.ADJUSTMENT) throw EditError(message)
    if (l.locked) throw EditError("This layer is locked")
    return l
}

/** Free transform, perspective or warp of the active layer (or its selected pixels), with a live preview. */
public class TransformSession(private val doc: Doc) {
    public enum class Mode { FREE, PERSPECTIVE, WARP }
    /** Centre, size and angle (degrees) of the box. Negative sizes flip. */
    public data class Box(val cx: Double, val cy: Double, val w: Double, val h: Double, val angle: Double = 0.0) {
        val corners: List<Pt> get() {
            val m = Affine.rotate(angle)
            return listOf(Pt(-0.5, -0.5), Pt(0.5, -0.5), Pt(0.5, 0.5), Pt(-0.5, 0.5)).map { m.apply(Pt(it.x * w, it.y * h)) + Pt(cx, cy) }
        }
        internal companion object { fun of(r: IntRect) = Box(r.x + r.w / 2.0, r.y + r.h / 2.0, r.w.toDouble(), r.h.toDouble()) }
    }
    public val layer: Layer = doc.transformable(doc.active, "Select a pixel, text or shape layer to transform")
    public val original: IntRect
    public var mode: Mode = Mode.FREE
        private set
    public var box: Box
    /** Corners, clockwise from the top left (perspective). */
    public var quad: List<Pt> = emptyList()
    /** 4x4 control points, row by row (warp). */
    public var warp: List<Pt> = emptyList()
    private val piece: Bitmap
    private val rest: Bitmap?
    private val before = doc.capture()

    init {
        val flat = doc.renderAlone(layer)
        val s = doc.selection?.takeIf { layer.kind == LayerKind.RASTER }
        rest = s?.let { flat.copy().also { r -> r.multiply(it, inverted = true) } }
        s?.let { flat.multiply(it) }
        // without a selection keep pixels that lie outside the document too
        val own = layer.bitmap.takeIf { rest == null }
        val source = own ?: flat
        val b = source.alphaBounds() ?: throw EditError("There is nothing here to transform")
        piece = source.crop(b)
        original = if (own != null) b.offset(layer.x, layer.y) else b
        box = Box.of(original)
    }

    public fun changeMode(m: Mode) {
        if (m == mode) return
        val corners = if (mode == Mode.FREE) box.corners else quad
        when (m) {
            Mode.FREE -> box = Box.of(boundsOf(if (mode == Mode.WARP) warp else quad))
            Mode.PERSPECTIVE -> quad = if (mode == Mode.WARP) listOf(warp[0], warp[3], warp[15], warp[12]) else corners
            Mode.WARP -> { val h = Homography.of(corners); warp = List(16) { h.apply(it % 4 / 3.0, it / 4 / 3.0) } }
        }
        mode = m
    }

    private fun drawn(clip: IntRect): PlacedImage? = when (mode) {
        Mode.FREE -> transformed(piece, 0, 0, Affine.translate(box.cx, box.cy).after(Affine.rotate(box.angle)).after(Affine.scale(box.w / piece.w, box.h / piece.h)).after(Affine.translate(-piece.w / 2.0, -piece.h / 2.0)), clip)
        Mode.PERSPECTIVE -> perspective(piece, quad, clip)
        Mode.WARP -> warped(piece, warp, clip)
    }
    /** The layer's pixels with the transform applied. */
    public fun render(): PlacedImage {
        // room for parts dragged past the edges, without letting a huge scale use all memory
        val out = drawn(doc.bounds.inset(if (rest == null) -max(doc.w, doc.h) / 4 else 0))
        if (rest == null) return out ?: PlacedImage(Bitmap(1, 1), 0, 0)
        val b = rest.copy()
        if (out != null) b.crop(IntRect(out.x, out.y, out.bitmap.w, out.bitmap.h)).let { under ->
            strokeOnto(out.bitmap, under, 0, 0, under.bounds, LiveEdit.Op.PAINT, 1.0, null)
            b.paste(under, out.x, out.y)
        }
        return PlacedImage(b, 0, 0)
    }
    public fun live(): LiveEdit = LiveEdit(layer.id).also { val r = render(); it.replace = r.bitmap; it.replaceX = r.x; it.replaceY = r.y }
    public fun commit() {
        val r = render()
        layer.rasterize()
        layer.setPixels(r.bitmap, r.x, r.y)
        if (rest != null) drawn(doc.bounds)?.let { moved ->
            val m = Mask(doc.w, doc.h)
            m.paste(moved.bitmap.alphaMask(), moved.x, moved.y)
            doc.selection = m.takeUnless { it.isEmpty }
        }
        doc.commit(when (mode) { Mode.FREE -> "Free Transform"; Mode.WARP -> "Warp"; Mode.PERSPECTIVE -> "Perspective" }, before)
    }
}

/** Flips or rotates only the active layer, around its own centre. */
public fun Doc.transformActive(label: String, m: Affine) {
    val l = transformable(active, "Select a pixel, text or shape layer first")
    val b = l.bitmap ?: return
    val c = b.alphaBounds()?.offset(l.x, l.y) ?: return
    // keep the corner on whole pixels so quarter turns stay sharp
    val cx = c.x + c.w / 2.0
    val cy = c.y + c.h / 2.0
    val t = Affine.translate(cx, cy).after(m).after(Affine.translate(-cx, -cy))
    val p = t.apply(Pt(c.x.toDouble(), c.y.toDouble()))
    val r = transformed(b, l.x, l.y, t.copy(tx = t.tx + p.x.rounded() - p.x, ty = t.ty + p.y.rounded() - p.y), bounds.inset(-max(w, h))) ?: return
    transact(label) { l.rasterize(); l.setPixels(r.bitmap, r.x, r.y) }
}

// gradient tool

public object GradientFill {
    public enum class Colors { FOREGROUND_TO_BACKGROUND, FOREGROUND_TO_TRANSPARENT, SPECTRUM }

    /** Document-sized gradient dragged from [a] to [b]. */
    public fun draw(w: Int, h: Int, a: Pt, b: Pt, style: GradientStyle, colors: Colors, reverse: Boolean, fg: RGB, bg: RGB): Bitmap {
        val stops = when (colors) {
            Colors.FOREGROUND_TO_BACKGROUND -> listOf(GradientStop(0.0, fg.hex), GradientStop(1.0, bg.hex))
            Colors.FOREGROUND_TO_TRANSPARENT -> listOf(GradientStop(0.0, fg.hex), GradientStop(1.0, fg.hex, 0.0))
            Colors.SPECTRUM -> listOf("#ff0000", "#ffff00", "#00ff00", "#00ffff", "#0000ff", "#ff00ff", "#ff0000").mapIndexed { i, c -> GradientStop(i / 6.0, c) }
        }
        val out = Bitmap(w, h)
        val len = max(1e-6, a.distance(b))
        val ux = (b.x - a.x) / len
        val uy = (b.y - a.y) / len
        val base = atan2(uy, ux)
        fillGradient(out, gradientLut(stops, reverse)) { x, y ->
            val dx = x - a.x
            val dy = y - a.y
            val along = (dx * ux + dy * uy) / len
            when (style) {
                GradientStyle.LINEAR -> along
                GradientStyle.RADIAL -> hypot(dx, dy) / len
                GradientStyle.REFLECTED -> abs(along)
                GradientStyle.DIAMOND -> abs(along) + abs(-dx * uy + dy * ux) / len
                GradientStyle.ANGLE -> { val t = (atan2(dy, dx) - base) / (2 * PI); t - floor(t) }
            }
        }
        return out
    }
}
