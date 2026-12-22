package dev.hamzawi.halftone.core

import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference
import kotlin.math.max
import kotlin.math.min

private val cores = Runtime.getRuntime().availableProcessors()
private val helpers = Executors.newFixedThreadPool(max(1, cores - 1)) { r -> Thread(r, "halftone-pixels").apply { isDaemon = true } }

/** Runs [body] for 0 until [n] on all cores and returns when all are done. The calling thread helps, so calls can be nested. */
internal fun parallel(n: Int, body: (Int) -> Unit) {
    if (n <= 1 || cores == 1) { for (i in 0 until n) body(i); return }
    val next = AtomicInteger()
    val left = CountDownLatch(n)
    val failure = AtomicReference<Throwable>()
    val work = Runnable {
        while (true) {
            val i = next.getAndIncrement()
            if (i >= n) break
            try { if (failure.get() == null) body(i) } catch (e: Throwable) { failure.compareAndSet(null, e) } finally { left.countDown() }
        }
    }
    repeat(min(n, cores) - 1) { helpers.execute(work) }
    work.run()
    left.await()
    failure.get()?.let { throw it }
}

/** Runs [body] over bands (from, until) of 0 until [rows] on all cores. */
internal fun parallelRows(rows: Int, minBand: Int = 32, body: (Int, Int) -> Unit) {
    val band = max(minBand, (rows + cores * 4 - 1) / (cores * 4))
    parallel((rows + band - 1) / band) { i -> body(i * band, min(rows, (i + 1) * band)) }
}
