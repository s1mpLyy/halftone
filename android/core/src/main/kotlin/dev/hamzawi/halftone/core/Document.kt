package dev.hamzawi.halftone.core

import java.util.Collections
import java.util.IdentityHashMap
import kotlin.math.max
import kotlin.math.min

/** The whole document at one moment; bitmaps are held by reference. */
public class DocState internal constructor(
    internal val w: Int, internal val h: Int, internal val roots: List<Node>, internal val selection: Mask?, internal val activeId: Int,
    internal val guidesH: List<Double>, internal val guidesV: List<Double>,
) {
    internal class Node(val layer: Layer, val props: LayerProps, val children: List<Node>)

    internal fun same(o: DocState): Boolean {
        fun eq(a: List<Node>, b: List<Node>): Boolean = a.size == b.size && a.indices.all { a[it].layer === b[it].layer && a[it].props.same(b[it].props) && eq(a[it].children, b[it].children) }
        return w == o.w && h == o.h && selection === o.selection && activeId == o.activeId && guidesH == o.guidesH && guidesV == o.guidesV && eq(roots, o.roots)
    }
    internal fun forEachProps(f: (LayerProps) -> Unit) {
        fun go(n: List<Node>) { for (x in n) { f(x.props); go(x.children) } }
        go(roots)
    }
}

/** Draws text and shapes. The app supplies it, because fonts and paths need the system's graphics. */
public interface VectorDrawing {
    /** The drawn pixels of a text or shape layer, no larger than [limit]. */
    public fun draw(text: TextData?, shape: ShapeData?, limit: IntRect): PlacedImage
    /** Distance from the top of a text block to its first line's baseline. */
    public fun baseline(t: TextData): Double
}

/** A layered image. Not thread safe: use it from one thread (the app uses the main thread). */
public class Doc(w: Int, h: Int, public var name: String = "Untitled") {
    public enum class Target { PIXELS, MASK }

    public var w: Int = max(1, w)
        private set
    public var h: Int = max(1, h)
        private set
    /** Bottom to top. */
    public var layers: List<Layer> = emptyList()
    public var activeId: Int = 0
        set(v) { if (v != field) { field = v; if (active?.mask == null) editMask = false } }
    /** Painting goes to the active layer's mask. */
    public var editMask: Boolean = false
    public var selection: Mask? = null
        internal set
    public var guidesH: List<Double> = emptyList()
    public var guidesV: List<Double> = emptyList()
    public val history: History = History(this)
    /** Changed since it was opened or last saved. */
    public var dirty: Boolean = false

    /** Pixels changed: a document-space rect, or null for everything. */
    public var onChange: ((IntRect?) -> Unit)? = null
    /** Structure, properties, selection or history changed. */
    public var onLayers: (() -> Unit)? = null

    internal val styleCache = StyleCache()
    internal val mips = Mips()

    public val bounds: IntRect get() = IntRect(0, 0, w, h)
    public val active: Layer? get() = find(activeId)
    public val target: Target get() = if (editMask && active?.mask != null) Target.MASK else Target.PIXELS

    /** Every layer, parents before children, bottom to top. */
    public val all: List<Layer> get() { val out = ArrayList<Layer>(); fun go(l: List<Layer>) { for (x in l) { out += x; go(x.children) } }; go(layers); return out }
    public fun find(id: Int): Layer? = all.firstOrNull { it.id == id }
    /** The group holding a layer; null at the top level. */
    public fun parent(l: Layer): Layer? = all.firstOrNull { g -> g.children.any { it === l } }
    public fun siblings(l: Layer): List<Layer> = parent(l)?.children ?: layers
    internal fun setSiblings(list: List<Layer>, group: Layer?) { if (group != null) { group.children = list; group.bump() } else layers = list }
    public fun isVisible(l: Layer): Boolean = l.visible && (parent(l)?.let(::isVisible) ?: true)

