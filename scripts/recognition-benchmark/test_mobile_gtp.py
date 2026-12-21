import unittest

import numpy as np

from mobile_gtp import pitch_frames


class FakeSession:
    def __init__(self):
        self.index = 0

    def run(self, names, inputs):
        assert names == ["frames", "onsets"]
        audio = inputs["audio"]
        assert audio.shape == (1, 160000) and audio.dtype == np.float32
        assert np.isfinite(audio).all() and abs(audio).max() <= 1
        t = self.index * 500 + np.arange(1001, dtype=np.float32)
        self.index += 1
        values = np.broadcast_to(t[None, :, None], (1, 1001, 88))
        return values, values + 1


class MobileGtpTest(unittest.TestCase):
    def test_no_gaps_or_duplicates(self):
        for length in (1, 160, 159999, 160000, 160160, 240000, 320000, 480456):
            with self.subTest(samples=length):
                frames = pitch_frames(np.ones(length), FakeSession())
                self.assertEqual(frames.shape, (length // 160, 177))
                t = np.arange(len(frames))
                np.testing.assert_allclose(frames[:, 0], t / 100)
                for col in (1, 88, 89, 176):
                    np.testing.assert_array_equal(frames[:, col], t + int(col >= 89))

    def test_bad_input(self):
        for audio in ([], [np.nan], [np.inf], [[0, 0]]):
            with self.assertRaises(ValueError):
                pitch_frames(audio, FakeSession())

    def test_silence(self):
        self.assertEqual(len(pitch_frames(np.zeros(320), FakeSession())), 2)


if __name__ == "__main__":
    unittest.main()
