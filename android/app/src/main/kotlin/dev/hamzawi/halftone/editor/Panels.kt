package dev.hamzawi.halftone.editor

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.drag
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import dev.hamzawi.halftone.R
import dev.hamzawi.halftone.Symbol
import dev.hamzawi.halftone.SymbolButton
import dev.hamzawi.halftone.ValueSlider
import dev.hamzawi.halftone.core.AdjustType
import dev.hamzawi.halftone.core.Adjustment
import dev.hamzawi.halftone.core.CurvePoint
import dev.hamzawi.halftone.core.ParamDef
import dev.hamzawi.halftone.core.curveLut
import kotlin.math.abs
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.roundToInt
import kotlin.math.sqrt

/** The controls of the edit in progress, or the layers. */
@Composable
fun Panels(m: EditorModel, limit: Dp) {
    val s = m.session ?: return LayersPanel(m, limit)
    Column(Modifier.heightIn(max = limit).verticalScroll(rememberScrollState()).padding(16.dp, 12.dp)) {
        when (s) {
            is AdjustSession -> AdjustPanel(s)
            is FilterSession -> Params(s.type.params, { s.params[it] ?: 0.0 }) { k, v -> s.params += k to v }
            is CropSession -> CropPanel(s)
        }
    }
}

@Composable
private fun Params(params: Array<out ParamDef>, value: (String) -> Double, change: (String, Double) -> Unit) {
    for (p in params) if (p.isToggle) Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Text(p.label, Modifier.weight(1f), style = MaterialTheme.typography.labelLarge)
        Switch(value(p.key) >= 0.5, { change(p.key, if (it) 1.0 else 0.0) }, Modifier.semantics { contentDescription = p.label })
    } else ValueSlider(p.label, value(p.key), p.min..p.max, step = p.step, reset = p.def) { change(p.key, it) }
}

@Composable
private fun ColumnScope.AdjustPanel(s: AdjustSession) {
    if (s.adjust.type == AdjustType.CURVES) CurveEditor(s) else {
        if (s.adjust.type == AdjustType.LEVELS) Canvas(Modifier.fillMaxWidth().height(48.dp)) { histogram(s.bins, Color.Gray) }
        Params(s.adjust.type.params, { s.adjust[it] }) { k, v -> s.adjust = s.adjust.with(k, v) }
    }
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        FilterChip(s.clip, { s.clip = !s.clip }, { Text("Layer Below Only") })
        Spacer(Modifier.weight(1f))
        TextButton({ s.adjust = Adjustment(s.adjust.type) }) { Text("Reset") }
    }
}

private fun DrawScope.histogram(bins: IntArray, color: Color) {
    val top = max(1, bins.max()).toFloat()
    val w = size.width / 256
    bins.forEachIndexed { i, n -> if (n > 0) { val h = sqrt(n / top) * size.height; drawRect(color, Offset(i * w, size.height - h), Size(w + 0.5f, h)) } }
}

private val channels = listOf("rgb" to "RGB", "r" to "Red", "g" to "Green", "b" to "Blue")

