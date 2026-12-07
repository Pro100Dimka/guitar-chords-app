import com.freetune.ChordPcmStream
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.roundToInt
import kotlin.math.sin
import kotlin.math.sqrt

private fun resampleInput(rate: Int, input: DoubleArray, chunks: IntArray = intArrayOf(4096)): ShortArray {
    val output = mutableListOf<Short>()
    val batches = mutableListOf<Int>()
    val stream = ChordPcmStream(rate) { samples, count ->
        check(count in 1..4096)
        batches.add(count)
        output.addAll(samples.take(count))
    }
    var offset = 0
    var chunk = 0
    while (offset < input.size) {
        val end = minOf(input.size, offset + chunks[chunk++ % chunks.size])
        for (frame in offset until end) stream.append(input[frame])
        offset = end
    }
    stream.finish()
    check(output.size.toLong() == input.size.toLong() * 16000L / rate)
    check(stream.outputFrames == output.size.toLong())
    check(batches.dropLast(1).all { it == 4096 })
    return output.toShortArray()
}

private fun middleRms(samples: ShortArray): Double {
    // Exclude filter boundaries; these fixtures contain 0.25 s of audio.
    var energy = 0.0
    for (index in 400 until samples.size - 400) {
        val value = samples[index].toDouble()
        energy += value * value
    }
    return sqrt(energy / (samples.size - 800))
}

private fun checkResampling() {
    for (rate in listOf(8000, 16000, 22050, 44100, 48000, 96000, 192000, 384000)) {
        val input = DoubleArray(rate / 40 + 7) { sin(2 * PI * 440 * it / rate) * 12000 }
        check(resampleInput(rate, input).max() > 10000)
    }
    for (rate in listOf(8000, 44100, 48000)) {
        val input = DoubleArray(rate / 3 + 7) { ((it * 7919L + 12345) % 50021 - 25010).toDouble() }
        val whole = resampleInput(rate, input, intArrayOf(input.size))
        val chunks = resampleInput(rate, input, intArrayOf(1, 17, 4096, 3, 97))
        check(whole.contentEquals(chunks)) { "Input chunk boundaries changed PCM at $rate Hz" }
    }
    for (rate in listOf(44100, 48000, 96000)) {
        for (frequency in listOf(14000, 15000, 18000)) {
            val input = DoubleArray(rate / 4) { sin(2 * PI * frequency * it / rate) * 12000 }
            check(middleRms(resampleInput(rate, input)) < 2.0) {
                "$frequency Hz source leaked an alias into 16 kHz PCM at source rate $rate"
            }
        }
        for (frequency in listOf(3000, 7000)) {
            val input = DoubleArray(rate / 4) { sin(2 * PI * frequency * it / rate) * 12000 }
            val gain = middleRms(resampleInput(rate, input)) / (12000 / sqrt(2.0))
            check(abs(gain - 1.0) < 0.002) { "Passband amplitude changed at $frequency Hz/$rate" }
        }
    }
    val integers = DoubleArray(10017) { ((it * 7919L) % 65536 - 32768).toDouble() }
    val identity = resampleInput(16000, integers, intArrayOf(1, 4096, 7))
    check(identity.indices.all { identity[it].toInt() == integers[it].toInt() })
    check(resampleInput(16000, doubleArrayOf(-0.5, 0.5, -32768.8, 32767.8))
        .contentEquals(shortArrayOf(0, 1, -32768, 32767)))
    for (rate in listOf(8000, 44100, 48000, 384000)) {
        val length = rate / 50
        for (position in listOf(0, length / 2 + 1, length - 1)) {
            val input = DoubleArray(length).apply { this[position] = 12000.0 }
            val output = resampleInput(rate, input, intArrayOf(37, 4096, 1))
            val peak = output.indices.maxByOrNull { abs(output[it].toInt()) }!!
            val expected = minOf(output.lastIndex, (position * 16000.0 / rate).roundToInt())
            check(output[peak].toInt() != 0 && abs(peak - expected) <= 1) {
                "Impulse timing moved at $rate Hz: expected $expected, found $peak"
            }
        }
    }
    val initial = ChordPcmStream(48000) { _, _ -> }
    initial.setRate(44100)
    initial.append(1.0)
    check(runCatching { initial.setRate(48000) }.exceptionOrNull()?.message == "UnsupportedAudio")
    initial.finish()
    val complete = initial.outputFrames
    initial.finish()
    check(initial.outputFrames == complete)
    check(runCatching { initial.append(0.0) }.exceptionOrNull()?.message == "AudioAnalysisFailed")
    val bounded = ChordPcmStream(8000) { _, _ -> }
    repeat(8000 * 900) { bounded.append(0.0) }
    bounded.finish()
    check(bounded.outputFrames == 14_400_000L)
    check(runCatching { bounded.append(0.0) }.exceptionOrNull()?.message == "AudioTooLong")
}

fun main() {
    checkResampling()
    println("Android PCM resampling passed: eight sample rates, alias rejection, passband, exact length, identity, and boundary cases.")
}
