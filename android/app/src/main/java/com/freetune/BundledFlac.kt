package com.freetune

import android.util.Base64
import java.nio.ByteBuffer

// Only for the independent 16-bit channels and fixed predictors emitted by
// scripts/audio_asset_codec.py. Imported files use the platform decoders.
internal object BundledFlac {
    fun decode(encoded: String, rate: Int, channels: Int = 1): ShortArray {
        require(encoded.length in 1..8_000_000 && rate > 0 && channels in 1..2)
        val bytes = Base64.decode(encoded, Base64.NO_WRAP)
        val data = ByteBuffer.wrap(bytes)
        require(bytes.size > 42 && data.getInt(0) == 0x664c6143 && data.getInt(4) and Int.MAX_VALUE == 34)
        val info = data.getLong(18)
        val frameCount = info and 0xfffffffffL
        require(info ushr 44 == rate.toLong() && (info ushr 36 and 255L).toInt() == (channels - 1) * 32 + 15)
        require(frameCount in 1L..(4_000_000L / channels))
        val frames = frameCount.toInt()
        var pos = 4
        do {
            require(pos <= bytes.size - 4)
            val header = data.getInt(pos)
            pos += 4 + (header and 0xffffff)
        } while (header >= 0)

        val output = ShortArray(frames * channels)
        val block = IntArray(data.getShort(10).toInt() and 0xffff)
        val bits = Bits(bytes, pos)
        var base = 0
        while (base < frames) {
            require(bits.read(16) == 0xfff8)
            val code = bits.read(4)
            val hz = bits.read(4)
            require(bits.read(4) == channels - 1)
            val depth = bits.read(4)
            require(depth == 0 || depth == 8)
            val first = bits.read(8)
            if (first >= 128) {
                val length = Integer.numberOfLeadingZeros(first.inv() shl 24)
                require(length in 2..6)
                repeat(length - 1) { require(bits.read(8) ushr 6 == 2) }
            }
            val count = when (code) {
                0 -> throw IllegalArgumentException("Reserved FLAC block size")
                1 -> 192
                in 2..5 -> 576 shl (code - 2)
                6 -> bits.read(8) + 1
                7 -> bits.read(16) + 1
                else -> 256 shl (code - 8)
            }
            require(count <= block.size && base + count <= frames)
            val frameRate = when (hz) {
                0 -> rate
                12 -> bits.read(8) * 1000
                13 -> bits.read(16)
                14 -> bits.read(16) * 10
                15 -> 0
                else -> rates[hz]
            }
            require(frameRate == rate)
            bits.read(8) // header CRC
            for (channel in 0 until channels) {
                val type = bits.read(7)
                val shift = if (bits.read(1) == 0) 0 else bits.unary() + 1
                require(shift < 16)
                val width = 16 - shift
                when (type) {
                    0 -> block.fill(bits.signed(width), 0, count)
                    1 -> for (i in 0 until count) block[i] = bits.signed(width)
                    in 8..12 -> bits.fixed(block, count, width, type - 8)
                    else -> throw IllegalArgumentException("Unsupported FLAC predictor")
                }
                var dst = base * channels + channel
                for (i in 0 until count) {
                    output[dst] = (block[i] shl shift).toShort()
                    dst += channels
                }
            }
            bits.align()
            bits.read(16) // frame CRC
            base += count
        }
        require(bits.atEnd())
        return output
    }

    private val rates = intArrayOf(0, 88200, 176400, 192000, 8000, 16000, 22050, 24000, 32000, 44100, 48000, 96000)

    private class Bits(private val bytes: ByteArray, private var pos: Int) {
        private var buffered = 0
        private var left = 0

        fun atEnd() = pos == bytes.size && left == 0

        fun align() { left = 0 }

        fun read(n: Int): Int {
            while (left < n) {
                require(pos < bytes.size)
                buffered = (buffered shl 8) or (bytes[pos++].toInt() and 255)
                left += 8
            }
            left -= n
            return (buffered ushr left) and ((1 shl n) - 1)
        }

        fun signed(n: Int): Int = (read(n) shl (32 - n)) shr (32 - n)

        fun unary(): Int {
            var zeros = 0
            while (true) {
                if (left == 0) {
                    require(pos < bytes.size)
                    buffered = bytes[pos++].toInt()
                    left = 8
                }
                val n = Integer.numberOfLeadingZeros(buffered shl (32 - left))
                if (n < left) {
                    left -= n + 1
                    return zeros + n
                }
                zeros += left
                left = 0
            }
        }

        fun fixed(samples: IntArray, count: Int, width: Int, order: Int) {
            require(order <= count)
            for (i in 0 until order) samples[i] = signed(width)
            val coding = read(2)
            val partitions = 1 shl read(4)
            val size = count / partitions
            require(coding <= 1 && size * partitions == count && size >= order)
            var i = order
            for (end in size..count step size) {
                val k = read(4 + coding)
                if (k == (15 + (coding shl 4))) {
                    val n = read(5)
                    require(n <= 24)
                    while (i < end) samples[i++] = signed(n)
                } else {
                    require(k <= 24)
                    while (i < end) {
                        val value = (unary() shl k) or read(k)
                        samples[i++] = (value ushr 1) xor -(value and 1)
                    }
                }
            }
            // Convert the warm-up samples to differences, then integrate.
            for (level in order - 1 downTo 1)
                for (j in order - 1 downTo order - level) samples[j] -= samples[j - 1]
            for (level in order downTo 1)
                for (j in level until count) samples[j] += samples[j - 1]
        }
    }
}
