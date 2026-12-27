package dev.hamzawi.halftone

import android.content.pm.ActivityInfo
import android.net.Uri
import android.provider.MediaStore
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.longClick
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.test.performTextReplacement
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipe
import androidx.lifecycle.ViewModelProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import dev.hamzawi.halftone.core.LayerKind
import dev.hamzawi.halftone.core.PresetMark
import dev.hamzawi.halftone.core.SliderTrack
import dev.hamzawi.halftone.core.presetMark
import dev.hamzawi.halftone.editor.AdjustSession
import dev.hamzawi.halftone.editor.CropSession
import dev.hamzawi.halftone.editor.EditorModel
import dev.hamzawi.halftone.editor.PresetSession
import dev.hamzawi.halftone.io.ExportFormat
import dev.hamzawi.halftone.io.Exporter
import dev.hamzawi.halftone.io.Importer
import dev.hamzawi.halftone.io.Limits
import java.io.File
import kotlin.math.abs
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertTrue
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.job
import kotlinx.coroutines.runBlocking
import org.junit.Rule
import org.junit.Test
import org.junit.rules.ExternalResource
import org.junit.rules.RuleChain
import org.junit.runner.RunWith

/** Uses the app like a person would and takes screenshots on the way. */
@RunWith(AndroidJUnit4::class)
class AppTest {
    private val tools = InstrumentationRegistry.getInstrumentation()
    private val context = tools.targetContext
    private val ui = createAndroidComposeRule<MainActivity>()
    /** Every test starts like a new installation. */
    private val fresh = object : ExternalResource() {
        override fun before() {
            File(context.filesDir, "projects").deleteRecursively()
            File(context.filesDir, "presets.json").delete()
            context.getSharedPreferences("settings", 0).edit().clear().commit()
        }
        /** The last test's project may still be saving. */
        override fun after() = runBlocking { for (j in (context.applicationContext as HalftoneApp).scope.coroutineContext.job.children.toList()) j.cancelAndJoin() }
    }
    @get:Rule val rules: RuleChain = RuleChain.outerRule(fresh).around(ui)

    private val app get() = ViewModelProvider(ui.activity)[AppModel::class.java]
    private val editor: EditorModel get() = assertNotNull(app.editor)
    private fun wait(what: String, f: () -> Boolean) = try { ui.waitUntil(30_000, f) } catch (e: Throwable) { throw AssertionError("Waited too long for: $what", e) }
    private fun tap(text: String) = ui.onNodeWithText(text).performClick()
    private fun press(label: String) = ui.onNodeWithContentDescription(label).performClick()
    private fun slide(label: String, to: Float) = ui.onNode(hasContentDescription(label) and SemanticsMatcher.keyIsDefined(SemanticsActions.SetProgress)).performSemanticsAction(SemanticsActions.SetProgress) { f -> assertTrue(f(to), label) }
    private fun ready() = wait("the editor") { app.editor?.let { it.canvas != null && !it.busy } == true && !app.loading }
    private fun openStarter(title: String) { ui.onNodeWithText(title).performScrollTo().performClick(); ready() }
    private fun finishEdit() { press("Done"); wait("the edit to finish") { editor.session == null && !editor.busy } }

