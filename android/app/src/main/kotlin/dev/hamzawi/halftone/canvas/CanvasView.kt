package dev.hamzawi.halftone.canvas

import androidx.core.graphics.withClip
import androidx.core.graphics.withTranslation
import androidx.core.graphics.set
import android.annotation.SuppressLint
import android.content.Context
import android.graphics.BitmapShader
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.RectF
import android.graphics.Shader
import android.os.SystemClock
import android.view.Choreographer
import android.view.InputDevice
import android.view.MotionEvent
import android.view.View
import androidx.core.graphics.createBitmap
import dev.hamzawi.halftone.core.Bitmap
import dev.hamzawi.halftone.core.IntRect
import dev.hamzawi.halftone.core.Pt
import dev.hamzawi.halftone.core.RenderOptions
import dev.hamzawi.halftone.editor.EditorModel
import kotlin.math.abs
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import android.graphics.Bitmap as Picture

/** What an edit draws over the picture, in document pixels. */
class Overlay(
    /** Pairs of points. */
    val lines: List<Pair<Pt, Pt>> = emptyList(),
    val handles: List<Pt> = emptyList(),
    /** Everything outside this is dimmed. */
    val keep: RectF? = null,
)

/** Something that takes one-finger touches on the picture. Positions are in document pixels. */
interface CanvasHandler {
    val overlay: Overlay? get() = null
    fun began(p: Pt) {}
    fun moved(p: Pt) {}
    fun ended() {}
    /** The touch turned into something else, such as a pinch. */
    fun cancelled() = ended()
}

/** The part of the view that controls don't cover, as distances from its edges in pixels. */
data class Insets(val left: Int = 0, val top: Int = 0, val right: Int = 0, val bottom: Int = 0)

private const val TILE = 512
private const val MAX_LEVEL = 6

/**
 * Shows the document, pans and zooms it, and passes touches to the current edit.
 *
 * The picture is a grid of tiles for the visible part only, drawn from layers halved as often as the zoom allows. A change
 * redraws the visible tiles over the next frames, and a new zoom level replaces the old one when all of its tiles are ready.
 */
@SuppressLint("ViewConstructor") // only made in code
class CanvasView(context: Context, private val model: EditorModel) : View(context) {
    private class Tile(val image: Picture) { var fresh = false }
    private class Tiles(val level: Int) { val map = HashMap<Long, Tile>() }

    private val doc get() = model.doc
    private val density = resources.displayMetrics.density
    /** View pixels per document pixel, and where the document's corner is. */
    var zoom = 1f
        private set
    private var ox = 0f
    private var oy = 0f
    private var fitted = true
    private var shown = Tiles(0)
    private var next: Tiles? = null
    private val scratch = Bitmap(TILE, TILE)
    private var scheduled = false
    private var size = 0 to 0

    /** Turns the picture around its centre while it is being straightened, in degrees. */
    var turn = 0f
        set(v) { field = v; invalidate() }
    var insets = Insets()
        set(v) { if (field != v) { field = v; if (fitted) fit() else invalidate() } }

    private val place = Matrix()
    private val picturePaint = Paint(Paint.FILTER_BITMAP_FLAG)
    private val checker = Paint().also { p ->
        val s = (8 * density).toInt()
        val b = createBitmap(s * 2, s * 2)
        for (y in 0 until s * 2) for (x in 0 until s * 2) b[x, y] = if ((x < s) == (y < s)) Color.rgb(245, 245, 245) else Color.rgb(209, 209, 209)
        p.shader = BitmapShader(b, Shader.TileMode.REPEAT, Shader.TileMode.REPEAT)
    }
    private val shade = Paint().also { it.color = Color.argb(153, 0, 0, 0) }
    private val lineBack = Paint(Paint.ANTI_ALIAS_FLAG).also { it.color = Color.argb(128, 0, 0, 0); it.strokeWidth = 3 * density }
    private val lineFront = Paint(Paint.ANTI_ALIAS_FLAG).also { it.color = Color.WHITE; it.strokeWidth = 1.5f * density }
    private val handleFill = Paint(Paint.ANTI_ALIAS_FLAG).also { it.color = Color.WHITE }
    private val handleEdge = Paint(Paint.ANTI_ALIAS_FLAG).also { it.color = Color.rgb(0xff, 0x8a, 0x3d); it.style = Paint.Style.STROKE; it.strokeWidth = 2 * density }

