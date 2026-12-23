package dev.hamzawi.halftone.core

import kotlin.math.min
import kotlin.math.sqrt

/**
 * Turns places on a slider (0..1) into values and back. A short stretch around zero all means exactly zero, so it is easy to hit.
 * The rest of the track is squeezed to make room for it, so no other value is lost.
 * When zero is an end of the track it is easy to hit already, and the middle of the track stays the middle value.
 */
public class SliderTrack(
    private val range: ClosedFloatingPointRange<Double>,
    /** Spends more of the track on small values. */
    private val curved: Boolean = false,
) {
    private val span = range.endInclusive - range.start
    /** Where zero is, if it is between the ends, and how far it reaches to the left and right. */
    private val zero = if (range.start < 0 && range.endInclusive > 0) (-range.start / span).let { if (curved) sqrt(it) else it } else null
    private val left = min(REACH, (zero ?: 0.0) / 2)
    private val right = min(REACH, (1 - (zero ?: 0.0)) / 2)

    public fun value(place: Double): Double {
        var t = place.coerceIn(0.0, 1.0)
        if (zero != null) {
            if (t >= zero - left && t <= zero + right) return 0.0
            t = if (t < zero) t * zero / (zero - left) else 1 - (1 - t) * (1 - zero) / (1 - zero - right)
        }
        return range.start + (if (curved) t * t else t) * span
    }

    public fun place(value: Double): Double {
        val part = ((value - range.start) / span).coerceIn(0.0, 1.0)
        val t = if (curved) sqrt(part) else part
        if (zero == null) return t
        if (value == 0.0) return zero
        return if (t < zero) t * (zero - left) / zero else 1 - (1 - t) * (1 - zero - right) / (1 - zero)
    }

    private companion object {
        /** How far zero reaches to each side, as a part of the track. */
        const val REACH = 0.03
    }
}
