package dev.hamzawi.halftone.editor

import android.graphics.RectF
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import dev.hamzawi.halftone.canvas.CanvasHandler
import dev.hamzawi.halftone.canvas.Overlay
import dev.hamzawi.halftone.core.AdjustType
import dev.hamzawi.halftone.core.Adjustment
import dev.hamzawi.halftone.core.Affine
import dev.hamzawi.halftone.core.Bitmap
import dev.hamzawi.halftone.core.Doc
import dev.hamzawi.halftone.core.FilterType
import dev.hamzawi.halftone.core.IntRect
import dev.hamzawi.halftone.core.Layer
import dev.hamzawi.halftone.core.LayerKind
import dev.hamzawi.halftone.core.LiveEdit
import dev.hamzawi.halftone.core.Pt
import dev.hamzawi.halftone.core.applyToMask
import dev.hamzawi.halftone.core.applyToPixels
import dev.hamzawi.halftone.core.crop
import dev.hamzawi.halftone.core.filtered
import dev.hamzawi.halftone.core.flip
import dev.hamzawi.halftone.core.histogram
import dev.hamzawi.halftone.core.mixed
import dev.hamzawi.halftone.core.rotate
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.random.Random

/** An edit that is adjusted with controls and a live preview until it is applied or cancelled. */
sealed class Session(protected val m: EditorModel) : CanvasHandler {
    abstract val title: String
    protected val doc: Doc get() = m.doc
    /** Whether [commit] would change anything. */
    open val changes: Boolean get() = true
    /** Makes the change. Runs away from the main thread. */
    abstract fun commit()
    /** Takes the preview away, before [commit] or instead of it. */
    open fun close(applied: Boolean) {}
}

/** Settings of an adjustment layer, new or existing. */
class AdjustSession private constructor(m: EditorModel, private val layer: Layer, private val isNew: Boolean) : Session(m) {
    private val before = m.doc.capture()
    /** The tones of the picture before this edit. */
    val bins: IntArray = histogram(m.small(512))
    var channel by mutableStateOf("rgb")
    private var adjustState by mutableStateOf(layer.adjust ?: Adjustment(AdjustType.LEVELS))
    var adjust: Adjustment
        get() = adjustState
        set(v) { adjustState = v; layer.adjust = v; m.redraw() }
    private var clipState by mutableStateOf(layer.clip)
    /** Affects only the layer below, not everything under it. */
    var clip: Boolean
        get() = clipState
        set(v) { clipState = v; layer.clip = v; m.redraw() }

    constructor(m: EditorModel, new: AdjustType) : this(m, Layer(LayerKind.ADJUSTMENT, new.label).also { it.adjust = Adjustment(new); it.mask = m.doc.selection?.copy() }, true) { m.doc.add(layer); m.redraw() }
    constructor(m: EditorModel, editing: Layer) : this(m, editing, false)

    override val title get() = adjust.type.label
    override fun commit() { layer.visible = true; doc.commit("${if (isNew) "Add" else "Edit"} $title", before) }
    override fun close(applied: Boolean) { if (!applied) doc.restore(before) }
    // touch and hold shows the picture without it
    override fun began(p: Pt) { layer.visible = false; m.redraw() }
    override fun ended() { layer.visible = true; m.redraw() }
}

class FilterSession(m: EditorModel, val type: FilterType) : Session(m) {
    private val layer = m.doc.active!!
    private val onMask = m.doc.target == Doc.Target.MASK
    private val source: Bitmap = if (onMask) layer.mask!!.bitmap(dev.hamzawi.halftone.core.RGB.WHITE) else layer.bitmap!!
    private val seed = Random.nextLong()
    private var result: Pair<Map<String, Double>, Bitmap>? = null
    private var job: Job? = null
    private var waiting = false
    private var comparing = false
    private var paramState by mutableStateOf(type.defaults)
    var params: Map<String, Double>
        get() = paramState
        set(v) { paramState = v; update() }

    init { update() }
    override val title get() = type.label

