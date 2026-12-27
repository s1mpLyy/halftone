package dev.hamzawi.halftone.io

import androidx.core.graphics.createBitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.graphics.Typeface
import dev.hamzawi.halftone.core.Bitmap
import dev.hamzawi.halftone.core.IntRect
import dev.hamzawi.halftone.core.PlacedImage
import dev.hamzawi.halftone.core.RGB
import dev.hamzawi.halftone.core.ShapeData
import dev.hamzawi.halftone.core.TextData
import dev.hamzawi.halftone.core.VectorDrawing
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin

/** Draws text and shapes with Android's graphics. */
object Vectors : VectorDrawing {
    override fun draw(text: TextData?, shape: ShapeData?, limit: IntRect): PlacedImage {
        val pad: Double
        val r: RectF
        if (text != null) { r = box(text); pad = text.size } else if (shape != null) { r = RectF().also { path(shape).computeBounds(it, true) }; pad = shape.strokeWidth + 2 } else return PlacedImage(Bitmap(1, 1), 0, 0)
        val a = IntRect.covering(r.left - pad, r.top - pad, r.width() + 2 * pad, r.height() + 2 * pad).intersection(limit) ?: return PlacedImage(Bitmap(1, 1), 0, 0)
        val p = createBitmap(a.w, a.h)
        val c = Canvas(p)
        c.translate(-a.x.toFloat(), -a.y.toFloat())
        if (text != null) draw(text, c) else if (shape != null) draw(shape, c)
        return PlacedImage(p.toBitmap(), a.x, a.y)
    }

    private fun color(hex: String): Int = RGB.of(hex).let { Color.rgb(it.r, it.g, it.b) }

    private fun paint(t: TextData) = Paint(Paint.ANTI_ALIAS_FLAG or Paint.SUBPIXEL_TEXT_FLAG).also {
        val style = if (t.bold && t.italic) Typeface.BOLD_ITALIC else if (t.bold) Typeface.BOLD else if (t.italic) Typeface.ITALIC else Typeface.NORMAL
        it.typeface = Typeface.create(t.font, style)
        it.textSize = t.size.toFloat()
        it.letterSpacing = (t.letterSpacing / t.size).toFloat()
        it.color = color(t.color)
    }
    override fun baseline(t: TextData): Double { val m = paint(t).fontMetrics; return (t.size * t.lineHeight - (m.descent - m.ascent)) / 2 - m.ascent }

    private fun left(t: TextData, width: Double) = when (t.align) { TextData.Align.LEFT -> t.x; TextData.Align.CENTER -> t.x - width / 2; TextData.Align.RIGHT -> t.x - width }
    /** The text block in the document. */
    private fun box(t: TextData): RectF {
        val p = paint(t)
        val lines = t.text.split("\n")
        val w = max(4.0, lines.maxOf { p.measureText(it) }.toDouble())
        val x = left(t, w)
        return RectF(x.toFloat(), t.y.toFloat(), (x + w).toFloat(), (t.y + t.size * t.lineHeight * lines.size).toFloat())
    }
    private fun draw(t: TextData, c: Canvas) {
        val p = paint(t)
        val first = t.y + baseline(t)
        t.text.split("\n").forEachIndexed { i, s -> c.drawText(s, left(t, p.measureText(s).toDouble()).toFloat(), (first + i * t.size * t.lineHeight).toFloat(), p) }
    }

    private fun path(s: ShapeData): Path {
        val p = Path()
        val r = RectF(min(s.x, s.x + s.w).toFloat(), min(s.y, s.y + s.h).toFloat(), max(s.x, s.x + s.w).toFloat(), max(s.y, s.y + s.h).toFloat())
        when (s.kind) {
            ShapeData.Kind.RECT -> { val k = min(s.radius, min(abs(s.w), abs(s.h)) / 2).toFloat(); p.addRoundRect(r, k, k, Path.Direction.CW) }
            ShapeData.Kind.ELLIPSE -> p.addOval(r, Path.Direction.CW)
            ShapeData.Kind.POLYGON -> {
                val n = max(3, s.sides)
                for (i in 0 until n) {
                    val a = -PI / 2 + i * 2 * PI / n
                    val x = (s.x + s.w / 2 + cos(a) * s.w / 2).toFloat()
                    val y = (s.y + s.h / 2 + sin(a) * s.h / 2).toFloat()
                    if (i == 0) p.moveTo(x, y) else p.lineTo(x, y)
                }
                p.close()
            }
            ShapeData.Kind.LINE -> { p.moveTo(s.x.toFloat(), s.y.toFloat()); p.lineTo((s.x + s.w).toFloat(), (s.y + s.h).toFloat()) }
            ShapeData.Kind.PATH -> {
                val f = s.points.firstOrNull() ?: return p
                p.moveTo(f.x.toFloat(), f.y.toFloat())
                val ends = if (s.closed && s.points.size > 2) s.points.drop(1) + f else s.points.drop(1)
                for ((a, b) in s.points.zip(ends)) p.cubicTo(a.ox.toFloat(), a.oy.toFloat(), b.ix.toFloat(), b.iy.toFloat(), b.x.toFloat(), b.y.toFloat())
                if (ends.size == s.points.size) p.close()
            }
        }
        return p
    }
    private fun draw(s: ShapeData, c: Canvas) {
        val outline = path(s)
        val p = Paint(Paint.ANTI_ALIAS_FLAG)
        s.fill?.takeIf { s.kind != ShapeData.Kind.LINE }?.let { p.color = color(it); c.drawPath(outline, p) }
        s.stroke?.takeIf { s.strokeWidth > 0 }?.let {
            p.style = Paint.Style.STROKE
            p.color = color(it)
            p.strokeWidth = s.strokeWidth.toFloat()
            p.strokeJoin = Paint.Join.ROUND
            p.strokeCap = Paint.Cap.ROUND
            c.drawPath(outline, p)
        }
    }
}