    /** Adds above the active layer, or inside it when it is an open group. */
    public fun add(l: Layer) {
        val a = active
        if (a == null) layers = layers + l
        else if (a.isGroup && a.expanded) setSiblings(a.children + l, a)
        else { val s = siblings(a); setSiblings(s.toMutableList().apply { add(indexOf(a) + 1, l) }, parent(a)) }
        activeId = l.id
    }
    public fun remove(l: Layer) {
        val p = parent(l)
        val i = siblings(l).indexOf(l)
        if (i < 0) return
        val s = siblings(l) - l
        setSiblings(s, p)
        if (active == null) activeId = (s.getOrNull(i) ?: s.getOrNull(i - 1) ?: p ?: layers.lastOrNull())?.id ?: 0
    }
    public fun nextName(base: String, kind: LayerKind): String = "$base ${all.count { it.kind == kind } + 1}"

    // rendering

    /** The document as one bitmap. */
    public fun composite(o: RenderOptions = RenderOptions()): Bitmap = Bitmap(w, h).also { render(it, bounds, o) }
    /** Renders [region] into a document-sized bitmap, leaving the rest of it alone. */
    public fun render(out: Bitmap, region: IntRect, o: RenderOptions = RenderOptions()) { Renderer(this, o).render(layers, out, region) }
    /** The document's size after halving it [level] times. */
    public fun reducedBounds(level: Int): IntRect { val up = (1 shl level) - 1; return IntRect(0, 0, w + up shr level, h + up shr level) }
    /**
     * Fills [out] with the part of the document at (x, y), after halving everything [level] times. The screen is drawn this way:
     * a 24-megapixel photo that fills a phone's screen takes a sixteenth of the work and no picture of its full size.
     */
    public fun renderReduced(out: Bitmap, x: Int, y: Int, level: Int, o: RenderOptions = RenderOptions()) {
        Renderer(this, o, level).render(layers, out, IntRect(x, y, out.w, out.h), x, y)
    }
    /** The whole picture as it is without the preset in use, after halving everything [level] times. */
    public fun reducedWithoutPreset(level: Int): Bitmap {
        val b = reducedBounds(level)
        return Bitmap(b.w, b.h).also { Renderer(this, RenderOptions(), level).render(layers.filter { l -> l.props.preset == null }, it, b, 0, 0) }
    }
    /** One layer without its mask, styles, opacity or blend mode, document-sized. */
    public fun renderAlone(l: Layer): Bitmap {
        val out = Bitmap(w, h)
        if (l.isGroup) Renderer(this, RenderOptions()).render(l.children, out, bounds) else l.bitmap?.let { out.paste(it, l.x, l.y) }
        return out
    }
    /** Redraws the cached pixels of a text or shape layer from its data. */
    public fun renderVector(l: Layer) {
        val v = vectors ?: return
        if (!l.isVector) return
        val r = v.draw(l.text, l.shape, bounds.inset(-max(w, h) / 4))
        l.setPixels(r.bitmap, r.x, r.y)
    }

    // undo

    public fun capture(): DocState {
        fun go(l: List<Layer>): List<DocState.Node> = l.map { DocState.Node(it, it.props, go(it.children)) }
        return DocState(w, h, go(layers), selection, activeId, guidesH, guidesV)
    }
    public fun restore(s: DocState) {
        fun go(n: List<DocState.Node>): List<Layer> = n.map { it.layer.props = it.props; it.layer.children = go(it.children); it.layer }
        w = s.w; h = s.h
        layers = go(s.roots)
        selection = s.selection; guidesH = s.guidesH; guidesV = s.guidesV
        activeId = s.activeId
        if (active == null) activeId = layers.lastOrNull()?.id ?: 0
        if (active?.mask == null) editMask = false
        onLayers?.invoke()
        onChange?.invoke(null)
    }

    /** Runs [body] and records whatever it changed as one undo step. If it throws, nothing is changed. */
    public fun transact(label: String, body: () -> Unit) {
        val before = capture()
        try { body() } catch (e: Throwable) { restore(before); throw e }
        commit(label, before)
    }
    /** Records the changes made since [before] as one undo step. */
    public fun commit(label: String, before: DocState) {
        record(label, before)
        onLayers?.invoke()
        onChange?.invoke(null)
    }
    private fun record(label: String, before: DocState) { val after = capture(); if (!before.same(after)) history.push(SnapshotCommand(label, this, before, after)) }
    internal fun setSize(w: Int, h: Int) { this.w = w; this.h = h }

