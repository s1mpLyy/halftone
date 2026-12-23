package dev.hamzawi.halftone

import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalView
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.material3.LocalContentColor
import androidx.annotation.DrawableRes
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Slider
import androidx.compose.material3.SliderState
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.core.view.HapticFeedbackConstantsCompat
import androidx.core.view.ViewCompat
import dev.hamzawi.halftone.core.SliderTrack
import kotlin.math.round

// Halftone orange, a little darker on light backgrounds so it stays readable. Never the wallpaper's colours: they would tint the frame around a photo.
private val light = lightColorScheme(
    primary = Color(0xFFB84A05), onPrimary = Color.White, primaryContainer = Color(0xFFFFDBC9), onPrimaryContainer = Color(0xFF341100),
    secondary = Color(0xFF765848), onSecondary = Color.White, secondaryContainer = Color(0xFFFFDBC9), onSecondaryContainer = Color(0xFF2B160A),
    tertiary = Color(0xFF0B61A4), background = Color(0xFFFFF8F5), onBackground = Color(0xFF221A15), surface = Color(0xFFFFF8F5), onSurface = Color(0xFF221A15),
    surfaceVariant = Color(0xFFF4DED4), onSurfaceVariant = Color(0xFF52443C), outline = Color(0xFF85736B), outlineVariant = Color(0xFFD7C2B8),
    surfaceContainerLowest = Color.White, surfaceContainerLow = Color(0xFFFEF1EB), surfaceContainer = Color(0xFFF8EBE5), surfaceContainerHigh = Color(0xFFF2E5DF), surfaceContainerHighest = Color(0xFFEDE0DA),
)
private val dark = darkColorScheme(
    primary = Color(0xFFFF8A3D), onPrimary = Color.Black, primaryContainer = Color(0xFF6B2C00), onPrimaryContainer = Color(0xFFFFDBC9),
    secondary = Color(0xFFD0C4BE), onSecondary = Color(0xFF1E1B1A), secondaryContainer = Color(0xFF4A3528), onSecondaryContainer = Color(0xFFFFDBC9),
    tertiary = Color(0xFF4EA1FF), background = Color(0xFF121212), onBackground = Color(0xFFE8E4E2), surface = Color(0xFF121212), onSurface = Color(0xFFE8E4E2),
    surfaceVariant = Color(0xFF3A3837), onSurfaceVariant = Color(0xFFC6C1BE), outline = Color(0xFF8E8986), outlineVariant = Color(0xFF454241),
    surfaceContainerLowest = Color(0xFF0C0C0C), surfaceContainerLow = Color(0xFF1A1A1A), surfaceContainer = Color(0xFF1E1E1E), surfaceContainerHigh = Color(0xFF282828), surfaceContainerHighest = Color(0xFF333333),
)

@Composable
fun HalftoneTheme(isDark: Boolean = isSystemInDarkTheme(), content: @Composable () -> Unit) = MaterialTheme(if (isDark) dark else light) {
    // for what isn't on a Surface, such as text over the picture
    CompositionLocalProvider(LocalContentColor provides MaterialTheme.colorScheme.onSurface, content = content)
}

@Composable
fun Symbol(@DrawableRes id: Int, modifier: Modifier = Modifier, label: String? = null, tint: Color = LocalContentColor.current) { Icon(painterResource(id), label, modifier, tint) }

@Composable
fun SymbolButton(@DrawableRes id: Int, label: String, modifier: Modifier = Modifier, enabled: Boolean = true, onClick: () -> Unit) { IconButton(onClick, modifier, enabled) { Symbol(id, label = label) } }

/** A labelled slider with its value, which can be tapped to type an exact number. The thumb snaps to zero. */
@Composable
fun ValueSlider(
    label: String, value: Double, range: ClosedFloatingPointRange<Double>, modifier: Modifier = Modifier, step: Double = 1.0, unit: String = "",
    /** Shows 0..1 as 0..100%. */
    percent: Boolean = false,
    /** Spends more of the track on small values, for sizes. */
    curved: Boolean = false,
    /** Typing a value also offers to go back to this one. */
    reset: Double? = null, onDone: () -> Unit = {}, onChange: (Double) -> Unit,
) {
    var typing by remember { mutableStateOf(false) }
    val view = LocalView.current
    val track = remember(range, curved) { SliderTrack(range, curved) }
    fun snapped(v: Double) = (round(v / step) * step).coerceIn(range) + 0.0 // turns -0 into 0
    val k = if (percent) 100 else 1
    val digits = (step * k).let { if (it >= 1) 0 else if (it >= 0.1) 1 else if (it >= 0.01) 2 else 3 }
    val plain = String.format(LocalConfiguration.current.locales[0], "%.${digits}f", value * k).let { if (it.trim('-', '0', '.', ',').isEmpty()) it.removePrefix("-") else it }
    val shown = plain + if (percent) "%" else if (unit.isEmpty() || unit == "°") unit else " $unit"
    Column(modifier) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Text(label, Modifier.weight(1f), style = MaterialTheme.typography.labelLarge)
            TextButton({ typing = true }, Modifier.semantics { contentDescription = "Type $label"; stateDescription = shown }) { Text(shown, style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.onSurface) }
        }
        val state = remember { SliderState() }
        state.value = track.place(value).toFloat()
        Slider(
            state,
            { t ->
                val v = snapped(track.value(t.toDouble()))
                if (v != value) {
                    // a tap you can feel; at the end of a track there is nothing to feel for
                    if (v == 0.0 && range.start < 0) ViewCompat.performHapticFeedback(view, HapticFeedbackConstantsCompat.SEGMENT_TICK)
                    onChange(v)
                }
            },
            Modifier.heightIn(max = 36.dp).semantics { contentDescription = label; stateDescription = shown }, onValueChangeFinished = onDone,
        )
    }
    if (typing) TextDialog(
        label, plain, "OK", number = true, onClose = { typing = false },
        extra = reset?.let { r -> { TextButton({ typing = false; onChange(r); onDone() }) { Text("Reset") } } },
    ) { s -> s.replace(',', '.').toDoubleOrNull()?.let { onChange(snapped(it / k)); onDone() } }
}

/** Asks for one line of text. */
@Composable
fun TextDialog(title: String, start: String, action: String, number: Boolean = false, onClose: () -> Unit, extra: (@Composable () -> Unit)? = null, onDone: (String) -> Unit) {
    var text by remember { mutableStateOf(start) }
    AlertDialog(
        onClose, title = { Text(title) },
        text = { OutlinedTextField(text, { text = it }, Modifier.fillMaxWidth(), singleLine = true, keyboardOptions = KeyboardOptions(keyboardType = if (number) KeyboardType.Decimal else KeyboardType.Text)) },
        confirmButton = { TextButton({ onClose(); onDone(text) }) { Text(action) } },
        dismissButton = { Row { extra?.invoke(); TextButton(onClose) { Text("Cancel") } } },
    )
}
