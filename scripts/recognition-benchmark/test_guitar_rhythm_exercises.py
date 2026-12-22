"""Exercise the active guitar-only detector with no note or tab inputs."""
import unittest

import numpy as np
from mix_guitar_rhythm import (adaptive_floor, analysis_gain, continuous_picking, foreground_mask,
                               pick_bursts, repeated_entries, residual_ring,
                               rhythm, steady_series, strum_runs)


class GuitarRhythmExercises(unittest.TestCase):
    def test_strum_peaks_repair_gaps_and_doubles_only_with_audio(self):
        ticks = np.arange(1., 5., .5)
        times = np.arange(1., 4., .25)
        act = np.zeros((500, 2))
        act[np.rint(times*100).astype(int), 0] = .65
        levels = np.ones(1250)
        events = [(s, .7) for s in sorted([*times[::2], 1.1, 3.15])]
        fixed = strum_runs(events, act, ticks, levels, levels*.6, levels)
        np.testing.assert_allclose([s for s, _ in fixed], times)
        self.assertEqual(strum_runs(events, act, ticks, levels*.1, levels*.6, levels), events)
        self.assertEqual(strum_runs(events, act, ticks, levels, levels*.6, levels*0), events)

    def test_weak_attacks_in_run_and_unsupported_rest(self):
        ticks = np.arange(16)*.6
        times = np.arange(31)*.3 + np.tile([.02, -.02], 16)[:31]
        evidence = np.ones(len(times), bool)
        evidence[15] = False
        selected = evidence.copy()
        selected[[1, 2, 9, 20]] = False
        locked, adjusted = continuous_picking(times, ticks, evidence, np.ones(31), selected)
        np.testing.assert_array_equal(locked, evidence)
        self.assertFalse(selected[15])
        np.testing.assert_allclose(np.diff(adjusted[:15]), .3)

    def test_small_volume_rise_on_held_tone(self):
        t = np.arange(3200)/16000
        tone = np.sin(2*np.pi*250*t)
        tone[1600:] *= 1.05
        ring = residual_ring(np.column_stack([tone]*2), np.array([1600]),
                             np.ones(1), np.array([1.1025]), np.zeros(1),
                             np.array([.45]), strict=True)
        self.assertTrue(ring[0])

    def test_entry_consensus_needs_audio_and_matching_timbre(self):
        ticks = np.arange(0, 9, .4)
        x = np.zeros((9*16000, 2))
        t = np.arange(16000)/16000
        for a in (1, 4, 7):
            x[a*16000:(a+1)*16000] = np.sin(2*np.pi*220*t[:,None])
        events = [(s, .8) for s in (1., 1.2, 1.4, 4., 4.4, 7., 7.2, 7.4)]
        def apply(peaks):
            return repeated_entries(x, ticks, np.array(peaks), np.ones(len(peaks)), events)
        self.assertEqual(len(apply([])), len(events))
        self.assertIn(4.2, dict(apply([4.21])))
        x[64000:80000] = np.sin(2*np.pi*880*t[:,None])
        self.assertEqual(len(apply([4.21])), len(events))

    def test_repeat_with_two_centered_hits_and_a_real_rest(self):
        ticks = np.arange(17)*.52
        times = np.arange(33)*.26 + np.tile([.015, -.015], 17)[:33]
        selected = np.ones(len(times), dtype=bool)
        selected[[10, 20]] = False
        evidence = np.zeros_like(selected)
        evidence[10] = True
        chosen, protected, adjusted = steady_series(times, ticks, selected, evidence)
        self.assertTrue(chosen[10])
        self.assertFalse(chosen[20])
        self.assertTrue(protected[14:16].all())
        self.assertLess(np.std(np.diff(adjusted[5:17])), .01)

    def test_no_invented_attacks_or_straightening_sparse_syncopation(self):
        times = np.array([.17, .38, 1.21, 1.8, 2.1, 3.45, 4.1])
        selected = np.ones(len(times), dtype=bool)
        chosen, protected, adjusted = steady_series(
            times, np.arange(10)*.5, selected, selected)
        np.testing.assert_array_equal(chosen, selected)
        np.testing.assert_array_equal(adjusted, times)
        self.assertFalse(protected.any())

    def test_quiet_center_fill_between_wide_chords(self):
        positions = np.arange(7)*4800
        audio = np.zeros((7*4800, 2))
        tone = np.sin(2*np.pi*250*np.arange(2560)/16000)
        for i, at in enumerate(positions):
            channels = [.3, .3] if i in (2, 3) else [1, -1]
            audio[at:at+2560] = tone[:, None]*channels
        for gain in [1, .02]:
            np.testing.assert_array_equal(foreground_mask(audio*gain, positions),
                                          [1, 1, 0, 0, 1, 1, 1])
        audio[:, 1] = audio[:, 0]
        self.assertTrue(foreground_mask(audio, positions).all())

    def test_pick_over_unchanged_chord(self):
        t = np.arange(8000)/16000
        x = np.column_stack([np.sin(2*np.pi*200*t)]*2)
        x[4800:4928] += .05*np.sin(2*np.pi*4000*t[4800:4928,None])
        held, picked = pick_bursts(x, [2000, 4800])
        self.assertLess(held, 1.5)
        self.assertGreater(picked, 2)

    def exercise(self, bpm, patterns, *, skip_quiet=False):
        step = 60 / bpm
        duration = step * 4 * len(patterns) + 1
        audio = np.zeros((round(duration * 16000), 2))
        expected = []
        for bar, pattern in enumerate(patterns):
            for position in pattern:
                onset = .5 + step * (4 * bar + position)
                if not (skip_quiet and 0 < position < .5):
                    expected.append(onset)
                i = round(onset * 16000)
                u = np.arange(min(len(audio)-i, 16000)) / 16000
                gain = .25 if 0 < position < .5 else 1.
                wave = gain * np.sin(2*np.pi*220*u) * np.exp(-6*u)
                audio[i:i+len(u)] += wave[:, None]
        times = np.arange(.5, duration, step)
        events = rhythm(audio, np.zeros((len(audio)//160, 3)), times)
        np.testing.assert_allclose([t for t, _ in events], expected, atol=.015)

    def test_count_through_rests(self):
        self.exercise(60, [[0, 1, 1.5, 3]]*4)

    def test_quiet_repeated_pick_stays_filtered(self):
        self.exercise(120, [[0, .25, .5, 1, 2]]*4, skip_quiet=True)

    def test_level_follows_recording_and_phrase(self):
        times = np.arange(80.)/2
        levels = np.tile([.9, .7, 1., .8], 20)
        levels[40:] *= .4
        floor = adaptive_floor(times, levels)
        self.assertGreater(floor[10], floor[-10])
        np.testing.assert_allclose(adaptive_floor(times, levels*.1), floor*.1)
        x = np.column_stack([levels, -levels]).repeat(800, axis=0)
        np.testing.assert_allclose(x*analysis_gain(x), x*.1*analysis_gain(x*.1))

    def test_ring_and_fresh_attack(self):
        t = np.arange(3200)/16000
        x = np.column_stack([np.sin(2*np.pi*330*t)*np.exp(-3*t)]*2)
        x[2400:] = x[2400:]*.05 + np.sin(2*np.pi*660*t[2400:,None])*.4
        detected = residual_ring(x, np.array([800,2400]), np.ones(2),
                                 np.full(2,.7), np.zeros(2), np.full(2,.5))
        np.testing.assert_array_equal(detected, [True, False])

    def test_model_cannot_restore_quiet_attacks(self):
        RATE = 16000
        audio = np.zeros((RATE*9, 2))
        for i in range(8):
            t = np.arange(RATE//2)/RATE
            start = RATE*i + RATE//2
            gain = .1 if i % 2 else 1.
            audio[start:start+len(t)] = (gain*np.sin(2*np.pi*330*t)*np.exp(-6*t))[:, None]
        events = rhythm(audio, np.ones((900, 3)), np.arange(.5, 9., 1))
        np.testing.assert_allclose([t for t, _ in events], [.5, 2.5, 4.5, 6.5], atol=.015)

    def test_triplets(self):
        self.exercise(120, [[0, 1/3, 2/3, 2, 3]]*4)

    def test_missing_pick_during_sustain_and_change_of_pattern(self):
        phrase = [0, .25, .5, 1, 2]
        self.exercise(120, [phrase]*3 + [[0, .5, 1, 2], [], [0, 1.5, 3]], skip_quiet=True)