    init {
        setBackgroundColor(Color.rgb(18, 18, 18))
        contentDescription = "Picture"
        isFocusable = true
        size = doc.w to doc.h
    }

    // tiles

    /** The picture changed everywhere. */
    fun redraw() {
        if (size != doc.w to doc.h) {
            size = doc.w to doc.h
            shown = Tiles(shown.level)
            next = null
            fit()
        }
        for (t in shown.map.values) t.fresh = false
        next?.let { n -> for (t in n.map.values) t.fresh = false }
        schedule()
    }
    /** The picture changed inside [r], or everywhere if that is null. */
    fun redraw(r: IntRect?) {
        if (r == null || size != doc.w to doc.h) return redraw()
        for (s in listOfNotNull(shown, next)) for ((k, t) in s.map) if (area(k, s.level).intersection(r) != null) t.fresh = false
        schedule()
    }
    /** The part of the document that a tile shows. */
    private fun area(k: Long, level: Int): IntRect { val s = TILE shl level; return IntRect((k shr 32).toInt() * s, k.toInt() * s, s, s) }

    private fun schedule() {
        if (scheduled || !isAttachedToWindow) return
        scheduled = true
        Choreographer.getInstance().postFrameCallback(::work)
    }
    override fun onAttachedToWindow() { super.onAttachedToWindow(); schedule() }

    private fun levelFor(z: Float): Int { var l = 0; while (l < MAX_LEVEL && z * (1 shl l + 1) <= 1f) l++; return l }

    /** Keys of the tiles on screen, middle ones first. */
    private fun visible(level: Int): List<Long> {
        val s = (TILE shl level) * zoom
        if (width == 0 || s <= 0) return emptyList()
        val b = doc.reducedBounds(level)
        // a turned picture can show any part of itself
        val all = turn != 0f
        fun span(o: Float, view: Int, n: Int): IntRange { val last = (n - 1) / TILE; return if (all) 0..last else max(0, ((0 - o) / s).toInt())..min(last, ((view - o) / s).toInt()) }
        val cx = ((width / 2f - ox) / s).toInt()
        val cy = ((height / 2f - oy) / s).toInt()
        return span(oy, height, b.h).flatMap { y -> span(ox, width, b.w).map { x -> x to y } }.sortedBy { (x, y) -> abs(x - cx) + abs(y - cy) }.map { (x, y) -> x.toLong() shl 32 or y.toLong() }
    }

    private fun work(@Suppress("unused") time: Long) {
        scheduled = false
        // the document is being changed on another thread; its end redraws everything
        if (model.busy || !isAttachedToWindow || size != doc.w to doc.h) return
        val level = levelFor(zoom)
        if (level == shown.level) next = null else if (next?.level != level) next = Tiles(level)
        val set = next ?: shown
        val keys = visible(level)
        val end = SystemClock.uptimeMillis() + 10
        var left = false
        for (k in keys) {
            val t = set.map[k]
            if (t?.fresh == true) continue
            if (SystemClock.uptimeMillis() >= end) { left = true; break }
            draw(k, set)
        }
        if (left) schedule() else if (set === next) { shown = set; next = null }
        // a few tiles around the visible ones stay for moving back
        if (!left && shown.map.size > keys.size + 16) { val keep = keys.toHashSet(); shown.map.keys.retainAll(keep) }
        invalidate()
    }
    private fun draw(k: Long, set: Tiles) {
        val t = set.map.getOrPut(k) { Tile(createBitmap(TILE, TILE)) }
        doc.renderReduced(scratch, (k shr 32).toInt() * TILE, k.toInt() * TILE, set.level, RenderOptions(model.live))
        t.image.copyPixelsFromBuffer(scratch.buffer)
        t.fresh = true
    }

