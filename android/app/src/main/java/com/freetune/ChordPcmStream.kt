package com.freetune

import kotlin.math.roundToInt

/** Bandlimited 16 kHz conversion with one sample clock across decoded chunks. */
internal class ChordPcmStream(private var rate: Int, private val push: (ShortArray, Int) -> Unit) {
    private val buffer = ShortArray(4096)
    private var count = 0
    private var sourceFrames = 0L
    private var finished = false
    private var radius = 0
    private var taps = 0
    private var ring = DoubleArray(0)
    private var nonzeroSamples = 0
    private var kernels = emptyArray<DoubleArray>()
    var outputFrames = 0L
        private set

    init { configureFilter() }

    fun setRate(value: Int) {
        if (sourceFrames != 0L || finished) throw IllegalStateException("UnsupportedAudio")
        rate = value
        configureFilter()
    }

    private fun configureFilter() {
        nonzeroSamples = 0
        if (rate == 16000) {
            radius = 0
            taps = 0
            ring = DoubleArray(0)
            kernels = emptyArray()
            return
        }
        radius = kotlin.math.ceil(48.0 * kotlin.math.max(1.0, rate / 16000.0)).toInt()
        taps = 2 * radius
        ring = DoubleArray(taps + 4)
        val cutoff = 0.94 * kotlin.math.min(1.0, 16000.0 / rate)
        kernels = Array(257) { phase ->
            val fraction = phase / 256.0
            val weights = DoubleArray(taps)
            var total = 0.0
            for (tap in 0 until taps) {
                val distance = tap - radius + 1.0 - fraction
                val weight = if (kotlin.math.abs(distance) >= radius) 0.0 else {
                    val angle = Math.PI * distance / radius
                    val window = 0.42 + 0.5 * kotlin.math.cos(angle) + 0.08 * kotlin.math.cos(2.0 * angle)
                    val sinc = if (distance == 0.0) cutoff else
                        kotlin.math.sin(Math.PI * cutoff * distance) / (Math.PI * distance)
                    sinc * window
                }
                weights[tap] = weight
                total += weight
            }
            for (tap in 0 until taps) weights[tap] /= total
            weights
        }
    }

    fun append(sample: Double) {
        if (sourceFrames >= rate.toLong() * 900L) throw IllegalStateException("AudioTooLong")
        if (finished) throw IllegalStateException("AudioAnalysisFailed")
        sourceFrames++
        if (radius == 0) {
            emit(sample)
            return
        }
        val slot = ((sourceFrames - 1) % ring.size).toInt()
        if (ring[slot] != 0.0) nonzeroSamples--
        ring[slot] = sample
        if (sample != 0.0) nonzeroSamples++
        drain(false)
    }

    private fun drain(ending: Boolean) {
        val target = sourceFrames * 16000L / rate
        while (outputFrames < target) {
            // Integer arithmetic preserves phase for the complete 900 s limit.
            val position = outputFrames * rate
            val center = position / 16000L
            if (!ending && center + radius >= sourceFrames) return
            // Exact zeros only: every retained sample and every padded edge is zero.
            if (nonzeroSamples == 0) {
                emit(0.0)
                continue
            }
            val phase = (position % 16000L).toDouble() * 256.0 / 16000.0
            val lower = phase.toInt()
            val blend = phase - lower
            val weights = kernels[lower]
            val firstSource = center - radius + 1
            // Keep full-kernel normalization; unavailable edge samples are zero.
            val firstTap = kotlin.math.max(0L, -firstSource).coerceAtMost(taps.toLong()).toInt()
            val endTap = kotlin.math.min(taps.toLong(), sourceFrames - firstSource).coerceAtLeast(0L).toInt()
            var value = 0.0
            if (firstTap < endTap) {
                var index = ((firstSource + firstTap) % ring.size).toInt()
                if (blend == 0.0) {
                    // Common integer-ratio rates use this exact table-row path.
                    for (tap in firstTap until endTap) {
                        value += ring[index] * weights[tap]
                        index++
                        if (index == ring.size) index = 0
                    }
                } else {
                    val next = kernels[lower + 1]
                    for (tap in firstTap until endTap) {
                        value += ring[index] * (weights[tap] + (next[tap] - weights[tap]) * blend)
                        index++
                        if (index == ring.size) index = 0
                    }
                }
            }
            emit(value)
        }
    }

    private fun emit(sample: Double) {
        buffer[count++] = sample.coerceIn(-32768.0, 32767.0).roundToInt().toShort()
        outputFrames++
        if (count == buffer.size) { push(buffer, count); count = 0 }
    }

    fun finish() {
        if (finished) return
        finished = true
        if (radius != 0) drain(true)
        if (count > 0) { push(buffer, count); count = 0 }
    }
}
