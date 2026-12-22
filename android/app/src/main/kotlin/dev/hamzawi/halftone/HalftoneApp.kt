package dev.hamzawi.halftone

import android.app.Application
import dev.hamzawi.halftone.core.Doc
import dev.hamzawi.halftone.core.PixelMemory
import dev.hamzawi.halftone.io.SharedPixels
import dev.hamzawi.halftone.io.Vectors
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob

class HalftoneApp : Application() {
    /** For saving, which must finish after the screen that started it is gone. */
    val scope: CoroutineScope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)

    override fun onCreate() {
        super.onCreate()
        // before the first document
        PixelMemory.source = SharedPixels
        Doc.vectors = Vectors
    }
}