    override fun onDraw(c: Canvas) {
        val w = doc.w * zoom
        val h = doc.h * zoom
        if (size != doc.w to doc.h) return
        c.withTranslation(ox, oy) {
            if (turn != 0f) rotate(turn, w / 2, h / 2)
            clipRect(0f, 0f, w, h)
            if (turn == 0f) drawRect(0f, 0f, w, h, checker)
            val s = (TILE shl shown.level) * zoom
            picturePaint.isFilterBitmap = zoom < 3
            for ((k, t) in shown.map) {
                val x = (k shr 32).toInt() * s
                val y = k.toInt() * s
                place.setScale(s / TILE, s / TILE)
                place.postTranslate(x, y)
                // only the pixels inside the tile's own square, without blending into its neighbour
                withClip(x, y, x + s, y + s) { drawBitmap(t.image, place, picturePaint) }
            }
        }
        model.session?.overlay?.let { drawOverlay(c, it) }
    }
    private fun drawOverlay(c: Canvas, o: Overlay) {
        fun x(p: Pt) = p.x.toFloat() * zoom + ox
        fun y(p: Pt) = p.y.toFloat() * zoom + oy
        o.keep?.let { k ->
            val l = k.left * zoom + ox
            val t = k.top * zoom + oy
            val r = k.right * zoom + ox
            val b = k.bottom * zoom + oy
            c.drawRect(0f, 0f, width.toFloat(), t, shade)
            c.drawRect(0f, b, width.toFloat(), height.toFloat(), shade)
            c.drawRect(0f, t, l, b, shade)
            c.drawRect(r, t, width.toFloat(), b, shade)
        }
        for (paint in listOf(lineBack, lineFront)) for ((a, b) in o.lines) c.drawLine(x(a), y(a), x(b), y(b), paint)
        for (p in o.handles) { c.drawCircle(x(p), y(p), 7 * density, handleFill); c.drawCircle(x(p), y(p), 7 * density, handleEdge) }
    }

    // position

    private fun toDoc(x: Float, y: Float) = Pt(((x - ox) / zoom).toDouble(), ((y - oy) / zoom).toDouble())
    /** How near a finger has to be to something, in document pixels. */
    val reach: Double get() = (28 * density / zoom).toDouble()

    private val free get() = RectF(insets.left + 12 * density, insets.top + 8 * density, width - insets.right - 12 * density, height - insets.bottom - 12 * density)