    private fun screenshot(name: String) {
        ui.waitForIdle()
        Thread.sleep(400) // the canvas draws over a few frames
        val folder = InstrumentationRegistry.getArguments().getString("additionalTestOutputDir")?.let(::File) ?: context.getExternalFilesDir("screenshots")!!
        folder.mkdirs()
        val s = tools.uiAutomation.takeScreenshot() ?: return
        File(folder, "$name.png").outputStream().use { s.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it) }
    }

    @Test fun adjustsAndUndoes() {
        ui.onNodeWithText("Edit Your First Photo").assertIsDisplayed()
        screenshot("home-empty")
        openStarter("Make Colors Pop")
        slide("Vibrance", 1f)
        ui.runOnIdle { assertEquals(100.0, (editor.session as AdjustSession).adjust["vibrance"]) }
        screenshot("adjust")
        finishEdit()
        ui.runOnIdle { assertEquals(listOf("Background", "Vibrance"), editor.doc.layers.map { it.name }) }
        press("Undo")
        ui.runOnIdle { assertEquals(1, editor.doc.layers.size) }
        ui.onNodeWithContentDescription("Undo").assertIsNotEnabled()
        press("Redo")
        // typing an exact value, and cancelling
        press("Layers")
        tap("Edit Vibrance")
        ui.onNodeWithContentDescription("Type Saturation").performClick()
        ui.onNode(hasSetTextAction()).performTextReplacement("-40")
        tap("OK")
        ui.runOnIdle { assertEquals(-40.0, (editor.session as AdjustSession).adjust["saturation"]) }
        press("Cancel")
        ui.runOnIdle { assertEquals(0.0, editor.doc.layers[1].adjust!!["saturation"]) }
    }

    /** Trying ready-made looks, changing the strength, and saving settings for other photos. */
    @Test fun presets() {
        fun session() = editor.session as PresetSession
        fun group(name: String) { ui.onNodeWithTag("preset-groups").performScrollToNode(hasText(name)); tap(name) }
        fun choose(name: String) { ui.onNodeWithTag("presets").performScrollToNode(hasText(name)); tap(name) }
        openStarter("Make Colors Pop")
        press("Cancel")
        tap("Presets")
        wait("the small pictures") { session().thumbs.size > 30 }
        screenshot("presets")
        tap("Vivid")
        slide("Strength", 0.8f)
        ui.runOnIdle { assertEquals(1.6, editor.doc.presetMark!!.amount, 1e-3) }
        group("Film")
        choose("Faded Print")
        ui.runOnIdle { assertEquals(PresetMark("faded-print", 1.0), editor.doc.presetMark, "a new look starts at full strength") }
        screenshot("preset-film")
        finishEdit()
        // the next preset takes the place of the last one
        tap("Presets")
        ui.onNodeWithText("Faded Print").assertIsDisplayed()
        choose("Sunny Roll")
        finishEdit()
        ui.runOnIdle { assertEquals(listOf("Background", "Sunny Roll: Curves", "Sunny Roll: Vibrance"), editor.doc.layers.map { it.name }) }

        tap("Adjust")
        ui.onNodeWithText("Save as Preset").performScrollTo().performClick()
        ui.onNode(hasSetTextAction()).performTextReplacement("Cafe")
        screenshot("preset-save")
        tap("Save")
        ui.runOnIdle { assertEquals("Cafe", session().current?.name); assertEquals(3, editor.doc.layers.size) }
        wait("the small picture") { session().current!!.id in session().thumbs }
        screenshot("preset-yours")
        finishEdit()
        press("Back")
        wait("the home page") { app.editor == null && !app.loading }

        // on another photo, after closing the first one
        openStarter("Crop and Straighten")
        press("Cancel")
        tap("Presets")
        group("Yours")
        choose("Cafe")
        ui.runOnIdle { assertEquals(listOf("Background", "Cafe: Curves", "Cafe: Vibrance"), editor.doc.layers.map { it.name }) }
        screenshot("preset-another-photo")
        ui.onNodeWithText("Cafe").performTouchInput { longClick() }
        tap("Delete")
        ui.runOnIdle { assertEquals(0, editor.presets.presets.size) }
        press("Cancel")
        ui.runOnIdle { assertEquals(1, editor.doc.layers.size, "cancelling leaves nothing behind") }
    }

    @Test fun curveChangesThePicture() {
        openStarter("Make Colors Pop")
        press("Cancel")
        ui.runOnIdle { assertEquals(1, editor.doc.layers.size, "cancelling leaves nothing behind") }
        tap("Adjust")
        tap("Curves")
        ui.onNodeWithTag("curve").performTouchInput { swipe(center, center.copy(y = center.y * 0.5f), 200) }
        ui.runOnIdle { val c = (editor.session as AdjustSession).adjust.curves.getValue("rgb"); assertEquals(3, c.size); assertTrue(c[1].y > c[1].x + 20) }
        screenshot("curves")
        val before = editor.doc.layers[0].bitmap!!.color(10, 10)
        finishEdit()
        val after = editor.doc.composite().color(10, 10)
        assertTrue((after and 255) > (before and 255), "lighter")
    }

    @Test fun filtersAndCrops() {
        openStarter("Try a Filter")
        slide("Cell size", 0.2f)
        wait("the preview") { editor.live?.replace != null }
        screenshot("filter")
        finishEdit()
        ui.runOnIdle { assertEquals("Mosaic", editor.doc.history.undoLabel) }
        tap("Crop")
        tap("Freeform")
        tap("Square")
        slide("Straighten", 0.6f)
        screenshot("crop")
        finishEdit()
        ui.runOnIdle { assertEquals(editor.doc.w, editor.doc.h) }
        press("Undo")
        ui.runOnIdle { assertTrue(editor.doc.w != editor.doc.h) }
    }

    /** A finger that lets go near zero leaves the slider at zero, and one that keeps going gets away from it. */
    @Test fun slidersSnapToZero() {
        openStarter("Crop and Straighten")
        val slider = ui.onNode(hasContentDescription("Straighten") and SemanticsMatcher.keyIsDefined(SemanticsActions.SetProgress))
        fun drag(from: Float, to: Float): Float {
            slider.performTouchInput { swipe(center.copy(x = width * from), center.copy(x = width * to), 1500) }
            return ui.runOnIdle { (editor.session as CropSession).angle }
        }
        // the thumb stays a little behind the finger, because a drag only starts after a short distance; without snapping this would end at about 2 degrees
        assertEquals(0f, drag(0.7f, 0.5f), "letting go near zero")
        val away = drag(0.5f, 0.75f)
        assertTrue(away > 10, "a slow drag gets away from zero: $away")
        assertEquals(0f, drag(0.75f, 0.485f), "coming back past zero")
        screenshot("snapped-to-zero")
    }

    @Test fun cropFrameFollowsTheFinger() {
        openStarter("Crop and Straighten")
        ui.waitForIdle()
        val c = editor.canvas!!
        val (w, h) = editor.doc.w to editor.doc.h
        // from the top left corner a third of the way in
        val x = (c.width - w * c.zoom) / 2
        val y = c.insets.top + (c.height - c.insets.top - c.insets.bottom - h * c.zoom) / 2
        touch(listOf(x to y), listOf(x + w * c.zoom / 3 to y + h * c.zoom / 3))
        screenshot("crop-dragged")
        finishEdit()
        ui.runOnIdle { assertTrue(abs(editor.doc.w - w * 2 / 3) < w / 20, "${editor.doc.w} of $w"); assertTrue(abs(editor.doc.h - h * 2 / 3) < h / 20, "${editor.doc.h} of $h") }
    }

    @Test fun twoFingersZoomAndUndo() {
        openStarter("Make Colors Pop")
        finishEdit()
        val c = editor.canvas!!
        val z = c.zoom
        val x = c.width / 2f
        val y = c.height / 2f
        touch(listOf(x - 100 to y, x + 100 to y), listOf(x - 300 to y, x + 300 to y))
        ui.runOnIdle { assertTrue(c.zoom > z * 2, "zoomed from $z to ${c.zoom}"); assertEquals(2, editor.doc.layers.size, "a pinch isn't a tap") }
        screenshot("zoomed")
        touch(listOf(x - 100 to y, x + 100 to y), null)
        ui.runOnIdle { assertEquals(1, editor.doc.layers.size) }
        touch(listOf(x - 100 to y, x + 100 to y, x to y + 100), null)
        ui.runOnIdle { assertEquals(2, editor.doc.layers.size) }
    }
    /** Puts fingers down on the canvas, moves them and lifts them. */
    private fun touch(from: List<Pair<Float, Float>>, to: List<Pair<Float, Float>>?) {
        val canvas = editor.canvas!!
        val start = android.os.SystemClock.uptimeMillis()
        var time = start
        val ids = Array(from.size) { i -> android.view.MotionEvent.PointerProperties().also { it.id = i; it.toolType = android.view.MotionEvent.TOOL_TYPE_FINGER } }
        fun send(action: Int, at: List<Pair<Float, Float>>, n: Int) = tools.runOnMainSync {
            val p = Array(n) { i -> android.view.MotionEvent.PointerCoords().also { it.x = at[i].first; it.y = at[i].second; it.pressure = 1f; it.size = 1f } }
            val e = android.view.MotionEvent.obtain(start, time, action, n, ids, p, 0, 0, 1f, 1f, 0, 0, android.view.InputDevice.SOURCE_TOUCHSCREEN, 0)
            canvas.dispatchTouchEvent(e)
            e.recycle()
            time += 10
        }
        val shift = android.view.MotionEvent.ACTION_POINTER_INDEX_SHIFT
        send(android.view.MotionEvent.ACTION_DOWN, from, 1)
        for (i in 1 until from.size) send(android.view.MotionEvent.ACTION_POINTER_DOWN or (i shl shift), from, i + 1)
        if (to != null) for (k in 1..10) send(android.view.MotionEvent.ACTION_MOVE, from.zip(to) { a, b -> a.first + (b.first - a.first) * k / 10 to a.second + (b.second - a.second) * k / 10 }, from.size)
        for (i in from.size - 1 downTo 1) send(android.view.MotionEvent.ACTION_POINTER_UP or (i shl shift), to ?: from, i + 1)
        send(android.view.MotionEvent.ACTION_UP, to ?: from, 1)
        ui.waitForIdle()
    }

    @Test fun panelsGoBesideThePictureInLandscape() {
        openStarter("Make Colors Pop")
        ui.runOnUiThread { ui.activity.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE }
        val c = editor.canvas!!
        wait("the turn") { c.width > c.height && c.insets.right > 0 }
        ui.onNodeWithText("Saturation").assertIsDisplayed()
        screenshot("landscape-adjust")
        ui.runOnIdle { assertTrue(c.insets.right < c.width / 2, "room for the picture"); assertEquals(c, editor.canvas) }
        finishEdit()
        press("Layers")
        ui.onNodeWithText("Vibrance").assertIsDisplayed()
        screenshot("landscape-layers")
    }

    @Test fun managesLayers() {
        openStarter("Make Colors Pop")
        finishEdit()
        press("Layers")
        screenshot("layers")
        press("Hide Vibrance")
        ui.runOnIdle { assertEquals(false, editor.doc.layers[1].visible) }
        ui.onNodeWithContentDescription("Show Vibrance").assertIsDisplayed()
        press("Add Layer")
        tap("New Layer")
        ui.runOnIdle { assertEquals("Layer 2", editor.doc.active!!.name) }
        press("More for Layer 2")
        tap("Rename")
        ui.onNode(hasSetTextAction()).performTextReplacement("Top")
        tap("Rename")
        ui.runOnIdle { assertEquals("Top", editor.doc.active!!.name) }
        // the same moves that dragging and screen readers make
        ui.runOnIdle { editor.moveRow(0, 2); assertEquals(listOf("Top", "Background", "Vibrance"), editor.doc.layers.map { it.name }) }
        ui.runOnIdle { editor.moveRow(2, 1); assertEquals(listOf("Background", "Top", "Vibrance"), editor.doc.layers.map { it.name }) }
        ui.runOnIdle { editor.doc.activeId = editor.doc.layers[1].id; editor.touch() }
        press("More for Top")
        tap("Group")
        ui.runOnIdle { assertEquals(LayerKind.GROUP, editor.doc.layers[1].kind); editor.moveRow(3, 2); assertEquals(listOf("Background", "Top"), editor.doc.layers[0].children.map { it.name }.sorted()) }
        slide("Opacity", 0.5f)
        ui.runOnIdle { assertEquals(0.5, editor.doc.active!!.opacity); assertEquals("Opacity", editor.doc.history.undoLabel) }
        ui.onNodeWithText("50%").assertIsDisplayed()
        tap("History")
        tap("Opened")
        ui.runOnIdle { assertEquals(listOf("Background"), editor.doc.layers.map { it.name }) }
    }

    @Test fun keepsProjects() {
        openStarter("Make Colors Pop")
        slide("Vibrance", SliderTrack(-100.0..100.0).place(80.0).toFloat())
        finishEdit()
        press("Back")
        wait("the home page") { app.editor == null && !app.loading }
        ui.onNodeWithText("Coffee").assertIsDisplayed()
        screenshot("home-projects")
        tap("Coffee")
        ready()
        ui.runOnIdle { assertEquals(80.0, editor.doc.layers[1].adjust!!["vibrance"]); assertEquals(false, editor.doc.history.canUndo) }
        press("Back")
        wait("the home page") { app.editor == null && !app.loading }
        press("More for Coffee")
        tap("Delete")
        ui.onAllNodesWithText("Delete").let { it[it.fetchSemanticsNodes().size - 1].performClick() }
        wait("the welcome") { ui.onAllNodesWithText("Edit Your First Photo").fetchSemanticsNodes().isNotEmpty() }
    }

    @Test fun exportsAndReopens() {
        openStarter("Go Black and White")
        finishEdit()
        press("Export")
        ui.onNodeWithText("Save to Gallery").assertIsDisplayed()
        screenshot("export")
        tap("Save to Gallery")
        wait("the export") { editor.sheet == null }
        val images = MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
        context.contentResolver.query(images, arrayOf(MediaStore.MediaColumns._ID), "${MediaStore.MediaColumns.RELATIVE_PATH} = ?", arrayOf("Pictures/Halftone/"), null)!!.use { c ->
            assertTrue(c.moveToFirst(), "saved to the gallery")
            context.contentResolver.delete(Uri.withAppendedPath(images, c.getString(0)), null, null)
        }
        val limits = Limits(context)
        for (f in ExportFormat.entries) {
            val file = File(context.cacheDir, "test.${f.ext}")
            file.outputStream().buffered().use { Exporter.write(editor.doc, f, 0.9, 1.0, it) }
            val d = Importer.document(file, "test", limits).doc
            assertEquals(editor.doc.w to editor.doc.h, d.w to d.h, f.label)
            val a = editor.doc.composite()
            val b = d.composite()
            var off = 0L
            for (y in 0 until a.h step 7) for (x in 0 until a.w step 7) off += abs((a[x, y] and 255) - (b[x, y] and 255))
            // Black & White isn't an adjustment that PSD files here keep, so only its layers are checked
            if (f != ExportFormat.PSD) assertTrue(off * 49.0 / (a.w * a.h) < 4, "${f.label}: $off") else assertEquals("Background", d.layers[0].name)
            file.delete()
        }
    }

    @Test fun saysWhenAFileCannotBeRead() {
        val f = File(context.cacheDir, "bad.jpg").also { it.writeText("not a picture") }
        ui.runOnIdle { app.open(Uri.fromFile(f)) }
        wait("the message") { app.notice != null }
        ui.onNode(hasText("can’t read this file", substring = true)).assertIsDisplayed()
        tap("OK")
        ui.runOnIdle { assertEquals(null, app.editor) }
        assertEquals(0, app.library.projects.size)
    }
}
