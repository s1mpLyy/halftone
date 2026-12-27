package dev.hamzawi.halftone.core

import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.nio.file.Files
import kotlin.math.abs
import kotlin.random.Random
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class EngineTest {
    /** A picture with tones, and a half-transparent layer. */
    private fun sample(w: Int = 120, h: Int = 90): Doc {
        val d = Doc(w, h, "Test")
        val a = Bitmap(w, h)
        for (y in 0 until h) for (x in 0 until w) a[x, y] = rgba(x * 255 / w, y * 255 / h, x * y % 256, 255)
        d.layers = listOf(Layer(LayerKind.RASTER, "Background", a), Layer(LayerKind.RASTER, "Dot", Bitmap(30, 20, RGB(200, 40, 60), 0.8), 40, 30))
        d.activeId = d.layers[1].id
        return d
    }
    private fun rect(d: Doc, r: IntRect) = Mask(d.w, d.h).also { it.paste(Mask(r.w, r.h, 255), r.x, r.y) }
    private fun save(d: Doc, cache: Project.Cache? = null) = ByteArrayOutputStream().also { Project.encode(Project.snapshot(d, cache), it, RawCodec, cache) }.toByteArray()
    private fun open(b: ByteArray) = Project.decode(ByteArrayInputStream(b), RawCodec)
    private fun BufferStroke.line() { for (i in 0..10) add(StrokePoint(30.0 + i * 5, 40.0)) }

    /** Sliders stop at zero, and still reach both ends and everything else. */
    @Test fun slidersSnapToZero() {
        for ((range, curved) in listOf(-100.0..100.0 to false, -200.0..300.0 to false, -0.5..0.5 to false, 0.0..100.0 to false, 0.0..500.0 to true, 1.0..200.0 to true, 0.1..9.99 to false)) {
            val t = SliderTrack(range, curved)
            assertEquals(range.start, t.value(0.0))
            assertEquals(range.endInclusive, t.value(1.0))
            val all = (0..1000).map { t.value(it / 1000.0) }
            assertEquals(all.sorted(), all)
            for (i in 0..1000) { val v = range.start + (range.endInclusive - range.start) * i / 1000; assertEquals(v, t.value(t.place(v)), 1e-9, "$range") }
            if (range.start >= 0) continue
            val zero = t.place(0.0)
            for (d in listOf(-0.029, -0.01, 0.0, 0.01, 0.029)) assertEquals(0.0, t.value(zero + d), "$range $d")
            assertTrue(t.value(zero + 0.04) > 0)
        }
        assertEquals(0.5, SliderTrack(-100.0..100.0).place(0.0))
        assertEquals(0.5, SliderTrack(0.0..1.0).value(0.5))
    }

    /** The screen is drawn from halved layers. That must look like the whole picture made smaller, also right after an edit in place. */
    @Test fun reducedDrawingMatches() {
        val d = Doc(403, 301, "Test")
        val a = Bitmap(d.w, d.h)
        for (y in 0 until d.h) for (x in 0 until d.w) a[x, y] = rgba(x * 255 / d.w, y * 255 / d.h, (x + y) * 255 / (d.w + d.h), 255)
        val spot = Layer(LayerKind.RASTER, "Dot", Bitmap(130, 90, RGB(200, 40, 60), 0.8), -11, 57)
        spot.styles = LayerStyles(dropShadow = LayerStyles.Shadow(enabled = true))
        spot.blend = BlendMode.MULTIPLY
        d.layers = listOf(Layer(LayerKind.RASTER, "Background", a), spot)
        d.activeId = spot.id
        d.select(rect(d, IntRect(33, 40, 201, 180)), "Select")
        d.newAdjustmentLayer(AdjustType.LEVELS)
        d.active!!.adjust = Adjustment(AdjustType.LEVELS, "gamma" to 1.6)
        fun check(level: Int, what: String) {
            var full = d.composite()
            repeat(level) { full = halved(full) }
            val b = d.reducedBounds(level)
            assertEquals(full.w to full.h, b.w to b.h)
            val out = Bitmap(b.w, b.h)
            // in two parts, like tiles
            for (x in listOf(0, 40)) { val part = Bitmap(if (x == 0) 40 else b.w - 40, b.h); d.renderReduced(part, x, 0, level); out.paste(part, x, 0) }
            val off = difference(full, out)
            assertTrue(off.mean < 1.0, "$what at level $level: ${off.mean}") // hard edges between pixels differ a little
        }
        for (level in 0..2) check(level, "layers")
        d.activeId = d.layers[0].id
        d.fill(RGB(10, 200, 90), 0.5)
        check(2, "after a fill")
        d.history.undo()
        check(2, "after undo")
    }

    /** Every command must be undone and redone exactly. */
    @Test fun commandsUndoExactly() {
        fun transform(change: TransformSession.() -> Unit): (Doc) -> Unit = { TransformSession(it).apply(change).commit() }
        val steps = listOf<Pair<String, (Doc) -> Unit>>(
            "resize image" to { it.resizeImage(60, 45) }, "resize canvas" to { it.resizeCanvas(200, 100) }, "crop" to { it.crop(IntRect(10, 10, 50, 40)) }, "crop and straighten" to { it.crop(IntRect(10, 10, 50, 40), 5.0) },
            "rotate 90" to { it.rotate(90.0) }, "rotate 12" to { it.rotate(12.0) }, "flip" to { it.flip(true) }, "straighten" to { it.straighten(3.0) },
            "crop to selection" to { it.cropToSelection() }, "new layer" to { it.newLayer() }, "group" to { it.groupActive() }, "adjustment" to { it.newAdjustmentLayer(AdjustType.LEVELS) },
            "duplicate" to { it.duplicateActive() }, "delete" to { it.deleteActive() }, "via copy" to { it.layerViaCopy(false) }, "via cut" to { it.layerViaCopy(true) },
            "arrange" to { it.arrange(Arrange.BACK) }, "mask" to { it.addMask() }, "merge down" to { it.mergeDown() }, "merge visible" to { it.mergeVisible() }, "flatten" to { it.flatten() },
            "fill" to { it.fill(RGB(1, 2, 3), 0.5) }, "clear" to { it.clearPixels() }, "bucket" to { it.bucket(50, 40, RGB(0, 255, 0), 32.0, contiguous = true, allLayers = false, opacity = 1.0) },
            "stroke" to { it.strokeSelection(RGB.BLACK, 3.0, LayerStyles.Stroke.Position.CENTER) },
            "filter" to { it.applyToPixels("Blur", filtered(it.active!!.bitmap!!, FilterType.GAUSSIAN_BLUR, mapOf("radius" to 2.0))) },
            "invert selection" to { it.select(Select.invert(it.selection!!), "Inverse") }, "shift" to { d -> d.transact("Move") { d.shift(d.active!!, 5, 7) } },
            "transform" to transform { box = box.copy(angle = 30.0, w = box.w * 1.4) },
            "perspective" to transform { changeMode(TransformSession.Mode.PERSPECTIVE); quad = quad.mapIndexed { i, p -> if (i == 0) p - Pt(10.0, 0.0) else p } },
            "warp" to transform { changeMode(TransformSession.Mode.WARP); warp = warp.mapIndexed { i, p -> if (i == 5) p + Pt(0.0, 8.0) else p } },
        )
        for ((name, run) in steps) {
            val d = sample()
            d.select(rect(d, IntRect(20, 20, 50, 40)), "Select")
            val before = d.composite()
            run(d)
            val after = d.composite()
            assertTrue(d.history.canUndo && d.history.undoLabel != "Select", name)
            while (d.history.canUndo && d.history.undoLabel != "Select") d.history.undo()
            assertEquals(before.w to before.h, d.w to d.h, name)
            assertTrue(d.composite().samePixels(before), "$name: undo")
            while (d.history.canRedo) d.history.redo()
            assertTrue(d.composite().samePixels(after), "$name: redo")
        }
    }

    /** Parts of the picture drawn one at a time must equal the picture drawn at once. */
    @Test fun regionsMatchFullRender() {
        val d = sample(600, 500)
        d.newAdjustmentLayer(AdjustType.HUE_SATURATION)
        val s = LayerStyles()
        d.transact("Styles") {
            d.layers[1].styles = s.copy(dropShadow = s.dropShadow.copy(enabled = true), stroke = s.stroke.copy(enabled = true))
            d.layers[2].adjust = d.layers[2].adjust!!.with("hue", 70.0)
        }
        val out = Bitmap(d.w, d.h, RGB(9, 99, 199))
        for (y in 0 until d.h step 97) for (x in 0 until d.w step 97) d.render(out, IntRect(x, y, 97, 97))
        assertTrue(d.composite().samePixels(out))
    }

    @Test fun brushes() {
        val set = BrushSettings(size = 12.0, hardness = 1.0, pressure = false)
        val d = sample()
        val before = d.composite()
        val blue = BufferStroke.Paint.Color(RGB(0, 0, 255))
        fun stroke(paint: BufferStroke.Paint, op: LiveEdit.Op) = BufferStroke(d, d.active!!, Doc.Target.PIXELS, set, paint, op).also { it.line() }
        val s = stroke(blue, LiveEdit.Op.PAINT)
        val live = d.composite(RenderOptions(live = s.live))
        s.commit(d, "Brush")
        assertTrue(difference(live, d.composite()).max <= 1, "the stroke must not change when it is finished")
        assertEquals(255, d.composite().color(50, 40) ushr 16 and 255)
        d.history.undo()
        assertTrue(d.composite().samePixels(before))

        stroke(blue, LiveEdit.Op.ERASE).commit(d, "Eraser")
        assertEquals(0, d.active!!.bitmap!!.color(50 - d.active!!.x, 40 - d.active!!.y) ushr 24)
        d.history.undo()
        assertTrue(d.composite().samePixels(before))

        d.select(rect(d, IntRect(0, 0, 50, 90)), "Select")
        stroke(blue, LiveEdit.Op.PAINT).commit(d, "Brush")
        assertEquals(255, d.composite().color(40, 40) ushr 16 and 255)
        assertEquals(before.color(60, 40), d.composite().color(60, 40), "paint stays inside the selection")
    }

    @Test fun directBrushes() {
        for (e in DirectStroke.Effect.entries) {
            val d = sample()
            d.activeId = d.layers[0].id
            val before = d.composite()
            val s = DirectStroke(d, d.active!!, e, BrushSettings(size = 20.0), 0.6)
            for (i in 0 until 10) s.add(StrokePoint(20.0 + i * 6, 60.0))
            s.commit("Tool")
            assertFalse(d.composite().samePixels(before), "$e")
            d.history.undo()
            assertTrue(d.composite().samePixels(before), "$e")
        }
    }

    /** The spot healing brush removes a dark blemish from a smooth area. */
    @Test fun spotHeal() {
        val d = Doc(100, 100)
        val b = Bitmap(100, 100, RGB(180, 150, 120))
        b.paste(Bitmap(8, 8, RGB.BLACK), 46, 46)
        d.layers = listOf(Layer(LayerKind.RASTER, "Photo", b))
        d.activeId = d.layers[0].id
        val s = BufferStroke(d, d.active!!, Doc.Target.PIXELS, BrushSettings(size = 18.0, hardness = 1.0), BufferStroke.Paint.Color(RGB.BLACK), LiveEdit.Op.PAINT)
        s.add(StrokePoint(50.0, 50.0))
        s.add(StrokePoint(51.0, 50.0))
        s.commitHeal(d, "Spot Healing", spot = true)
        val c = d.composite().color(50, 50)
        assertTrue(abs((c and 255) - 180) + abs((c ushr 8 and 255) - 150) + abs((c ushr 16 and 255) - 120) < 12)
    }

    @Test fun selections() {
        val d = sample()
        val m = rect(d, IntRect(20, 20, 20, 20))
        assertEquals(IntRect(16, 16, 28, 28), Select.grow(m, 4.0).alphaBounds(127))
        assertEquals(IntRect(24, 24, 12, 12), Select.shrink(m, 4.0).alphaBounds(127))
        assertEquals(IntRect(30, 30, 10, 10), Select.combine(m, rect(d, IntRect(30, 30, 20, 20)), SelectionMode.INTERSECT)?.alphaBounds())
        assertNull(Select.combine(m, rect(d, IntRect(0, 0, 90, 90)), SelectionMode.SUBTRACT))
        assertEquals(4 * 4, Select.outline(m).size) // four lines
        val b = Bitmap(40, 40, RGB.WHITE)
        b.paste(Bitmap(10, 10, RGB.BLACK), 5, 5)
        b.paste(Bitmap(10, 10, RGB.BLACK), 25, 25)
        assertEquals(IntRect(5, 5, 10, 10), Select.wand(b, 8, 8, 10.0, contiguous = true, smooth = false).alphaBounds())
        assertEquals(IntRect(5, 5, 30, 30), Select.wand(b, 8, 8, 10.0, contiguous = false, smooth = false).alphaBounds())
    }

    @Test fun liquify() {
        val b = sample().layers[0].bitmap!!
        val f = LiquifyField.of(b.w, b.h)
        assertTrue(f.applyTo(b).samePixels(b))
        f.stamp(LiquifyField.Tool.PUSH, 60.0, 45.0, 10.0, 0.0, 40.0, 1.0)
        assertFalse(f.isIdentity)
        assertFalse(f.applyTo(b).samePixels(b))
    }

    @Test fun historyLimits() {
        val d = sample()
        repeat(100) { d.newLayer() }
        assertEquals(History.MAX_STEPS, d.history.labels.size)
    }

    /** Random edits: undoing everything gives back the start, redoing gives back the end. */
    @Test fun randomEdits() {
        val folder = Files.createTempDirectory("halftone").toFile()
        for (seed in 1..12) {
            val r = Random(seed)
            val d = sample()
            val start = d.composite()
            val cache = Project.Cache(folder)
            repeat(40) { step ->
                d.all.randomOrNull(r)?.let { d.activeId = it.id; d.editMask = it.mask != null && r.nextBoolean() }
                val l = d.active
                val box = IntRect(r.nextInt(d.w), r.nextInt(d.h), r.nextInt(1, 61), r.nextInt(1, 61))
                when (r.nextInt(18)) {
                    0 -> d.select(rect(d, box), "Select")
                    1 -> d.select(null, "Deselect")
                    2 -> d.fill(RGB(r.nextInt(256), 90, 40), 0.7)
                    3 -> d.addMask(hideAll = r.nextBoolean())
                    4 -> d.newLayer()
                    5 -> d.groupActive()
                    6 -> d.newAdjustmentLayer(AdjustType.entries.random(r))
                    7 -> d.duplicateActive()
                    8 -> d.arrange(Arrange.BACK)
                    9 -> try { d.mergeDown() } catch (_: EditError) { }
                    10 -> try { d.rotate(90.0) } catch (_: EditError) { }
                    11 -> d.clearPixels()
                    12 -> if (d.paintProblem() == null) {
                        val s = BufferStroke(d, l!!, d.target, BrushSettings(size = 14.0), BufferStroke.Paint.Color(RGB.WHITE), if (r.nextBoolean()) LiveEdit.Op.PAINT else LiveEdit.Op.ERASE)
                        for (i in 0 until 8) s.add(StrokePoint(box.x + i * 6.0, box.y + i * 3.0))
                        s.commit(d, "Brush")
                    }
                    13 -> if (l != null) d.set("Blend", l) { it.copy(blend = BlendMode.entries.random(r), clip = r.nextBoolean()) }
                    14 -> if (l != null && l.kind != LayerKind.ADJUSTMENT) { val s = LayerStyles(); d.set("Styles", l) { it.copy(styles = s.copy(dropShadow = s.dropShadow.copy(enabled = true), bevel = s.bevel.copy(enabled = true))) } }
                    15 -> d.ungroup()
                    16 -> try { d.layerViaCopy(cut = true) } catch (_: EditError) { }
                    else -> if (d.layers.size > 2) d.deleteActive()
                }
                if (step % 10 == 9) assertTrue(save(d, cache).contentEquals(save(d)), "seed $seed: saving with a cache must give the same file")
            }
            val end = d.composite()
            val n = d.history.index
            d.history.jump(0)
            if (n < History.MAX_STEPS) assertTrue(d.composite().samePixels(start), "seed $seed: undo")
            d.history.jump(n)
            assertTrue(d.composite().samePixels(end), "seed $seed: redo")
            assertTrue(difference(open(save(d)).composite(), end).max <= 1, "seed $seed: project")
            cache.clear()
        }
        assertEquals(0, folder.list()!!.size, "a cleared cache leaves no files behind")
        folder.delete()
    }

    @Test fun psdRoundTrip() {
        val d = sample()
        d.guidesV = listOf(33.5)
        d.addMask()
        d.active!!.mask!!.paste(Mask(10, 10), 45, 35)
        d.groupActive()
        for (t in AdjustType.entries) if (t != AdjustType.BLACK_WHITE) d.layers += Layer(LayerKind.ADJUSTMENT, t.label).also {
            it.adjust = when (t) {
                AdjustType.CURVES -> Adjustment(t).withCurve("r", listOf(CurvePoint(0.0, 10.0), CurvePoint(120.0, 90.0), CurvePoint(255.0, 250.0)))
                AdjustType.HUE_SATURATION -> Adjustment(t, "hue" to -40.0)
                AdjustType.COLOR_BALANCE -> Adjustment(t, "mCR" to 25.0, "hYB" to -30.0)
                else -> Adjustment(t)
            }
        }
        val s = LayerStyles()
        d.layers[1].children[0].styles = LayerStyles(
            dropShadow = s.dropShadow.copy(enabled = true), innerShadow = s.innerShadow.copy(enabled = true), stroke = s.stroke.copy(enabled = true, position = LayerStyles.Stroke.Position.CENTER),
            outerGlow = s.outerGlow.copy(enabled = true), innerGlow = s.innerGlow.copy(enabled = true), bevel = s.bevel.copy(enabled = true), colorOverlay = s.colorOverlay.copy(enabled = true), satin = s.satin.copy(enabled = true),
            gradientOverlay = s.gradientOverlay.copy(enabled = true, style = GradientStyle.DIAMOND, stops = listOf(GradientStop(0.0, "#ff0000"), GradientStop(0.25, "#00ff00", 0.5), GradientStop(1.0, "#0000ff"))),
        )
        d.layers[1].blend = BlendMode.LUMINOSITY
        d.layers[1].name = "Ünïcode ☀️"
        d.layers[2].visible = false
        d.layers[3].opacity = 0.4
        val out = ByteArrayOutputStream()
        assertEquals(emptyList(), PSD.write(d, out))
        val file = out.toByteArray()
        System.getenv("PSD_OUT")?.let { java.io.File(it).writeBytes(file) }
        val r = PSD.read(ByteBuffer.wrap(file), "x")
        assertEquals(emptyList(), r.warnings)
        assertEquals(listOf(33.5), r.doc.guidesV)
        assertEquals(d.all.size, r.doc.all.size)
        r.doc.all.zip(d.all).forEach { (a, b) -> assertSame(a, b) }
        assertTrue(difference(r.doc.composite(), d.composite()).mean <= 0.5)
        // damaged files must give a clear error, and nothing else
        val g = Random(7)
        repeat(300) {
            val bad = file.copyOf()
            repeat(4) { bad[g.nextInt(4, bad.size)] = g.nextInt().toByte() }
            for (b in listOf(ByteBuffer.wrap(bad), ByteBuffer.wrap(file, 0, g.nextInt(file.size)))) try { PSD.read(b, "bad") } catch (_: EditError) { }
        }
    }

    /** Text and shapes are drawn by the app; the engine keeps their settings and asks for them to be drawn. */
    @Test fun textAndShapes() {
        val d = sample()
        d.layers += Layer(LayerKind.TEXT, "Title", Bitmap(5, 5, RGB.WHITE), 3, 4).also { it.text = TextData(text = "Hi \"there\"\n/☀️\u0001", size = 31.5, align = TextData.Align.CENTER) }
        d.layers += Layer(LayerKind.SHAPE, "Path").also { it.shape = ShapeData(ShapeData.Kind.PATH, points = listOf(PathPoint(1.0, 2.0), PathPoint(9.0, 8.0, 7.5, 6.0)), closed = true, fill = "#123456") }
        val p = open(save(d))
        assertEquals(d.layers[2].text, p.layers[2].text)
        assertEquals(d.layers[3].shape, p.layers[3].shape)
        assertTrue(assertNotNull(p.layers[2].bitmap).samePixels(d.layers[2].bitmap!!), "saved text is shown as it was saved")
        val out = ByteArrayOutputStream()
        assertEquals(listOf("Text and shapes are saved as pixels in PSD files"), PSD.write(d, out))
    }

    @Test fun badProjects() {
        val good = String(save(sample()))
        val bad = listOf(
            "", "{}", "[]", """{"format":"halftone","w":-1,"h":5,"layers":[]}""", """{"format":"halftone","w":1e12,"h":5,"layers":[]}""", good.dropLast(1), good.take(good.length / 2),
            good.replace("base64,", "base64,*"), good.replace("\"raster\"", "\"hologram\""), "[".repeat(100_000),
        )
        for (s in bad) assertFailsWith<EditError>(s.take(80)) { open(s.toByteArray()) }
        assertFailsWith<EditError> { Doc(10, 10).resizeImage(100_000, 10) }
    }
}
