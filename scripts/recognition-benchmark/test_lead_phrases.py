import unittest
from types import SimpleNamespace
from unittest.mock import patch

import numpy as np
from lead_phrases import (
    _octave_continuity,
    _segment_path,
    collect_strums,
    follow,
    joint_attacks,
    joint_hands,
    joint_score,
    octave_evidence,
    octave_streams,
    parallel_voice,
    project_pairs,
    recover_parallel_voice,
    recover_solo_attacks,
    reunite_grips,
    ridges,
    verify_solo,
)


def row(t, p=69):
    return (
        SimpleNamespace(time=t, notes=[(t, t + 0.1, p, 0.5)], score=np.ones(88)),
        0,
        0,
    )


class TestLeadPhrases(unittest.TestCase):
    def test_reunite_playable_doubling_keeps_notes_and_independent_lead(self):
        times = [.1, .3, .5, .7]
        rhythm = [(t, t+.15, p, .6) for t in times for p in (43, 50, 55)]
        solo = [(t+.01, t+.15, 62, .5) for t in times]
        independent = (.9, 1.2, 64, .65)
        merged, remaining = reunite_grips((rhythm, [*solo, independent]), .5)
        self.assertEqual(remaining, [independent])
        self.assertEqual([n[0] for n in merged if n[2] == 62], times)
        self.assertEqual(len(merged), len(rhythm)+len(solo))
        self.assertEqual(reunite_grips((rhythm, solo), .5, [solo[1]])[1], solo)
        displaced = [(t+.08, end, p, v) for t, end, p, v in solo]
        self.assertEqual(reunite_grips((rhythm, displaced), .5)[1], displaced)

    def test_shared_chord_pitch_requires_upper_attack(self):
        peaks = np.arange(10, 110, 20)
        roots = np.array([9, 9, 12, 9, 9])
        strengths = np.ones((5, 53))
        upper = np.ones((5, 53))
        spectrum = np.zeros((5, 87))
        spectrum[:, 67-24] = 1
        anchors = {int(k): ((55, 67), 45, strengths[i])
                   for i, k in enumerate(peaks) if i != 2}
        def check():
            _octave_continuity(anchors, peaks, roots, np.ones((5, 41)),
                               strengths, upper, spectrum, .5)
        upper[2, 67-36] = 0
        check()
        self.assertNotIn(50, anchors)
        upper[2, 67-36] = 1
        check()
        self.assertEqual(anchors[50][0], (55, 67))
        del anchors[50]
        upper[2, 67-36] = 0
        partials = np.zeros((5, 41))
        partials[2, 55-36] = .6
        _octave_continuity(anchors, peaks, roots, np.ones((5, 41)),
                           strengths, upper, spectrum, .5, partials)
        self.assertEqual(anchors[50][0], (55, 67))
        hands = ([(.5, 55, .7)], [])
        with patch("lead_phrases.parallel_voice", return_value={50: anchors[50]}):
            recover_parallel_voice(hands, [], {}, .5)
        self.assertEqual([n[1] for n in hands[0]], [48, 60])
        self.assertEqual([n[1] for n in hands[1]], [55, 67])

    def test_inner_voice_requires_measured_attacks_and_independent_motion(self):
        obs = {"stereo": np.zeros((32000, 2)), "onset": np.zeros((200, 88)),
               "frame": np.zeros((200, 88))}
        peaks = np.arange(10, 170, 20)
        for k in peaks:
            for p in (45, 52, 57, 61, 73):
                obs["onset"][k, p-21] = obs["frame"][k, p-21] = .9
        spectrum = np.zeros((len(peaks), 87))
        spectrum[:, 73-24] = 1
        with patch("lead_phrases._pitch_spectrum", return_value=spectrum):
            self.assertFalse(parallel_voice(obs, .5))
            for k in peaks[4:]:
                for x in (obs["onset"], obs["frame"]):
                    x[k] = 0
                    for p in (47, 54, 59, 61, 73):
                        x[k, p-21] = .9
            obs["onset"][peaks[2], 61-21] = 0
            found = parallel_voice(obs, .5)
            self.assertNotIn(peaks[2], found)
            self.assertEqual(found[10][0], (61, 73))
            spectrum[:] = 0
            self.assertFalse(parallel_voice(obs, .5))

    def test_inner_voice_does_not_replace_an_independent_lead(self):
        hands = ([(.2, 45, .7)], [(.2, 69, .7)])
        evidence = {20: ((61, 73), 45, np.ones(53))}
        with patch("lead_phrases.parallel_voice", return_value=evidence):
            self.assertFalse(recover_parallel_voice(hands, [], {}, .5))
            self.assertEqual(hands[1], [(.2, 69, .7)])
            hands[1].clear()
            self.assertEqual(recover_parallel_voice(hands, [], {}, .5), {.2: (61, 73)})
            self.assertEqual([n[1] for n in hands[0]], [45, 52, 57])
            self.assertEqual([n[1] for n in hands[1]], [61, 73])

    def test_recover_lead_between_strums_only_with_independent_evidence(self):
        obs = {"role_wave": np.ones((16000, 2)), "onset": np.zeros((100, 88)),
               "frame": np.zeros((100, 88))}
        pitch, confidence, energy = np.full(50, 64.), np.ones(50), np.ones(50)
        contour = pitch, confidence, energy
        hands = ([(.1, 42, .6), (.6, 42, .6)], [])
        obs["frame"][30:40, 43] = .8
        pitch[:15] = 62
        self.assertFalse(recover_solo_attacks(hands, [], obs, contour))
        obs["onset"][30, 43] = .6
        self.assertFalse(recover_solo_attacks(hands, [(.32, .5, 60, .5)], obs, contour))
        self.assertEqual(recover_solo_attacks(hands, [], obs, contour), {.3: (64,)})
        self.assertFalse(recover_solo_attacks(hands, [], obs, contour))
        self.assertEqual(len(hands[1]), 1)
        hands[1].clear()
        pitch[:] = 64
        self.assertFalse(recover_solo_attacks(hands, [], obs, contour))
        energy[:15] = .1
        hands[0].append((.31, 64, .5))
        self.assertFalse(recover_solo_attacks(hands, [], obs, contour))

    def test_solo_verification_only_moves_existing_fresh_attacks(self):
        wave = np.ones((16000, 2), dtype="f")
        keys = [41, 48, 60]
        rows = [(.2, keys, {})]
        volume = np.ones(50)
        volume[:10] = .1
        with patch("solo_contour.track") as track:
            for pitch, gain, expected in [(60, volume, True), (62, volume, False),
                                          (60, np.ones(50), False)]:
                track.return_value = (np.full(50, pitch), np.ones(50), gain)
                route = [(keys, [])]
                result = verify_solo(rows, route, wave, [])
                self.assertEqual(result, {.2: (60,)} if expected else {})
                self.assertEqual(route, [([41, 48], [60])] if expected else [(keys, [])])
            track.return_value = (np.full(50, 41), np.ones(50), volume)
            pair = [([41], [48, 60])]
            self.assertFalse(verify_solo(rows, pair, wave, []))
            self.assertEqual(pair, [([41], [48, 60])])

    def test_octave_needs_reattack_and_multiple_partials(self):
        t = np.arange(16000) / 16000
        def evidence(partials):
            x = sum(np.sin(2 * np.pi * 440 * n * t) for n in partials) * (t >= .2)
            return octave_evidence(np.column_stack((x, x)), np.array([.2, .6]),
                                   np.arange(68, 71))[:, 1]

        np.testing.assert_array_equal(evidence([1, 2]), [0, 0])
        hit, sustain = evidence([1, 2, 4, 6])
        self.assertGreater(hit, 0)
        self.assertEqual(sustain, 0)

    def test_octave_requires_independent_backing(self):
        times = np.arange(6) * .2
        evidence = np.zeros((6, 37))
        evidence[:, 17] = 1
        with patch("lead_phrases.octave_evidence", return_value=evidence):
            static = [{42, 49, 57}] * 6
            self.assertFalse(octave_streams(None, times, static, .5))
            changing = static[:3] + [{45, 52, 57}] * 3
            self.assertEqual(octave_streams(None, times, changing, .5), dict.fromkeys(range(6), 57))

    def test_projection_preserves_other_hand_and_respects_conflicts(self):
        keys = [43, 50, 57]
        rows = [(1., keys, dict.fromkeys(keys, (.8, 0.)))]
        route = [(keys, [])]
        attacks = {1.: {}}
        pair = {1.01: (57, 69)}
        self.assertFalse(project_pairs(rows, route, pair, attacks, [(1.02, 1.2, 65)]))
        self.assertEqual(route, [(keys, [])])
        self.assertEqual(project_pairs(rows, route, pair, attacks, []), pair)
        self.assertEqual(route, [([43, 50], [57, 69])])
        self.assertEqual(attacks[1.], {57: 101, 69: 101})

    def test_segment_path_matches_brute_force(self):
        from itertools import product

        emission = np.array([[2., 0.], [1., 2.], [0., 3.], [2., 1.]])
        transition = np.log([[.2, .8], [.7, .3]])
        duration = np.log([[.3, .7], [.1, .9], [.8, .2], [.4, .6]])
        options = []
        for lengths in ((1, 1, 1, 1), (2, 1, 1), (1, 2, 1), (1, 1, 2), (2, 2)):
            for states in product((0, 1), repeat=len(lengths)):
                path = np.repeat(states, lengths)
                value = emission[np.arange(4), path].sum()
                value += duration[np.cumsum(lengths)-1, np.array(lengths)-1].sum()
                value += transition[list(states[:-1]), list(states[1:])].sum()
                options.append((value, path.tolist()))
        self.assertEqual(_segment_path(emission, transition, duration).tolist(), max(options)[1])

    def test_joint_silence_and_reproducibility(self):
        ticks = np.arange(6) / 2
        ctx = SimpleNamespace(ticks=ticks, times=ticks, count=4, phase=0,
                              chords=np.zeros(len(ticks), dtype=int))
        obs = {"frame": np.zeros((300, 88)), "onset": np.zeros((300, 88)),
               "stereo": np.zeros((48000, 2), dtype="f"),
               "joint_bass": np.zeros(132300, dtype="f")}
        first = joint_score(obs, ctx)
        second = joint_score(obs, ctx)
        experimental = joint_score(dict(obs, joint_double_stops=True), ctx)
        self.assertTrue(experimental["double_stops"])
        self.assertFalse(experimental["pairs"])
        self.assertFalse(first["double_stops"])
        for k in first:
            np.testing.assert_array_equal(first[k], second[k])
        for key in ("lead", "bass"):
            self.assertTrue(np.all(first[key] == -1))
        self.assertFalse(np.any(joint_attacks(obs, first)["onset"]))

    def test_joint_split_preserves_attacks_and_inner_voice(self):
        score = {"lead": np.array([61, 62, 63]), "chord": np.zeros(3, dtype=int),
                 "time": np.array([0., .1, .2]), "ratio": np.ones((3, 53)),
                 "pattern": np.ones(3), "bass": np.full(3, 36), "confidence": np.ones(3)}
        rows = [(.1, [40, 47, 62, 64], {})]
        self.assertEqual(joint_hands(rows, score, [(rows[0][1], [])]), [([40, 47, 64], [62])])
        obs = {"onset": np.zeros((30, 88))}
        obs["onset"][10, 41] = .4
        result = joint_attacks(obs, score)["onset"]
        self.assertEqual(np.count_nonzero(result), 1)
        self.assertGreater(result[10, 41], obs["onset"][10, 41])

    def test_keep_simultaneous_strums_and_merge_only_alternating(self):
        for t, expected in [(2.25, 2), (2.5, 0)]:
            parts = [[row(2.0), row(2.25), row(3.5)], [], [], [row(t), row(3.0)]]
            modes = ["pick", "strum", "pick"]
            collect_strums(
                parts, [{"bars": [1]}], ["strum"] * 3, modes, np.arange(13) * 0.5, 4
            )
            self.assertEqual(len(parts[3]), expected)
            self.assertEqual(len(parts[0]) + len(parts[3]), 5)
            self.assertEqual(modes[1], "strum" if expected else "rest")

    def test_both_voices_can_share_a_pitch(self):
        axis = np.arange(9) * 0.5
        main = [(t, t + 0.25, p) for t in np.arange(0, 2, 0.25) for p in (45, 52, 64)]
        for level, count in [(0.85, 3), (0.25, 2)]:
            rows = [row(0.5, 62), row(1.5, 67)]
            with patch(
                "lead_phrases.ridges", return_value=[(1.0, 1.4, 64, level, 0.7)]
            ):
                follow(
                    rows,
                    [],
                    main,
                    [{"time": np.array([1.0])}],
                    axis,
                    4,
                    ["pick", "pick"],
                )
            self.assertEqual(len(rows), count)
        self.assertEqual(len(main), 24)

    def test_real_pitch_rise_and_decay(self):
        waveform = np.zeros(32000)
        audio = np.sin(2 * np.pi * 440 * np.arange(6400) / 16000)
        waveform[8000:14400] = audio
        frame = np.zeros((200, 88))
        frame[50:180, 48] = 0.9
        density = np.zeros_like(frame)
        density[50, 48] = 0.8
        layer = {
            "frame": frame,
            "continuous": density,
            "time": np.array([0.5]),
            "waveform": waveform,
        }
        for volume in (1, 0.01):
            layer["waveform"] = volume * waveform
            notes = list(ridges(layer))
            self.assertEqual(len(notes), 1)
            self.assertEqual(notes[0][2], 69)
            self.assertAlmostEqual(notes[0][1], 0.9, delta=0.08)
        frame[:, 48] = 0.9
        self.assertFalse(list(ridges(layer)))

    def test_gap_requires_independent_motion(self):
        for pitch, expected in [(69, {}), (71, {1: 0})]:
            parts = [[row(2.0), row(3.5)], [], [], [row(2.5), row(3.0)]]
            modes = ["rest", "strum", "rest"]
            points = [(2.5, 2.7, 69, 0.9, 0.8), (2.75, 3, pitch, 0.9, 0.8)]
            with patch("lead_phrases.ridges", return_value=points):
                freed = collect_strums(
                    parts,
                    [{"bars": [1]}],
                    ["strum"] * 3,
                    modes,
                    np.arange(13) * 0.5,
                    4,
                    [{}],
                )
            self.assertEqual(freed, expected)
            self.assertEqual(len(parts[3]), 0 if expected else 2)