    public fun select(m: Mask?, label: String) {
        val before = capture()
        selection = m?.takeUnless { it.isEmpty }
        record(label, before)
        onLayers?.invoke()
    }

    // pixel edits

    /** Why the active layer can't be painted on, or null if it can. */
    public fun paintProblem(t: Target = target): String? {
        val l = active ?: return "Select a layer first"
        if (t == Target.MASK) return if (l.mask == null) "This layer has no mask" else null
        if (l.locked) return "This layer is locked"
        return when (l.kind) {
            LayerKind.GROUP -> "Groups have no pixels. Select a layer inside it."
            LayerKind.ADJUSTMENT -> "Adjustment layers have no pixels. Paint on the mask instead."
            LayerKind.TEXT, LayerKind.SHAPE -> "Rasterize this layer first to paint on it"
            LayerKind.RASTER -> if (isVisible(l)) null else "This layer is hidden"
        }
    }

    /**
     * Changes pixels of a raster layer in place inside [area] (document space) and records an undo patch.
     * [body] gets the bitmap and the offset of its corner in the document.
     */
    public fun pixelEdit(l: Layer, area: IntRect, label: String, body: (Bitmap, Int, Int) -> Unit) {
        val inDoc = area.intersection(bounds) ?: return
        val before = capture()
        val grew = cover(l, inDoc)
        val b = l.bitmap ?: return
        val r = inDoc.offset(-l.x, -l.y).intersection(b.bounds) ?: return
        val old = b.crop(r)
        body(b, l.x, l.y)
        val patch = PixelCommand(label, l, r, old, b.crop(r))
        l.bump()
        history.push(if (grew) CompoundCommand(label, listOf(SnapshotCommand(label, this, before, capture()), patch)) else patch)
        onChange?.invoke(if (l.hasStyles || inStyledGroup(l)) null else inDoc)
        onLayers?.invoke()
    }
    public fun maskEdit(l: Layer, area: IntRect, label: String, body: (Mask) -> Unit) {
        val m = l.mask ?: return
        val r = area.intersection(bounds) ?: return
        val old = m.crop(r)
        body(m)
        l.bump()
        history.push(MaskCommand(label, l, r, old, m.crop(r)))
        onChange?.invoke(if (inStyledGroup(l)) null else r)
        onLayers?.invoke()
    }
    /** True when an edit inside this layer can change the look of a styled group around it anywhere. */
    public fun inStyledGroup(l: Layer): Boolean = generateSequence(parent(l), ::parent).any { it.hasStyles }

    /** Grows a raster layer's bitmap to contain [area]. Returns true if the bitmap was replaced. */
    private fun cover(l: Layer, area: IntRect): Boolean {
        val b = l.bitmap
        val f = l.frame
        if (b == null || f == null) { l.setPixels(Bitmap(area.w, area.h), area.x, area.y); return true }
        val u = f.union(area)
        if (u == f) return false
        val n = Bitmap(u.w, u.h)
        n.paste(b, f.x - u.x, f.y - u.y)
        l.setPixels(n, u.x, u.y)
        return true
    }

    public companion object {
        /** Longest side and pixel count the app will create. Memory on a phone is the limit. */
        public const val MAX_SIDE: Int = 16384
        public const val MAX_PIXELS: Int = 50_000_000
        public var vectors: VectorDrawing? = null

        public fun sizeProblem(w: Int, h: Int): String? = when {
            w < 1 || h < 1 -> "Width and height must be at least 1 px"
            w > MAX_SIDE || h > MAX_SIDE || w.toLong() * h > MAX_PIXELS -> "$w × $h px is too large. The limit is ${MAX_PIXELS / 1_000_000} megapixels and $MAX_SIDE px per side."
            else -> null
        }
    }
}

// history