/** Drag points to shape the curve; tap to add one; drag one off the graph to remove it. */
@Composable
private fun CurveEditor(s: AdjustSession) {
    SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth()) {
        channels.forEachIndexed { i, (id, label) -> SegmentedButton(s.channel == id, { s.channel = id }, SegmentedButtonDefaults.itemShape(i, channels.size), icon = {}) { Text(label) } }
    }
    val points = s.adjust.curves[s.channel] ?: Adjustment.IDENTITY
    val accent = MaterialTheme.colorScheme.primary
    var active by remember { mutableStateOf<Int?>(null) }
    val color = when (s.channel) { "r" -> Color(0xFFFF6B6B); "g" -> Color(0xFF6BDB7A); "b" -> Color(0xFF6BA8FF); else -> Color.White }
    Canvas(
        Modifier.fillMaxWidth().padding(vertical = 8.dp).height(180.dp).testTag("curve").semantics { contentDescription = "Curve" }.pointerInput(s) {
            fun at(o: Offset) = CurvePoint((o.x / size.width * 255.0).coerceIn(0.0, 255.0), (255 - o.y / size.height * 255.0).coerceIn(0.0, 255.0))
            awaitEachGesture {
                val down = awaitFirstDown()
                down.consume()
                val p = (s.adjust.curves[s.channel] ?: Adjustment.IDENTITY).toMutableList()
                val q = at(down.position)
                val near = p.indices.minBy { abs(p[it].x - q.x) }
                val far = hypot((p[near].x - q.x) / 255 * size.width, (p[near].y - q.y) / 255 * size.height)
                var i = near
                if (far > 28.dp.toPx()) {
                    if (p.size >= 16 || p.any { abs(it.x - q.x) < 1 }) return@awaitEachGesture
                    p += q
                    p.sortBy { it.x }
                    i = p.indexOf(q)
                    s.adjust = s.adjust.withCurve(s.channel, p.toList())
                }
                active = i
                val slack = 32.dp.toPx()
                drag(down.id) { c ->
                    c.consume()
                    if (active == null) return@drag
                    if ((c.position.y < -slack || c.position.y > size.height + slack) && i in 1 until p.size - 1) { p.removeAt(i); active = null } else {
                        val lo = if (i > 0) p[i - 1].x + 1 else 0.0
                        val hi = if (i < p.size - 1) p[i + 1].x - 1 else 255.0
                        val v = at(c.position)
                        p[i] = CurvePoint(v.x.coerceIn(lo, max(lo, hi)), v.y)
                    }
                    s.adjust = s.adjust.withCurve(s.channel, p.toList())
                }
                active = null
            }
        },
    ) {
        drawRect(Color.Black.copy(alpha = 0.35f))
        histogram(s.bins, Color.Gray.copy(alpha = 0.5f))
        for (i in 1..3) {
            drawLine(Color.White.copy(alpha = 0.12f), Offset(size.width * i / 4, 0f), Offset(size.width * i / 4, size.height))
            drawLine(Color.White.copy(alpha = 0.12f), Offset(0f, size.height * i / 4), Offset(size.width, size.height * i / 4))
        }
        fun spot(x: Double, y: Double) = Offset((x / 255 * size.width).toFloat(), (size.height - y / 255 * size.height).toFloat())
        val line = Path()
        curveLut(points).forEachIndexed { x, y -> val o = spot(x.toDouble(), y.toDouble()); if (x == 0) line.moveTo(o.x, o.y) else line.lineTo(o.x, o.y) }
        drawPath(line, color, style = Stroke(2.dp.toPx()))
        points.forEachIndexed { i, p -> drawCircle(if (i == active) accent else Color.White, 7.dp.toPx(), spot(p.x, p.y)) }
    }
}

@Composable
private fun CropPanel(s: CropSession) {
    var menu by remember { mutableStateOf(false) }
    ValueSlider("Straighten", s.angle.toDouble(), -45.0..45.0, step = 0.1, unit = "°", reset = 0.0) { s.angle = it.toFloat() }
    Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(4.dp), Alignment.CenterVertically) {
        Box {
            FilterChip(s.aspect != CropSession.Aspect.FREE, { menu = true }, { Text(s.aspect.label) }, leadingIcon = { Symbol(R.drawable.ic_aspect) })
            DropdownMenu(menu, { menu = false }) { for (a in CropSession.Aspect.entries) DropdownMenuItem({ Text(a.label) }, { menu = false; s.aspect = a }, trailingIcon = { if (a == s.aspect) Symbol(R.drawable.ic_check) }) }
        }
        Text("${s.rect.width().roundToInt()} × ${s.rect.height().roundToInt()}", Modifier.weight(1f).padding(start = 8.dp), style = MaterialTheme.typography.bodySmall)
        SymbolButton(R.drawable.ic_rotate_left, "Rotate Left", onClick = s::rotateLeft)
        SymbolButton(R.drawable.ic_flip, "Flip Horizontal", onClick = s::flip)
    }
}
