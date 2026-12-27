package dev.hamzawi.halftone.core

import java.io.ByteArrayOutputStream
import java.io.FilterOutputStream
import java.io.InputStream
import java.io.OutputStream
import java.util.Base64

internal typealias Json = Map<*, *>

/**
 * Reads JSON without holding the whole file, because project files carry their images as text and can be very large.
 * Objects become maps, numbers become Doubles. Strings under a key in [images] are data URLs: [image] gets their bytes, and its result is stored.
 */
internal class JsonReader(private val input: InputStream, private val images: Set<String>, private val image: (InputStream) -> Any?) {
    private val buf = ByteArray(1 shl 16)
    private var p = 0
    private var end = 0

    private fun bad(): Nothing = throw EditError("This isn’t a Halftone project, or it is damaged")
    /** The next byte, or -1 at the end. */
    private fun peek(): Int {
        if (p == end) { end = input.read(buf); p = 0; if (end <= 0) { end = 0; return -1 } }
        return buf[p].toInt() and 255
    }
    private fun next(): Int { val c = peek(); if (c < 0) bad(); p++; return c }
    private fun space(): Int { while (true) { val c = peek(); if (c != 32 && c != 9 && c != 10 && c != 13) return c; p++ } }
    private fun expect(c: Char) { if (space() != c.code) bad(); p++ }

    fun read(): Any? = value(null, 0)

    private fun value(key: String?, depth: Int): Any? {
        if (depth > 400) bad()
        val c = space()
        return when {
            c == '{'.code -> {
                p++
                val m = LinkedHashMap<String, Any?>()
                if (space() == '}'.code) { p++; return m }
                while (true) {
                    if (space() != '"'.code) bad()
                    val k = string()
                    expect(':')
                    m[k] = value(k, depth + 1)
                    if (space() == ','.code) { p++; continue }
                    expect('}')
                    return m
                }
                @Suppress("UNREACHABLE_CODE") null
            }
            c == '['.code -> {
                p++
                val l = ArrayList<Any?>()
                if (space() == ']'.code) { p++; return l }
                while (true) {
                    l += value(null, depth + 1)
                    if (space() == ','.code) { p++; continue }
                    expect(']')
                    return l
                }
                @Suppress("UNREACHABLE_CODE") null
            }
            c == '"'.code -> if (key in images) picture() else string()
            c == '-'.code || c in 48..57 -> {
                val s = StringBuilder()
                while (true) { val d = peek(); if (d < 0 || d.toChar() !in "+-.eE0123456789") break; s.append(d.toChar()); p++; if (s.length > 400) bad() }
                s.toString().toDoubleOrNull() ?: bad()
            }
            c == 't'.code -> word("true", true)
            c == 'f'.code -> word("false", false)
            c == 'n'.code -> word("null", null)
            else -> bad()
        }
    }
    private fun word(w: String, v: Any?): Any? { for (c in w) if (next() != c.code) bad(); return v }

    private fun string(): String {
        next()
        val out = StringBuilder()
        val raw = ByteArrayOutputStream()
        fun flush() { if (raw.size() > 0) { out.append(String(raw.toByteArray(), Charsets.UTF_8)); raw.reset() } }
        while (true) {
            val c = next()
            if (c == '"'.code) break
            if (c != '\\'.code) { raw.write(c); continue }
            flush()
            when (val e = next().toChar()) {
                'n' -> out.append('\n'); 't' -> out.append('\t'); 'r' -> out.append('\r'); 'b' -> out.append('\b'); 'f' -> out.append('\u000c')
                'u' -> { var v = 0; repeat(4) { val d = Character.digit(next(), 16); if (d < 0) bad(); v = v * 16 + d }; out.append(v.toChar()) }
                else -> out.append(e)
            }
        }
        flush()
        return out.toString()
    }

    private fun picture(): Any? {
        next()
        while (true) { val c = next(); if (c == '"'.code) return null; if (c == ','.code) break }
        val s = Decoder()
        val v = image(s)
        while (s.read() >= 0) { /* on to the closing quote */ }
        return v
    }

    /** The bytes of the base64 text up to the closing quote. */
    private inner class Decoder : InputStream() {
        private var held = 0
        private var bits = 0
        private var done = false
        override fun read(): Int {
            while (bits < 8) {
                if (done) return -1
                val c = next()
                val v = if (c < 128) table[c].toInt() else -1
                if (v >= 0) { held = held shl 6 or v; bits += 6 } else if (c == '"'.code) done = true else if (c != '\\'.code && c != '='.code) throw EditError("A layer in this project is damaged")
            }
            bits -= 8
            return held ushr bits and 255
        }
        override fun read(b: ByteArray, off: Int, len: Int): Int {
            var n = 0
            while (n < len) { val v = read(); if (v < 0) break; b[off + n++] = v.toByte() }
            return if (n == 0 && len > 0) -1 else n
        }
    }
    private companion object {
        val table = ByteArray(128) { "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/".indexOf(it.toChar()).toByte() }
    }
}

/** A value for [writeJson] that writes PNG bytes, stored as a data URL. */
internal class Picture(val write: (OutputStream) -> Unit)

internal fun writeJson(out: OutputStream, v: Any?) {
    fun text(s: String) = out.write(s.toByteArray())
    when (v) {
        null -> text("null")
        is Boolean, is Int -> text(v.toString())
        is Double -> text(if (!v.isFinite()) "0" else if (v == Math.rint(v) && kotlin.math.abs(v) < 1e15) v.toLong().toString() else v.toString())
        is String -> {
            val s = StringBuilder("\"")
            for (c in v) when {
                c == '"' || c == '\\' -> s.append('\\').append(c)
                c < ' ' || c.isSurrogate() -> s.append("\\u").append(c.code.toString(16).padStart(4, '0'))
                else -> s.append(c)
            }
            text(s.append('"').toString())
        }
        is Map<*, *> -> { text("{"); var first = true; for ((k, x) in v) { if (!first) text(","); first = false; writeJson(out, k as String); text(":"); writeJson(out, x) }; text("}") }
        is List<*> -> { text("["); v.forEachIndexed { i, x -> if (i > 0) text(","); writeJson(out, x) }; text("]") }
        is Picture -> {
            text("\"data:image/png;base64,")
            val open = object : FilterOutputStream(out) { // closing the encoder writes its last bytes, and must not close the file
                override fun write(b: ByteArray, off: Int, len: Int) = out.write(b, off, len)
                override fun close() = Unit
            }
            Base64.getEncoder().wrap(open).use(v.write)
            text("\"")
        }
        else -> throw IllegalArgumentException("Can’t write $v")
    }
}
