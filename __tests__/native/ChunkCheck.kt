import java.io.ByteArrayInputStream

fun main() {
    val bytes = ByteArray(19) { (it + 1).toByte() }
    fun stream(skipLimit: Long) = object : ByteArrayInputStream(bytes) {
        override fun skip(n: Long) = super.skip(minOf(n, skipLimit))
        override fun read(buffer: ByteArray, offset: Int, length: Int) =
            super.read(buffer, offset, minOf(length, 3))
    }
    for (limit in listOf(2L, 0L, 19L)) {
        for (offset in listOf(7, 0, 15, 19, 21)) {
            val actual = readChunk(stream(limit), offset.toDouble(), 8.0)
            val expected = bytes.drop(offset).take(8).toByteArray()
            check(actual.contentEquals(expected)) {
                "skipLimit=$limit offset=$offset got=${actual.toList()} expected=${expected.toList()}"
            }
        }
    }
}