internal interface Command {
    val label: String
    fun undo()
    fun redo()
    /** Document area the command changes, when it changes nothing else. */
    val area: IntRect? get() = null
    /** Calls [f] with every buffer the command keeps alive and its size. */
    fun buffers(f: (Any, Int) -> Unit)
}
private class SnapshotCommand(override val label: String, val doc: Doc, val before: DocState, val after: DocState) : Command {
    override fun undo() = doc.restore(before)
    override fun redo() = doc.restore(after)
    override fun buffers(f: (Any, Int) -> Unit) {
        for (s in listOf(before, after)) {
            s.selection?.let { f(it, it.byteCount) }
            s.forEachProps { p -> p.bitmap?.let { f(it, it.byteCount) }; p.mask?.let { f(it, it.byteCount) } }
        }
    }
}
private class PixelCommand(override val label: String, val layer: Layer, val rect: IntRect, val before: Bitmap, val after: Bitmap) : Command {
    override fun undo() { layer.bitmap?.paste(before, rect.x, rect.y); layer.bump() }
    override fun redo() { layer.bitmap?.paste(after, rect.x, rect.y); layer.bump() }
    override val area get() = if (layer.hasStyles) null else rect.offset(layer.x, layer.y)
    override fun buffers(f: (Any, Int) -> Unit) { f(before, before.byteCount); f(after, after.byteCount) }
}
private class MaskCommand(override val label: String, val layer: Layer, val rect: IntRect, val before: Mask, val after: Mask) : Command {
    override fun undo() { layer.mask?.paste(before, rect.x, rect.y); layer.bump() }
    override fun redo() { layer.mask?.paste(after, rect.x, rect.y); layer.bump() }
    override val area get() = rect
    override fun buffers(f: (Any, Int) -> Unit) { f(before, before.byteCount); f(after, after.byteCount) }
}
private class CompoundCommand(override val label: String, val parts: List<Command>) : Command {
    override fun undo() = parts.asReversed().forEach { it.undo() }
    override fun redo() = parts.forEach { it.redo() }
    override fun buffers(f: (Any, Int) -> Unit) = parts.forEach { it.buffers(f) }
}

public class History internal constructor(private val doc: Doc) {
    private val stack = ArrayList<Command>()
    /** Number of applied steps. */
    public var index: Int = 0
        private set
    /** Oldest steps are dropped when undo data passes this many bytes. */
    public var memoryLimit: Long = 500_000_000

    public val labels: List<String> get() = stack.map { it.label }
    public val canUndo: Boolean get() = index > 0
    public val canRedo: Boolean get() = index < stack.size
    public val undoLabel: String? get() = stack.getOrNull(index - 1)?.label
    public val redoLabel: String? get() = stack.getOrNull(index)?.label

    /** Bytes kept only for undo: buffers the document itself still uses are not counted. */
    public val bytes: Long get() {
        val seen = Collections.newSetFromMap(IdentityHashMap<Any, Boolean>())
        for (l in doc.all) { l.bitmap?.let(seen::add); l.mask?.let(seen::add) }
        var n = 0L
        for (c in stack) c.buffers { o, size -> if (seen.add(o)) n += size }
        return n
    }

    internal fun push(c: Command) {
        stack.subList(index, stack.size).clear()
        stack += c
        if (stack.size > MAX_STEPS) stack.removeAt(0)
        while (stack.size > 1 && bytes > memoryLimit) stack.removeAt(0)
        index = stack.size
        doc.dirty = true
        doc.styleCache.keepOnly(doc.all.mapTo(HashSet()) { it.id })
    }
    /** Frees memory by forgetting all but the latest [n] steps. */
    public fun trim(n: Int) {
        val drop = max(0, index - n)
        stack.subList(0, drop).clear()
        index -= drop
        doc.onLayers?.invoke()
    }
    public fun undo() { if (canUndo) { val c = stack[--index]; c.undo(); changed(c) } }
    public fun redo() { if (canRedo) { val c = stack[index++]; c.redo(); changed(c) } }
    public fun jump(to: Int) {
        while (index > max(0, to)) stack[--index].undo()
        while (index < min(stack.size, to)) stack[index++].redo()
        doc.dirty = true
        doc.onLayers?.invoke()
        doc.onChange?.invoke(null)
    }
    private fun changed(c: Command) {
        doc.dirty = true
        val styled = doc.all.any { it.isGroup && it.hasStyles }
        doc.onLayers?.invoke()
        doc.onChange?.invoke(if (styled) null else c.area)
    }
    public companion object { public const val MAX_STEPS: Int = 80 }
}
