package dev.hamzawi.halftone.core

import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

class PresetTest {
    private val all = PresetGroup.builtIn.flatMap { it.presets }
    /** A photo with many tones, and a half-transparent layer on it. */
    private fun sample(): Doc {
        val d = Doc(120, 90, "Test")
        val a = Bitmap(120, 90)
        for (y in 0 until 90) for (x in 0 until 120) a[x, y] = rgba(x * 2, y * 2, x * y % 256, 255)
        d.layers = listOf(Layer(LayerKind.RASTER, "Background", a), Layer(LayerKind.RASTER, "Dot", Bitmap(30, 20, RGB(200, 40, 60), 0.8), 40, 30))
        d.activeId = d.layers[1].id
        return d
    }
    private fun same(a: Bitmap, b: Bitmap) = a.w == b.w && a.h == b.h && (0 until a.h).all { y -> (0 until a.w).all { x -> a[x, y] == b[x, y] } }

    @Test fun builtInPresets() {
        assertEquals(6, PresetGroup.builtIn.size)
        assertTrue(all.size >= 30)
        assertEquals(all.size, all.map { it.id }.toSet().size)
        assertEquals(all.size, all.map { it.name }.toSet().size)
        val photo = sample().composite()
        for (p in all) {
            for ((a) in p.steps) for (d in a.type.params) assertTrue(a[d.key] in d.min..d.max, "${p.name} ${d.label}")
            assertTrue(same(photo, p.applied(photo, 0.0)), "${p.name} at 0% changes nothing")
            assertFalse(same(photo, p.applied(photo)), p.name)
            // brighter stays brighter at full strength
            for (s in p.steps) for (c in s.scaled(2.0).adjust.curves.values) curveLut(c).let { assertEquals(it.sorted(), it.toList(), p.name) }
        }
        val out = ByteArrayOutputStream()
        PresetGroup.encode(PresetGroup.builtIn, out)
        assertEquals(PresetGroup.builtIn, PresetGroup.decode(ByteArrayInputStream(out.toByteArray())))
    }

    @Test fun usingPresets() {
        val d = sample()
        val plain = d.composite()
        val before = d.capture()
        val active = d.activeId
        val a = all.first()
        val b = all.last()
        d.use(a)
        assertTrue(same(d.composite(), a.applied(plain)), "layers and thumbnails agree")
        assertTrue(same(plain, d.reducedWithoutPreset(0)))
        val kept = d.presetLayers.map { it.id }
        d.use(a, 0.5)
        assertEquals(kept, d.presetLayers.map { it.id })
        assertEquals(PresetMark(a.id, 0.5), d.presetMark)
        d.use(b)
        assertEquals(2 + b.steps.size, d.layers.size, "a preset replaces the last one")
        assertEquals(active, d.activeId)
        d.commit("Preset", before)
        // it can be changed after the project is opened again
        val file = ByteArrayOutputStream().also { Project.encode(Project.snapshot(d), it, RawCodec) }.toByteArray()
        val e = Project.decode(ByteArrayInputStream(file), RawCodec)
        assertEquals(PresetMark(b.id, 1.0), e.presetMark)
        assertTrue(same(d.composite(), e.composite()))
        e.use(null)
        assertTrue(same(plain, e.composite()))
        assertNull(e.presetMark)
        d.history.undo()
        assertTrue(same(plain, d.composite()))
        assertNull(d.presetMark)
        d.history.redo()
        assertEquals(b.id, d.presetMark?.id)
    }

    @Test fun selectionLimitsPresets() {
        val d = sample()
        val plain = d.composite()
        d.select(Mask(120, 90).also { it.paste(Mask(60, 90, 255), 0, 0) }, "Select")
        d.use(all.first())
        d.select(null, "Deselect")
        d.use(all.last()) // the next preset keeps to the same area
        val out = d.composite()
        val outside = IntRect(60, 0, 60, 90)
        assertTrue(same(plain.crop(outside), out.crop(outside)))
        assertFalse(same(plain, out))
    }

    @Test fun savingSettings() {
        val d = sample()
        val l = Layer(LayerKind.ADJUSTMENT, "Exposure").also { it.adjust = Adjustment(AdjustType.EXPOSURE, "exposure" to 0.7); it.opacity = 0.6 }
        val clipped = Layer(LayerKind.ADJUSTMENT, "Clipped").also { it.adjust = Adjustment(AdjustType.INVERT); it.clip = true }
        d.layers = listOf(d.layers[0], l, d.layers[1], clipped)
        assertEquals(listOf(l), d.presetSources)
        val look = d.composite()
        val p = d.makePreset("Mine", d.presetSources)
        assertEquals(PresetMark(p.id, 1.0), d.presetMark)
        d.use(p)
        assertTrue(same(look, d.composite()), "choosing it again doesn't add it twice")
        d.use(p, 0.0)
        assertFalse(same(look, d.composite()))
    }
}
