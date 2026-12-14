"""Small deterministic synthetic controls for the research-only 3-head model."""
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

import numpy as np

from train_three_head_decoder import (
    HEADS, SEED, corpus, features, frame_stats, infer, learn,
    onset_events, onset_scores, run, sample_training
)


def synth(path, phase=0):
    frames = 256
    raw = np.zeros((frames, 88, 2), dtype=np.float32)
    y = np.zeros((frames, 88, 3), dtype=np.float32)
    mask = np.ones_like(y)
    for midi in (52, 59, 64):
        pitch = midi - 21
        for start in (20+phase, 70+phase, 120+phase, 170+phase):
            end = start + 12
            raw[start:end, pitch, 0] = .80
            raw[start, pitch, 1] = .9
            y[start:end, pitch, 0] = 1.0
            y[start, pitch, 1] = 1.0
            y[end, pitch, 2] = 1.0
            # Model confuses a weaker harmonic octave with a real note.
            if pitch + 12 < 88:
                raw[start:end, pitch+12, 0] = .28
    sample_seconds = np.arange(frames, dtype=np.float64) * .01161
    np.savez_compressed(
        path, features=raw, labels=y, loss_mask=mask, frame_seconds=sample_seconds
    )


class TestThreeHeadDecoder(unittest.TestCase):
    def test_local_features_do_not_cross_into_other_pitch_or_time(self):
        raw = np.zeros((20, 88, 2), dtype=np.float32)
        raw[5, 52-21] = [0.8, 0.7]
        f = features(raw)
        self.assertEqual(f.shape[:2], (20, 88))
        self.assertTrue(np.isfinite(f).all())
        self.assertEqual(f[5,52-21,6], .8)  # note head at central lag 0
        self.assertEqual(f[5,52-21,7], .7)  # onset head at central lag 0
        self.assertEqual(f[5,52-21+12,14], .8)  # lower octave at current frame
        self.assertEqual(f[5,52-21-12,15], .8)  # higher octave at current frame
        self.assertEqual(f[5,52-21+12,7], 0)

    def test_frame_score_and_one_to_one_event_matching(self):
        m = frame_stats(np.array([1,0,1,0]),np.array([.8,.2,.3,.7]),
                        np.ones(4))
        self.assertEqual([m[k] for k in ('tp','fn','fp')], [1,1,1])
        sc = onset_scores([(0.1,52),(0.2,52)],
                          [(0.11,52),(0.11,52),(0.201,52)])
        self.assertEqual(sc['matched'], 2)
        self.assertEqual(sc['extra'], 1)
        self.assertEqual(sc['missed'], 0)
        source = np.zeros((50,88), dtype=np.float32)
        source[10,31] = .8
        source[11,31] = .6
        source[20,31] = .9
        events = onset_events(source, np.arange(50)*.01, .5)
        self.assertEqual(events,[(.1,52),(.2,52)])

    def test_training_and_disjoint_player_validation_are_reproducible(self):
        with TemporaryDirectory() as temp:
            root = Path(temp)
            for split, names in [
                ('train', [('00_BN1-100-C_comp', 0),
                           ('01_Funk1-100-C_solo', 1)]),
                ('validation', [('05_Jazz1-100-C_comp',2)])
            ]:
                (root/split).mkdir()
                for name,phase in names:
                    synth(root/split/(name+'.npz'),phase)
            train,val = corpus(root)
            self.assertEqual(len(train),2)
            self.assertEqual(len(val),1)
            x,y,mask = sample_training(train, np.random.default_rng(SEED))
            self.assertGreater(x.shape[-1],14)
            self.assertEqual(y.shape[1],3)
            weights, positives = learn(x,y,mask,epochs=2)
            self.assertEqual(weights["w2"].shape,(24,3))
            self.assertEqual(len(positives),3)
            pred = infer(x[:16],weights)
            self.assertEqual(pred.shape,(16,3))
            self.assertTrue(np.isfinite(pred).all())
            self.assertTrue(np.all((pred>=0)&(pred<=1)))
            result = run(root,root/"out",epochs=2)
            self.assertEqual(result["training"]["validation_performer"],"05")
            self.assertEqual(result["training"]["train_takes"],2)
            saved = json.loads((root/"out"/"experimental-three-head-model.json").read_text())
            self.assertEqual(saved["heads"],list(HEADS))
            self.assertTrue(saved["research_only"])
            self.assertIn("onsets",result)

            # Never train on a validation player's separate take.
            synth(root/"train"/"05_SS1-120-C_comp.npz")
            with self.assertRaisesRegex(ValueError,"overlap"):
                corpus(root)

    def test_locked_test_files_are_not_accidentally_trained(self):
        with TemporaryDirectory() as temp:
            root = Path(temp)
            (root/"train").mkdir()
            (root/"validation").mkdir()
            synth(root/"train"/"00_BN1_comp.npz")
            synth(root/"validation"/"00_BN2_solo.npz")
            with self.assertRaisesRegex(ValueError,"overlap"):
                corpus(root)


if __name__ == "__main__":
    unittest.main()
