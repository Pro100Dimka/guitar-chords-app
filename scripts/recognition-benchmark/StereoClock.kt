// Host smoke test for the actual Kotlin resampler and Rust JNI symbols.
// Compile together with ChordPcmStream and OfflineChordAnalysisModule.
package com.freetune

import kotlin.math.PI
import kotlin.math.exp
import kotlin.math.sin

fun main() {
    for (rate in listOf(16000, 44100, 48000)) {
        val handle = OfflineChordAnalyzer.createSources()
        check(handle != 0L)
        try {
            val queue = java.util.ArrayDeque<ShortArray>()
            val side = ChordPcmStream(rate) { samples, count -> queue.addLast(samples.copyOf(count)) }
            val mid = ChordPcmStream(rate) { samples, count ->
                val difference = queue.removeFirst()
                check(difference.size == count)
                check(OfflineChordAnalyzer.pushStereo(handle, samples, difference, count) == 0)
            }
            repeat(rate * 6) { i ->
                val t = i.toDouble() / rate
                val x = sin(2 * PI * 220 * t) * 15000 * exp(-6 * (t % 0.5))
                val y = sin(2 * PI * 330 * t) * 9000 * exp(-5 * ((t + 0.25) % 0.5))
                side.append((x - y) / 2)
                mid.append((x + y) / 2)
            }
            side.finish()
            mid.finish()
            check(queue.isEmpty() && mid.outputFrames == 96000L && side.outputFrames == 96000L)
            val data = checkNotNull(OfflineChordAnalyzer.finish(handle))
            check(data.contains("\"duration\":6.000000"))
            check(data.contains("\"route\":3") && data.contains("\"midi\":"))
            check(data.contains("\"levels\":["))
            println("OK $rate Hz -> 16000 Hz, samples=${mid.outputFrames}, JSON bytes=${data.length}")
        } finally {
            OfflineChordAnalyzer.destroy(handle)
        }
    }
}