    /** Runs the filter in the background. Settings that change meanwhile are used in the next run. */
    private fun update() {
        waiting = true
        if (job?.isActive == true) return
        job = m.scope.launch {
            while (waiting) {
                waiting = false
                val p = params
                result = try { p to withContext(Dispatchers.Default) { filtered(source, type, p, seed) } } catch (e: Exception) { m.toast(m.explain(e)); return@launch }
                show()
            }
        }
    }
    private fun show() {
        val r = result?.second
        val f = layer.frame
        if (comparing || onMask || r == null || f == null) return
        val e = LiveEdit(layer.id)
        e.replace = doc.selection?.let { mixed(source, r, it, f.x, f.y) } ?: r
        e.replaceX = f.x
        e.replaceY = f.y
        m.live = e
        m.redraw()
    }
    override fun commit() {
        val p = params
        if (onMask) doc.applyToMask(title) { filtered(it, type, p, seed) }
        else doc.applyToPixels(title, result?.takeIf { it.first == p }?.second ?: filtered(source, type, p, seed))
    }
    override fun close(applied: Boolean) { job?.cancel(); m.live = null; m.redraw() }
    override fun began(p: Pt) { comparing = true; m.live = null; m.redraw() }
    override fun ended() { comparing = false; show() }
}

class CropSession(m: EditorModel) : Session(m) {
    enum class Aspect(val label: String, private val value: Float?) {
        FREE("Freeform", null), ORIGINAL("Original", null), SQUARE("Square", 1f), R43("4:3", 4 / 3f), R32("3:2", 1.5f), R169("16:9", 16 / 9f), R34("3:4", 0.75f), R23("2:3", 2 / 3f), R45("4:5", 0.8f), R916("9:16", 9 / 16f);
        fun ratio(d: Doc): Float? = if (this == ORIGINAL) d.w.toFloat() / d.h else value
    }
    private class Grab(val left: Boolean, val right: Boolean, val top: Boolean, val bottom: Boolean, val rect: RectF, val from: Pt) { val all get() = !(left || right || top || bottom) }

    var rect by mutableStateOf(whole())
        private set
    private var aspectState by mutableStateOf(Aspect.FREE)
    var aspect: Aspect
        get() = aspectState
        set(v) { aspectState = v; v.ratio(doc)?.let { rect = largest(it) }; m.refreshOverlay() }
    private var angleState by mutableFloatStateOf(0f)
    var angle: Float
        get() = angleState
        set(v) { angleState = v; m.canvas?.turn = v; rect = fitted(rect); m.refreshOverlay() }
    private var grab: Grab? = null

    override val title get() = "Crop"
    private fun whole() = RectF(0f, 0f, m.doc.w.toFloat(), m.doc.h.toFloat())
    private fun corners(r: RectF) = listOf(r.left to r.top, r.right to r.top, r.right to r.bottom, r.left to r.bottom).map { (x, y) -> Pt(x.toDouble(), y.toDouble()) }

    override val overlay: Overlay
        get() {
            val c = corners(rect)
            val lines = c.indices.mapTo(ArrayList()) { c[it] to c[(it + 1) % 4] }
            if (grab != null || angle != 0f) for (i in 1..2) {
                val x = rect.left + rect.width() * i / 3.0
                val y = rect.top + rect.height() * i / 3.0
                lines += Pt(x, rect.top.toDouble()) to Pt(x, rect.bottom.toDouble())
                lines += Pt(rect.left.toDouble(), y) to Pt(rect.right.toDouble(), y)
            }
            return Overlay(lines, c, rect)
        }

    /** Whether a rectangle lies inside the turned picture. */
    private fun inside(r: RectF): Boolean {
        val w = doc.w / 2.0
        val h = doc.h / 2.0
        val back = Affine.rotate(-angle.toDouble())
        return corners(r).all { c -> val p = back.apply(Pt(c.x - w, c.y - h)); abs(p.x) <= w + 0.5 && abs(p.y) <= h + 0.5 }
    }
    /** Shrinks a rectangle toward the picture's centre until it fits. */
    private fun fitted(r: RectF): RectF {
        if (inside(r)) return r
        val x = doc.w / 2f
        val y = doc.h / 2f
        fun at(k: Float) = RectF(x + (r.left - x) * k, y + (r.top - y) * k, x + (r.right - x) * k, y + (r.bottom - y) * k)
        var lo = 0f
        var hi = 1f
        repeat(24) { val mid = (lo + hi) / 2; if (inside(at(mid))) lo = mid else hi = mid }
        return at(lo)
    }
    private fun largest(ratio: Float): RectF {
        val w = min(doc.w.toFloat(), doc.h * ratio)
        val h = w / ratio
        val x = (doc.w - w) / 2
        val y = (doc.h - h) / 2
        return fitted(RectF(x, y, x + w, y + h))
    }

