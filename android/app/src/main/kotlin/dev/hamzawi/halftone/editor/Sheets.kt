package dev.hamzawi.halftone.editor

import android.content.ClipData
import android.content.Context
import android.content.Intent
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.SheetValue
import androidx.compose.material3.rememberBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableDoubleStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.core.content.FileProvider
import dev.hamzawi.halftone.R
import dev.hamzawi.halftone.Symbol
import dev.hamzawi.halftone.ValueSlider
import dev.hamzawi.halftone.core.Doc
import dev.hamzawi.halftone.core.resizeImage
import dev.hamzawi.halftone.io.ExportFormat
import dev.hamzawi.halftone.io.Exporter
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.File
import kotlin.math.max
import kotlin.math.roundToInt

@Composable
fun NumberField(label: String, value: Int, modifier: Modifier = Modifier, onChange: (Int) -> Unit) = OutlinedTextField(
    if (value == 0) "" else value.toString(), { s -> onChange(s.filter(Char::isDigit).take(5).toIntOrNull() ?: 0) }, modifier,
    label = { Text(label) }, suffix = { Text("px") }, singleLine = true, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
)

@Composable
fun ImageSizeDialog(m: EditorModel) {
    val d = m.doc
    var w by remember { mutableIntStateOf(d.w) }
    var h by remember { mutableIntStateOf(d.h) }
    var linked by remember { mutableStateOf(true) }
    val problem = Doc.sizeProblem(w, h)
    fun other(v: Int, from: Int, to: Int) = if (v == 0) 0 else max(1, (v.toDouble() * to / from).roundToInt())
    AlertDialog(
        { m.sheet = null }, title = { Text("Image Size") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    NumberField("Width", w, Modifier.weight(1f)) { w = it; if (linked) h = other(it, d.w, d.h) }
                    NumberField("Height", h, Modifier.weight(1f)) { h = it; if (linked) w = other(it, d.h, d.w) }
                }
                FilterChip(linked, { linked = !linked }, { Text("Keep Proportions") })
                problem?.let { Text(it, color = MaterialTheme.colorScheme.error) }
            }
        },
        confirmButton = { TextButton({ m.sheet = null; m.run { it.resizeImage(w, h) } }, enabled = problem == null) { Text("Resize") } },
        dismissButton = { TextButton({ m.sheet = null }) { Text("Cancel") } },
    )
}

private fun share(context: Context, file: File, f: ExportFormat) {
    val u = FileProvider.getUriForFile(context, "${context.packageName}.files", file)
    val i = Intent(Intent.ACTION_SEND).setType(f.mime).putExtra(Intent.EXTRA_STREAM, u).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    i.clipData = ClipData.newRawUri(null, u) // for the preview in the share sheet
    context.startActivity(Intent.createChooser(i, null))
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ExportSheet(m: EditorModel) {
    val context = LocalContext.current
    var format by remember { mutableStateOf(ExportFormat.JPEG) }
    var quality by remember { mutableDoubleStateOf(0.9) }
    var scale by remember { mutableDoubleStateOf(1.0) }
    var notes by remember { mutableStateOf(emptyList<String>()) }
    fun run(done: String?, then: suspend (File) -> Unit) = m.export(format, quality, scale, then) { n, good ->
        notes = n
        if (good && done != null) { m.toast(done); if (n.isEmpty()) m.sheet = null }
    }
    val files = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument(format.mime)) { u -> if (u != null) run("Saved") { f -> withContext(Dispatchers.IO) { Exporter.copy(context, f, u) } } }

    ModalBottomSheet({ m.sheet = null }, sheetState = rememberBottomSheetState(SheetValue.Hidden, setOf(SheetValue.Hidden, SheetValue.Expanded))) {
        Column(Modifier.verticalScroll(rememberScrollState()).navigationBarsPadding().padding(horizontal = 24.dp).padding(bottom = 16.dp), Arrangement.spacedBy(12.dp)) {
            Text("Export", Modifier.semantics { heading() }, style = MaterialTheme.typography.titleLarge)
            SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth()) {
                ExportFormat.entries.forEachIndexed { i, f -> SegmentedButton(format == f, { format = f; notes = emptyList() }, SegmentedButtonDefaults.itemShape(i, ExportFormat.entries.size), icon = {}) { Text(f.label, maxLines = 1) } }
            }
            Text(format.detail, color = MaterialTheme.colorScheme.onSurfaceVariant)
            if (format == ExportFormat.JPEG) ValueSlider("Quality", quality, 0.1..1.0, step = 0.01, percent = true) { quality = it }
            if (!format.isLayered) {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) { for ((s, k) in listOf("Full Size" to 1.0, "Half" to 0.5, "Quarter" to 0.25)) FilterChip(scale == k, { scale = k }, { Text(s) }) }
                Text("${max(1, (m.doc.w * scale).roundToInt())} × ${max(1, (m.doc.h * scale).roundToInt())} pixels", style = MaterialTheme.typography.bodySmall)
            }
            for (n in notes) Text(n, color = MaterialTheme.colorScheme.tertiary)
            if (!format.isLayered) Button({ run("Saved to your gallery") { f -> withContext(Dispatchers.IO) { Exporter.toGallery(context, f, format) } } }, Modifier.fillMaxWidth().heightIn(min = 52.dp), enabled = !m.busy) { Text("Save to Gallery") }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                FilledTonalButton({ files.launch("${m.file.nameWithoutExtension}.${format.ext}") }, Modifier.weight(1f).heightIn(min = 52.dp), enabled = !m.busy) { Text("Save to Files") }
                FilledTonalButton({ run(null) { f -> share(context, f, format) } }, Modifier.weight(1f).heightIn(min = 52.dp), enabled = !m.busy) { Symbol(R.drawable.ic_share); Text("Share", Modifier.padding(start = 8.dp)) }
            }
        }
    }
}
