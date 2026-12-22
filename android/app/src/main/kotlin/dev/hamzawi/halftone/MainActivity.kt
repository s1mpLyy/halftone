package dev.hamzawi.halftone

import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.viewModels
import androidx.compose.animation.AnimatedContent
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.LaunchedEffect
import androidx.core.content.IntentCompat
import dev.hamzawi.halftone.editor.EditorScreen
import dev.hamzawi.halftone.home.HomeScreen

class MainActivity : ComponentActivity() {
    private val app: AppModel by viewModels()

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        setContent {
            // the editor is dark whatever the phone's setting is, so the system's icons there have to be light
            val dark = app.editor != null
            LaunchedEffect(dark, isSystemInDarkTheme()) {
                if (dark) enableEdgeToEdge(SystemBarStyle.dark(Color.TRANSPARENT), SystemBarStyle.dark(Color.TRANSPARENT)) else enableEdgeToEdge()
            }
            AnimatedContent(app.editor, label = "screen") { e -> if (e == null) HalftoneTheme { HomeScreen(app) } else HalftoneTheme(isDark = true) { EditorScreen(e, app::close) } }
            app.notice?.let { n -> HalftoneTheme { AlertDialog({ app.notice = null }, title = { Text("Note") }, text = { Text(n) }, confirmButton = { TextButton({ app.notice = null }) { Text("OK") } }) } }
        }
        if (savedInstanceState == null) receive(intent)
    }
    override fun onNewIntent(intent: Intent) { super.onNewIntent(intent); receive(intent) }

    /** Opens a picture that another app sent. */
    private fun receive(i: Intent) {
        val u = when (i.action) {
            Intent.ACTION_VIEW, Intent.ACTION_EDIT -> i.data
            Intent.ACTION_SEND -> IntentCompat.getParcelableExtra(i, Intent.EXTRA_STREAM, Uri::class.java)
            else -> null
        }
        // only what other apps share on purpose, never a path into this app's own files
        if (u?.scheme == "content") app.open(u)
    }
    override fun onStop() { super.onStop(); app.saveNow() }
    override fun onTrimMemory(level: Int) { super.onTrimMemory(level); if (level >= TRIM_MEMORY_BACKGROUND) app.editor?.trim() }
}