    /** Shows the whole document between the controls. */
    fun fit() {
        val f = free
        if (f.width() < 20 || f.height() < 20) return
        val z = min(min(f.width() / doc.w, f.height() / doc.h), 8 * density)
        place(z, f.centerX() - doc.w * z / 2, f.centerY() - doc.h * z / 2)
        fitted = true
    }
    private fun place(z: Float, x: Float, y: Float) {
        val f = free
        // keep part of the picture on screen
        val m = 60 * density
        zoom = z
        fitted = false
        ox = x.coerceIn(f.left + m - doc.w * z, max(f.left + m - doc.w * z, f.right - m))
        oy = y.coerceIn(f.top + m - doc.h * z, max(f.top + m - doc.h * z, f.bottom - m))
        schedule()
        invalidate()
    }
    private fun zoomBy(k: Float, x: Float, y: Float, dx: Float = 0f, dy: Float = 0f) {
        val z = (zoom * k).coerceIn(min(0.02f, zoom), 64f)
        val q = z / zoom
        place(z, x + dx - (x - ox) * q, y + dy - (y - oy) * q)
    }
    override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) { super.onSizeChanged(w, h, oldw, oldh); if (fitted) fit() else place(zoom, ox, oy) }

    // touches

    /** A lone finger waits a moment before an edit gets it, so a pinch never changes anything. */
    private enum class Mode { IDLE, WAITING, EDIT, MOVE, IGNORE }
    private var mode = Mode.IDLE
    private var downX = 0f
    private var downY = 0f
    private var lastX = 0f
    private var lastY = 0f
    private var lastSpread = 0f
    private var travelled = 0f
    private var fingers = 0
    private val startEdit = Runnable { beginEdit() }

    private fun beginEdit() {
        removeCallbacks(startEdit)
        if (mode != Mode.WAITING) return
        mode = Mode.EDIT
        model.session?.began(toDoc(downX, downY))
        invalidate()
    }
    private fun measure(e: MotionEvent, without: Int = -1) {
        val on = (0 until e.pointerCount).filter { it != without }.take(2)
        lastX = on.map(e::getX).average().toFloat()
        lastY = on.map(e::getY).average().toFloat()
        lastSpread = if (on.size < 2) 0f else hypot(e.getX(on[0]) - e.getX(on[1]), e.getY(on[0]) - e.getY(on[1]))
    }

    @SuppressLint("ClickableViewAccessibility") // dragging on a picture has no click to offer
    override fun onTouchEvent(e: MotionEvent): Boolean {
        if (model.busy) { if (mode == Mode.EDIT) model.session?.cancelled(); removeCallbacks(startEdit); mode = Mode.IGNORE; return true }
        when (e.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                downX = e.x
                downY = e.y
                travelled = 0f
                fingers = 1
                measure(e)
                if (model.session == null) mode = Mode.MOVE else { mode = Mode.WAITING; postDelayed(startEdit, 90) }
            }
            MotionEvent.ACTION_POINTER_DOWN -> {
                fingers = max(fingers, e.pointerCount)
                if (mode == Mode.EDIT && e.eventTime - e.downTime < 350) { model.session?.cancelled(); mode = Mode.MOVE }
                if (mode == Mode.WAITING) { removeCallbacks(startEdit); mode = Mode.MOVE }
                measure(e)
            }
            MotionEvent.ACTION_MOVE -> when (mode) {
                Mode.MOVE -> {
                    val x = lastX
                    val y = lastY
                    val s = lastSpread
                    measure(e)
                    travelled += hypot(lastX - x, lastY - y) + abs(lastSpread - s)
                    // a tap wobbles a little; that shouldn't move a fitted picture
                    if (travelled > 8 * density) zoomBy(if (s > 20 && lastSpread > 20) lastSpread / s else 1f, x, y, lastX - x, lastY - y)
                }
                Mode.WAITING -> if (hypot(e.x - downX, e.y - downY) > 10 * density) { beginEdit(); model.session?.moved(toDoc(e.x, e.y)) }
                Mode.EDIT -> { model.session?.moved(toDoc(e.x, e.y)); invalidate() }
                else -> {}
            }
            MotionEvent.ACTION_POINTER_UP -> {
                if (mode == Mode.EDIT && e.actionIndex == 0) { model.session?.ended(); mode = Mode.IGNORE }
                measure(e, e.actionIndex)
            }
            MotionEvent.ACTION_UP -> {
                if (mode == Mode.WAITING) beginEdit()
                if (mode == Mode.EDIT) model.session?.ended()
                if (mode == Mode.MOVE && travelled < 14 * density && e.eventTime - e.downTime < 350 && model.session == null) { if (fingers == 2) model.undo() else if (fingers == 3) model.redo() }
                mode = Mode.IDLE
                invalidate()
            }
            MotionEvent.ACTION_CANCEL -> { removeCallbacks(startEdit); if (mode == Mode.EDIT) model.session?.cancelled(); mode = Mode.IDLE; invalidate() }
        }
        return true
    }
    /** Mouse wheels and trackpads: scrolling moves the picture, with Ctrl it zooms. */
    override fun onGenericMotionEvent(e: MotionEvent): Boolean {
        if (e.actionMasked != MotionEvent.ACTION_SCROLL || !e.isFromSource(InputDevice.SOURCE_CLASS_POINTER)) return super.onGenericMotionEvent(e)
        val v = e.getAxisValue(MotionEvent.AXIS_VSCROLL)
        if (e.metaState and android.view.KeyEvent.META_CTRL_ON != 0) zoomBy(if (v > 0) 1.15f else 1 / 1.15f, e.x, e.y)
        else place(zoom, ox - e.getAxisValue(MotionEvent.AXIS_HSCROLL) * 48 * density, oy + v * 48 * density)
        return true
    }
}