    override fun began(p: Pt) {
        val r = rect
        val k = min(m.canvas?.reach ?: 20.0, max(r.width(), r.height()) / 3.0)
        val inX = p.x > r.left - k && p.x < r.right + k
        val inY = p.y > r.top - k && p.y < r.bottom + k
        val left = inY && abs(p.x - r.left) < k
        val right = inY && !left && abs(p.x - r.right) < k
        val top = inX && abs(p.y - r.top) < k
        val bottom = inX && !top && abs(p.y - r.bottom) < k
        if (left || right || top || bottom || r.contains(p.x.toFloat(), p.y.toFloat())) grab = Grab(left, right, top, bottom, RectF(r), p)
    }
    override fun moved(p: Pt) {
        val g = grab ?: return
        val dx = (p.x - g.from.x).toFloat()
        val dy = (p.y - g.from.y).toFloat()
        val w = doc.w.toFloat()
        val h = doc.h.toFloat()
        val upright = angle == 0f
        val n = RectF(g.rect)
        if (g.all) {
            n.offset(dx, dy)
            if (upright) n.offsetTo(n.left.coerceIn(0f, w - n.width()), n.top.coerceIn(0f, h - n.height()))
        } else {
            if (g.left) n.left = min(n.left + dx, n.right - 8)
            if (g.right) n.right = max(n.right + dx, n.left + 8)
            if (g.top) n.top = min(n.top + dy, n.bottom - 8)
            if (g.bottom) n.bottom = max(n.bottom + dy, n.top + 8)
            if (upright) n.intersect(0f, 0f, w, h)
            aspect.ratio(doc)?.let { keepRatio(n, g, it) }
        }
        if (upright || inside(n)) rect = n
    }
    /** Follows the dragged edge and changes the other direction to match. */
    private fun keepRatio(n: RectF, g: Grab, ratio: Float) {
        val limit = angle == 0f
        val w = doc.w.toFloat()
        val h = doc.h.toFloat()
        if (g.left || g.right) {
            var nh = n.width() / ratio
            if (limit) nh = min(nh, if (g.top) n.bottom else if (g.bottom) h - n.top else h)
            val nw = nh * ratio
            if (g.left) n.left = n.right - nw else n.right = n.left + nw
            if (g.top) n.top = n.bottom - nh else if (g.bottom) n.bottom = n.top + nh else { n.top = n.centerY().coerceIn(nh / 2, max(nh / 2, h - nh / 2)) - nh / 2; n.bottom = n.top + nh }
        } else {
            var nw = n.height() * ratio
            if (limit) nw = min(nw, w)
            val nh = nw / ratio
            if (g.top) n.top = n.bottom - nh else n.bottom = n.top + nh
            n.left = n.centerX().coerceIn(nw / 2, max(nw / 2, w - nw / 2)) - nw / 2
            n.right = n.left + nw
        }
    }
    override fun ended() { grab = null }

    /** Quarter turns and flips change the picture straight away. */
    fun rotateLeft() = change { it.rotate(-90.0) }
    fun flip() = change { it.flip(horizontal = true) }
    private fun change(f: (Doc) -> Unit) = m.run(f) {
        angle = 0f
        rect = aspect.ratio(doc)?.let(::largest) ?: whole()
        m.refreshOverlay()
    }

    /** The frame in whole pixels. Its size is rounded by itself, so that a square stays square wherever it is. */
    val area: IntRect
        get() {
            val w = max(1, rect.width().roundToInt())
            val h = max(1, rect.height().roundToInt())
            return IntRect(rect.left.roundToInt().coerceIn(0, max(0, doc.w - w)), rect.top.roundToInt().coerceIn(0, max(0, doc.h - h)), w, h)
        }
    override val changes get() = angle != 0f || area != doc.bounds
    override fun commit() = doc.crop(area, rotatedBy = angle.toDouble())
    override fun close(applied: Boolean) { m.canvas?.turn = 0f; m.redraw() }
}
