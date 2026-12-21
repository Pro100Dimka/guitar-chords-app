"""Run with the stems venv. Synthetic evidence, no network or training labels."""
import json
from pathlib import Path
import tempfile
import unittest
import xml.etree.ElementTree as ET

import numpy as np

from fretboard import hand, solve, STANDARD, candidates, choose_positions
from fretboard import decode_pattern, stroke_pattern
from notation import articulation, notate
from pulse import clock, PPQ
from score import save, validate


def pulse(meter, pickup=0):
    beat = np.zeros(1200)
    down = np.zeros_like(beat)
    beat[10::25] = 1
    down[10+25*pickup::25*meter] = 1
    return clock((beat, down, beat, down), 24., .2)


def note(t, end, midi, string):
    return dict(midi=midi, strength=.8, onset=.9, gain=4., start=t, end=end,
                string=string, fret=midi-STANDARD[6-string], techniques=[], kind="single")


class TestScore(unittest.TestCase):
    def test_joint_onset_excludes_octave_and_late_string(self):
        from fretboard import joint_features
        frames = np.zeros((40, 177))
        frames[:, 0] = np.arange(40)*.01
        rows = np.array([10, 11, 13, 23])
        pitches = np.array([40, 52, 47, 55])
        evidence = np.zeros((4, 58))
        evidence[:, :2] = .7
        scores = joint_features(frames, rows, pitches, evidence)
        self.assertGreater(scores[0, 0], 0)
        self.assertAlmostEqual(scores[0, 0], scores[0, 1])
        self.assertGreater(scores[0, 5], 0)
        self.assertEqual(scores[3, 1], 0)
        self.assertEqual(scores[0, 2], 0)
        self.assertGreater(scores[0, 3], 0)
        self.assertTrue(np.isfinite(scores).all())

    def test_repeat_requires_matching_pitch_in_an_earlier_chord(self):
        from fretboard import repeated_candidates
        groups = [[dict(start=t, midi=p) for p in pitches] for t, pitches in
                  ((.2, (47, 52)), (.5, (52, 59)), (.7, (47, 59)), (1., (55, 59)))]
        mask = repeated_candidates(groups, np.array([.2, .25, .5, .7, .8, 1., 1.9]),
                                   np.array([47, 47, 52, 55, 59, 55, 59]))
        np.testing.assert_array_equal(mask, [False, False, True, False, True, False, False])
        self.assertFalse(repeated_candidates([g[:1] for g in groups], np.array([.6]),
                                             np.array([47])).any())

    def test_weak_repluck_above_decaying_detuned_string(self):
        from fretboard import repeat_features
        t = np.arange(16000)/16000
        ringing = np.sin(2*np.pi*222*t)*np.exp(-t*.8)
        pluck = .2*np.cos(2*np.pi*222*t)*(t >= .5)
        other = .15*np.sin(2*np.pi*330*t)*(t >= .5)

        def change(x):
            return repeat_features(x, np.array([.5]), np.array([57]))[0, 0]

        renewed = change(ringing+pluck)
        self.assertGreater(renewed, .05)
        for x in (ringing, ringing+other, ringing*(1+.2*np.sin(2*np.pi*5*t))):
            self.assertLess(change(x), .3*renewed)
        self.assertAlmostEqual(change((ringing+pluck)*.01), renewed, places=6)

    def test_sustain_prediction_batch_boundaries(self):
        from fretboard import repeat_features
        times = np.linspace(0, 1, 131)
        tones = np.full(len(times), 52)
        audio = np.sin(2*np.pi*165*np.arange(16000)/16000)
        features = repeat_features(audio, times, tones)
        self.assertTrue(np.isfinite(features).all())
        np.testing.assert_allclose(features[125:], repeat_features(audio, times[125:], tones[125:]))
        self.assertFalse(repeat_features(np.zeros(16000), times, tones).any())

    def test_complex_onset_distinguishes_repluck_from_steady_tone(self):
        from fretboard import onset_curve
        t = np.arange(16000)/16000
        steady = np.sin(2*np.pi*223*t)
        reset = steady.copy()
        reset[8000:] *= -1
        a, b = [onset_curve(x)[117:134, 0].max() for x in (steady, reset)]
        self.assertGreater(b, 3*a)
        np.testing.assert_allclose(onset_curve(.002*reset), onset_curve(reset),
                                   rtol=.001, atol=.0001)

    def test_attack_context_edges_and_silence(self):
        from fretboard import attack_context
        features = attack_context(np.zeros(16000), np.array([0., .5, 1.]),
                                  np.array([34, 60, 88]))
        self.assertEqual(features.shape, (3, 24))
        self.assertTrue(np.all(features == 0))

    def test_repeated_strums_join_roll_but_keep_real_repick(self):
        grid = pulse(3)
        notes = []
        for bar in range(5):
            for beat in (.25, .5, .75, 1.):
                t = .2+bar*1.5+beat
                notes.extend([note(t-.045, t+.12, 40, 6),
                              note(t-.034, t+.12, 47, 5)])
                notes.append(note(t+.05 if bar == 2 else t-.024,
                                  t+.12, 52, 4))
        # A second pick on the same string cannot be part of a roll.
        notes.append(note(3.7+.055, 3.82, 40, 6))
        notes.sort(key=lambda n: n["start"])
        notate(notes, grid)
        rolled = [n for n in notes if 3.4 <= n["start"] <= 3.51]
        self.assertEqual(len(rolled), 3)
        self.assertEqual(len({n["tick"] for n in rolled}), 1)
        picked = [n for n in notes if 3.65 <= n["start"] < 3.8 and n["string"] == 6]
        self.assertEqual(len({n["tick"] for n in picked}), 2)

    def test_regular_picking_cannot_fill_silent_gap(self):
        from fretboard import recover_picking_gaps
        events = [dict(start=.18*i, midi=45+i%3) for i in range(1, 15) if i != 7]
        frames = np.zeros((300, 177))
        frames[:, 0] = np.arange(300)*.01
        frames[126, 46+68] = .9
        frames[126:135, 46-20] = .9
        self.assertEqual(recover_picking_gaps(np.zeros(48000), frames, events), events)

    def test_syncopated_cycle_distinguishes_hole_and_rest(self):
        times = np.array([2*i+s for i in range(6) for s in (0, .375, .75, 1, 1.5, 1.75)
                          if not (i == 2 and s == .75)])
        sizes = np.full(len(times), 3)
        votes = stroke_pattern(times, sizes, [4.5, 4.75])
        self.assertEqual(votes, {4.5: 0., 4.75: 1.})
        self.assertFalse(stroke_pattern(times, np.ones(len(times)), [4.75]))

    def test_rhythm_alone_cannot_generate_a_stroke(self):
        frames = np.zeros((1200, 177))
        frames[:, 0] = np.arange(len(frames))*.01
        events = [dict(start=t, frame=round(t*100), midi=m)
                  for t in np.arange(.25, 11., .25) if t != 5.
                  for m in (40, 47, 52)]
        self.assertEqual(decode_pattern(np.zeros(12*16000), frames, events,
                                        {(500, 47): 2.}), events)

    def test_anchor_tracks_partial_strokes_without_holding_the_sound(self):
        from fretboard import grip_anchors

        full = (None, tuple((dict(midi=m, start=.1), s, f, False)
                            for m,s,f in [(45,1,0), (52,2,2), (57,3,2)]), ())
        partial = (full, ((dict(midi=57, start=.3), 2, 7, False),), ())
        anchors = grip_anchors(partial, .5)
        self.assertEqual(anchors[57][:2], (2,7))
        self.assertEqual(anchors[52][:2], (2,2))
        self.assertFalse(grip_anchors(partial, 1.2))

    def test_stroke_features_use_relative_levels_and_zero_padded_edges(self):
        from fretboard import stroke_spectrum, stroke_features, STROKE_WEIGHTS

        t = np.arange(3200)/16000
        audio = np.sin(2*np.pi*220*t)
        times = np.linspace(0, .2, 131)
        pitches = np.full(len(times), 57)
        x = stroke_spectrum(audio, times, pitches)
        self.assertTrue(np.isfinite(x).all())
        self.assertTrue(np.allclose(x, stroke_spectrum(.001*audio, times, pitches)))
        self.assertEqual(x[-1,0], 0.)
        self.assertGreater(x[64,0], .9)
        frames = np.zeros((20,177))
        frames[5, 57+68] = .8
        frames[5:15, 57-20] = .7
        rows, midi, features = stroke_features(frames)
        self.assertEqual((rows.tolist(), midi.tolist()), ([5], [57]))
        self.assertEqual(features.shape[1]+x.shape[1]+1, len(STROKE_WEIGHTS))

    def test_chord_rescoring_leaves_picking_alone(self):
        from fretboard import rescore_strokes

        notes = [dict(start=i*.10, midi=50+i) for i in range(12)]
        self.assertIs(rescore_strokes(None, None, notes), notes)

    def test_stroke_flux_ignores_sustain_and_vibrato_at_any_volume(self):
        from fretboard import stroke_transient

        t = np.arange(16000)/16000
        noise = np.random.default_rng(108).normal(size=480)*np.hanning(480)
        for frequency in (110, 220, 440):
            for depth in (0., 1.4):
                tone = np.sin(2*np.pi*frequency*t+depth*np.sin(10*np.pi*t))
                for volume in (.001, .25):
                    self.assertFalse(stroke_transient(volume*tone, .5))
                    pick = tone.copy()
                    pick[8000:8480] += noise
                    self.assertTrue(stroke_transient(volume*pick, .5))

    def test_chord_run_confirms_partial_stroke_without_forcing_direction(self):
        notes = []
        for t in (.2, .5, .8, 1.1, 1.4):
            # A partial strike between broader, non-monotonic onsets.
            notes.extend([note(t, t+.2, 52, 4), note(t, t+.2, 59, 2)])
            if t != .8:
                notes.append(note(t+.02, t+.2, 55, 3))
        audio = np.zeros(32000)
        articulation(audio, notes, mobile=True)
        self.assertEqual(notes[6]["kind"], "simultaneous")
        audio[12800:13280] = np.random.default_rng(31).normal(size=480)
        articulation(audio, notes, mobile=True)
        self.assertEqual(notes[6]["kind"], "strum")
        self.assertNotIn("direction", notes[6])
        self.assertEqual(len(notes), 14)

    def test_harmonic_lock_needs_both_phase_and_spectral_evidence(self):
        from fretboard import reject_locked_partials

        t = np.arange(16000)/16000
        pair = [dict(midi=57, start=.25, level=.85), dict(midi=69, start=.25, level=.6)]
        x = (t >= .25)*(np.sin(2*np.pi*220*t)+.4*np.sin(2*np.pi*440*t))
        self.assertEqual(reject_locked_partials(x, pair, None), pair[:1])
        independent = x+.3*(t >= .25)*np.sin(2*np.pi*880*t)
        self.assertEqual(reject_locked_partials(independent, pair, None), pair)
        drifting = (t >= .25)*(np.sin(2*np.pi*220*t)+.4*np.sin(2*np.pi*446*t))
        self.assertEqual(reject_locked_partials(drifting, pair, None), pair)

    def test_second_stroke_needs_new_sound_on_each_string(self):
        from fretboard import repeat_strokes

        t = np.arange(16000)/16000
        frames = np.zeros((100, 177))
        frames[:, 0] = np.arange(100)*.01
        pitches = (55, 61, 68)
        events = [dict(start=.2, midi=p) for p in pitches]
        held = np.zeros_like(t)
        struck = np.zeros_like(t)
        for pitch in pitches:
            frames[20:, pitch-20] = .7
            frames[39, pitch+68] = .55
            phase = 2*np.pi*440*2**((pitch-69)/12)*t
            held += np.sin(phase)
            struck += np.sin(phase+2*(t >= .39)*(pitch != pitches[-1]))
        self.assertEqual(repeat_strokes(held, frames, events), events)
        for volume in (1., .002):
            result = repeat_strokes(struck*volume, frames, events)
            self.assertEqual([n["midi"] for n in result[len(events):]], [55, 61])
            self.assertIs(type(result[-1]["frame"]), int)
            json.dumps(result, allow_nan=False)

    def test_partial_return_needs_two_independent_strings(self):
        from fretboard import repeat_strokes

        t = np.arange(16000)/16000
        frames = np.zeros((100, 177))
        frames[:, 0] = np.arange(100)*.01
        pitches = (55, 61, 68)
        events = [dict(start=start, midi=p) for start in (.2, .65) for p in pitches]
        for p in pitches:
            frames[20:, p-20] = .7
        for p in pitches[:2]:
            frames[39, p+68] = .55
        for hit in (0, 1, 2):
            x = sum(np.sin(2*np.pi*440*2**((p-69)/12)*t+2*(t >= .39)*(i < hit))
                    for i,p in enumerate(pitches))
            for volume in (1., .001):
                result = repeat_strokes(volume*x, frames, events)
                self.assertEqual([e["midi"] for e in result if e.get("recovered")],
                                 [55, 61] if hit == 2 else [])

    def test_ringing_string_vs_new_pick_at_constant_volume(self):
        from fretboard import stroke_residue, partial_reset

        t = np.arange(16000)/16000
        event = dict(midi=57, start=.4, level=.5, rise=.1)
        for volume in (.001, 1.):
            held = volume*np.sin(2*np.pi*220*t)
            picked = volume*np.sin(2*np.pi*220*t+2*(t >= .4))
            self.assertTrue(stroke_residue(held, event, True))
            self.assertFalse(stroke_residue(held, event, False))
            self.assertFalse(stroke_residue(picked, event, True))
            self.assertFalse(partial_reset(held, 57, 6400, {57, 61}))
            self.assertTrue(partial_reset(picked, 57, 6400, {57, 61}))

    def test_octave_needs_independent_phase_motion(self):
        from fretboard import independent_octave

        t = np.arange(16000)/16000
        for frequency, separate in ((440, False), (447, True)):
            x = (np.sin(2*np.pi*220*t)+.6*np.sin(2*np.pi*frequency*t+2*(t >= .4))
                 +.3*(t >= .4)*np.sin(4*np.pi*frequency*t))
            self.assertEqual(independent_octave(x, 69, .4), separate)

    def test_damped_noise_between_chords_does_not_remove_quiet_tone(self):
        from fretboard import ringing_strokes

        frames = np.zeros((100, 177))
        frames[:, 0] = np.arange(100)*.01
        events = [dict(start=i/100, frame=i, midi=m, level=.5)
                  for i in (20,40,60) for m in ((57,) if i == 40 else (52,55))]
        noise = np.zeros(16000)
        noise[6400:6656] = np.random.default_rng(123).normal(size=256)
        tone = np.sin(2*np.pi*220*np.arange(16000)/16000)
        for volume in (1., .001):
            self.assertEqual(len(ringing_strokes(volume*noise, frames, events)), 4)
            self.assertEqual(ringing_strokes(volume*tone, frames, events), events)
            self.assertEqual(ringing_strokes(volume*noise, frames, events[2:3]), events[2:3])

    def test_subdivision_alone_cannot_generate_an_attack(self):
        from fretboard import between_strokes

        frames = np.zeros((100, 177))
        frames[:, 0] = np.arange(100)*.01
        t = np.arange(16000)/16000
        shape = {55, 61}
        before, after = [dict(start=.2)], [dict(start=.6)]
        for p in shape:
            frames[:, p-20] = .65
            frames[40, p+68] = .75
        held = sum(np.sin(2*np.pi*440*2**((m-69)/12)*t) for m in shape)
        self.assertFalse(between_strokes(held, frames, before, after, shape))
        hit = held*(t >= .4)
        self.assertEqual({e["midi"] for e in between_strokes(
            hit, frames, before, after, shape)}, shape)
        frames[40, 61+68] = 0
        self.assertFalse(between_strokes(hit, frames, before, after, shape))

    def test_delayed_outer_string_requires_matching_grip(self):
        from notation import playing_groups

        grip = [(45, 5), (52, 4), (56, 3)]
        first = [note(t, t+.15, m, s) for (m, s), t in zip(grip, (.2, .21, .27))]
        self.assertEqual(len(playing_groups(first)), 2)
        next_grip = [note(.6, .8, m, s) for m, s in grip]
        self.assertEqual([len(g) for g in playing_groups(first+next_grip)], [3, 3])
        next_grip[2]["midi"] += 1
        self.assertEqual([len(g) for g in playing_groups(first+next_grip)], [2, 1, 3])

    def test_weak_bass_requires_independent_new_partials(self):
        from fretboard import forward_bass_pick
        from unittest.mock import patch
        times = [i*.2 for i in range(10)]
        groups = [[dict(midi=45 if i % 3 == 0 else 64, onset=.8)] for i in range(10)]
        event = dict(frame=4, midi=59, level=.45, onset=.5)
        frames = np.zeros((20,177))
        frames[4,68+45] = .4
        for low, high, expected in [([2,5,3,0,0],[10,1,0,0,0],45),
                                    ([0,5,0,0,0],[10,1,0,0,0],59),
                                    ([2,5,3,0,0],[10,5,3,0,0],59)]:
            with patch("fretboard.partials", side_effect=[low,high]):
                result = forward_bass_pick(None, frames, groups, times, 0, event)
                self.assertEqual(result["midi"], expected)

    def test_picking_period_is_measured_from_audio_events(self):
        from fretboard import forward_bass_pick, picking_cycles
        for count, bass, period, offset in [(2, 40, .51, .25), (5, 43, .84, 3.7),
                                             (7, 46, 1.19, 14.2), (9, 50, 1.31, 2.1)]:
            with self.subTest(count=count, bass=bass):
                times = [offset + j*period/count for j in range(3*count+1)]
                groups = [[dict(midi=bass if j % count == 0 else bass+16, onset=.85)]
                          for j in range(len(times))]
                self.assertIn((0, 2*count, 3*count), list(picking_cycles(times, count, centered=True)))
                event = dict(frame=4, midi=bass+16, level=.48, onset=.4)
                groups[0] = [event]
                frames = np.zeros((16, 177))
                frames[4, bass+68] = .45
                pcm = np.zeros(round(offset*16000)+1601)
                t = np.arange(1600)/16000
                phase = 2*np.pi*440*2**((bass-69)/12)*t
                pcm[-1601:-1] = .1*(np.sin(phase)+np.sin(2*phase)+np.sin(3*phase)
                                    +np.sin(phase*2**(16/12)))
                result = forward_bass_pick(pcm, frames, groups, times, 0, event)
                self.assertEqual(result["midi"], bass)
                self.assertIs(forward_bass_pick(pcm*0, frames, groups, times, 0, event), event)
                times[-1] += period*.45
                self.assertIs(forward_bass_pick(pcm, frames, groups, times, 0, event), event)

    def test_pulse(self):
        for meter in (3, 4, 5):
            grid = pulse(meter,1)
            self.assertEqual(grid["bpm"],120)
            self.assertEqual(grid["meter"],[meter,4])
            self.assertTrue(grid["bars"][0]["pickup"])
            self.assertEqual(grid["bars"][0]["ticks"],PPQ)
            self.assertEqual(grid["bars"][1]["beats"][0],.7)
            self.assertEqual(len(grid["alternatives"]),3)
        self.assertIsNone(clock([np.zeros(180)]*4,3.6,0))

    def test_exact_bar_end_does_not_create_an_empty_measure(self):
        for step in (20, 25, 31):
            for meter, pickup in ((4, 0), (3, 1), (5, 2)):
                with self.subTest(step=step, meter=meter, pickup=pickup):
                    frames = 10 + (16*meter + pickup)*step
                    beat = np.zeros(frames)
                    down = np.zeros_like(beat)
                    beat[10::step] = 1
                    down[10+pickup*step::meter*step] = 1
                    features = (beat, down, beat, down)
                    grid = clock(features, frames/50, .2)
                    self.assertEqual(grid["meter"], [meter, 4])
                    self.assertEqual(len(grid["bars"]), 16 + bool(pickup))
                    self.assertAlmostEqual(grid["bars"][-1]["beats"][-1], frames/50)
                    self.assertGreaterEqual(grid["bars"][-1]["beats"][-1], frames/50)

                    # A real downbeat on the last frame starts a new measure.
                    beat[-1] = down[-1] = 1
                    grid = clock(features, frames/50, .2)
                    self.assertEqual(len(grid["bars"]), 17 + bool(pickup))
                    self.assertEqual(grid["bars"][-1]["beats"][0], (frames-1)/50)

    def test_quiet_lead_and_tempo_change(self):
        beat = np.zeros(1800)
        down = np.zeros_like(beat)
        indices = list(range(10,810,25))+list(range(810,1800,30))
        beat[indices] = 1
        down[indices[::4]] = 1
        grid = clock((beat,down,beat,down),36.,.2)
        self.assertEqual(grid["bars"][2]["bpm"],120)
        self.assertEqual(grid["bars"][-3]["bpm"],100)

    def test_grips(self):
        self.assertEqual(hand((1,3,3,2,1,1))[0],3)
        self.assertIsNone(hand((1,0,1,2,3,4)))
        self.assertIsNone(hand((1,8,0,0,0,0)))
        self.assertTrue(hand((0,0,0,0,0,0)))

    def test_quiet_ridge_needs_independent_harmonics(self):
        from fretboard import quiet_picks

        frames = np.zeros((100, 177))
        frames[:, 0] = np.arange(100)*.01
        frames[20:45, 57-20] = .31
        frames[20, 57+68] = .72
        t = np.arange(16000)/16000
        def tone(h):
            return (t >= .2)*np.sin(2*np.pi*220*h*t)
        for scale in (.1, .0001):
            x = scale*(tone(1)+.3*tone(3))
            self.assertEqual([e["midi"] for e in candidates(x, frames)], [57])
            self.assertFalse(candidates(scale*tone(1), frames))
            self.assertFalse(candidates(scale*(tone(2)+tone(4)), frames))
            bass = [dict(start=.2, midi=45)]
            self.assertEqual(quiet_picks(x, frames, bass), bass)

    def test_short_partial_requires_placed_lower_note(self):
        from fretboard import distinct_attacks

        low = dict(start=.2, midi=45)
        high = dict(start=.2, midi=57, possiblePartialOf=45)
        self.assertEqual(distinct_attacks([high], None, None), [high])
        self.assertEqual(distinct_attacks([high, low], None, None), [low])
        self.assertEqual(distinct_attacks([dict(low, start=.1), high], None, None)[-1], high)

    def test_attack_and_release(self):
        t = np.arange(32000)/16000
        x = np.sin(2*np.pi*220*t)*.25
        frames = np.zeros((200,177))
        frames[:,0] = np.arange(200)*.01
        frames[20:120,57-20] = .8
        frames[[20,50,90],57+68] = .9
        frames[83:90,57-20] = .1
        attacks = candidates(x,frames)
        self.assertEqual([n["start"] for n in candidates(.01*x,frames)], [.2,.9])
        self.assertEqual([n["start"] for n in attacks],[.2,.9])
        setup, _, result = choose_positions(attacks,frames)
        self.assertEqual(len(result),2)
        self.assertLessEqual(result[0]["end"],.9)
        self.assertAlmostEqual(result[1]["end"],1.2)
        self.assertEqual(len(setup["tuning"]),6)

    def test_pick_after_precursor_and_ringing_repeat(self):
        t = np.arange(16000)/16000
        frames = np.zeros((100, 177))
        frames[:, 0] = np.arange(100)*.01
        frames[20:90, 57-20] = .82
        frames[[16, 20, 60], 57+68] = [.55, .92, .86]
        tone = np.sin(2*np.pi*220*t)
        x = tone*(t >= .2)
        self.assertEqual([e["frame"] for e in candidates(x, frames)], [20])
        # The fundamental stays constant while a fresh pick excites
        # both the second and third partials.
        x += .55*(t >= .6)*(np.sin(2*np.pi*440*t)+np.sin(2*np.pi*660*t))
        for volume in (1., .003):
            self.assertEqual([e["frame"] for e in candidates(volume*x, frames)], [20, 60])

    def test_ringing_octave_in_picking_pattern(self):
        from fretboard import verify_attacks

        t = np.arange(32000)/16000
        events = [dict(start=i*.25, midi=69, onset=.9, rise=.6, gain=4., strength=.85)
                  for i in range(1, 6)]
        events.insert(3, dict(start=.75, midi=57, onset=.78, rise=.2, gain=2., strength=.7))
        x = np.sin(2*np.pi*440*t)*(t >= .75)
        self.assertEqual(len(verify_attacks(x, events)), 5)
        x += .65*np.sin(2*np.pi*220*t)*(t >= .75)
        self.assertEqual(len(verify_attacks(x, events)), 6)

    def test_initial_attack_and_phase_reset(self):
        t = np.arange(16000)/16000
        frames = np.zeros((100, 177))
        frames[:, 0] = np.arange(100)*.01
        frames[:, 57-20] = .8
        frames[[0, 30, 60], 57+68] = .91
        # A detuned string rings through the middle model peak.
        x = np.sin(2*np.pi*221*t+2*(t >= .6))
        self.assertEqual([e["frame"] for e in candidates(x, frames)], [0, 60])

    def test_coupled_octaves(self):
        from fretboard import coupled_octaves

        t = np.arange(32000)/16000
        x = np.zeros_like(t)
        events = []
        for i in range(1, 6):
            start = i*.3
            segment = (t >= start) & (t < start+.15)
            x[segment] = np.sin(220*2*np.pi*t[segment])+np.sin(440*2*np.pi*t[segment])
            for midi in (57, 69):
                events.append(dict(start=start, frame=i*30, midi=midi, strength=.8))
        # The last octave also has a strong upper partial.
        x[segment] += np.sin(1320*2*np.pi*t[segment])
        kept = coupled_octaves(x, events)
        self.assertEqual([e["midi"] for e in kept], [57]*5+[69])

    def test_chord_recovery_needs_independent_audio(self):
        from fretboard import chord_repeats

        t = np.arange(32000)/16000
        frames = np.zeros((200, 177))
        frames[:, 0] = np.arange(200)*.01
        frames[80, 57+68] = .8
        frames[80:90, 57-20] = .5
        events = [dict(start=i/100, frame=i, midi=m)
                  for i in (40, 80, 120) for m in (50, 55, 57)
                  if (i, m) != (80, 57)]
        x = (t >= .8)*np.sin(2*np.pi*196*t)
        self.assertEqual(chord_repeats(x, frames, events), events)
        x += (t >= .8)*np.sin(2*np.pi*220*t)
        self.assertEqual(len(chord_repeats(x, frames, events)), len(events)+1)

    def test_partial_strokes_share_rhythm_without_filling_missing_strings(self):
        from notation import playing_groups

        grip = [(40,6), (47,5), (52,4), (56,3)]
        notes = []
        for i, strings in enumerate((grip[:3], grip[1:], grip, grip[:2], grip[1:])):
            for j,(m,s) in enumerate(strings):
                start = .2+i*.25+j*.011
                if i == 2 and j >= 2:
                    start += .04
                end = .2+i*.25+(.075 if j == 0 else .22)
                notes.append(note(start, end, m, s))
        original = [(n["start"], n["end"], n["string"], n["midi"]) for n in notes]
        self.assertEqual([len(g) for g in playing_groups(notes)], [3,3,4,2,3])
        articulation(np.zeros(32000), notes, mobile=True)
        notate(notes, pulse(4))
        self.assertEqual([(n["start"], n["end"], n["string"], n["midi"])
                          for n in notes], original)
        for i,g in enumerate(playing_groups(notes)[:-1]):
            self.assertEqual({(n["tick"], n["ticks"]) for n in g}, {(240*i,240)})

    def test_damped_stroke_leaves_rest_and_keeps_quiet_pick_separate(self):
        notes = [note(t+j*.01, t+.06, m, s) for t in (.2,.45,.7,.95)
                 for j,(m,s) in enumerate(((40,6),(47,5),(52,4)))]
        notes.append(note(1.2,1.3,64,1))
        articulation(np.zeros(32000), notes, mobile=True)
        rows = notate(notes, pulse(4))
        self.assertTrue(rows[0]["rests"])
        self.assertEqual({n["ticks"] for n in notes[:3]}, {60})
        self.assertEqual(notes[-1]["kind"], "single")

    def test_one_stroke_one_written_chord_keeps_physical_releases(self):
        strings = [(40, 6, .215), (47, 5, .18), (52, 4, .25), (56, 3, .23)]
        notes = [note(.2+i*.25+k*.022, .2+i*.25+length, m, s)
                 for i in range(7) for k, (m, s, length) in enumerate(strings)]
        times = [(n["start"], n["end"]) for n in notes]
        articulation(np.zeros(40000), notes, mobile=True)
        notate(notes, pulse(4))
        self.assertEqual([(n["start"], n["end"]) for n in notes], times)
        for i, n in enumerate(notes[:-4]):
            self.assertEqual((n["kind"], n["direction"]), ("strum", "down"))
            self.assertEqual((n["tick"], n["ticks"]), (240*(i//4), 240))
            self.assertAlmostEqual(n["physicalSeconds"], times[i][1]-times[i][0])

    def test_stroke_direction_ignores_tied_frames_and_protects_repluck(self):
        from notation import playing_groups
        notes = [note(t, t+.09, 60, s) for t, s in
                 [(.2, 2), (.2, 1), (.225, 3), (.25, 4), (.31, 4)]]
        articulation(np.zeros(16000), notes, mobile=True)
        self.assertEqual([len(g) for g in playing_groups(notes)], [4, 1])
        self.assertEqual(notes[0]["direction"], "up")
        notes[3]["string"] = 2
        self.assertEqual([len(g) for g in playing_groups(notes)], [3, 1, 1])

    def test_picking_overtone_needs_separate_partial_support(self):
        from phrases import review_picked_pairs
        notes = [note(.25*i, .25*i+.2, 45, 5) for i in range(1, 10)]
        high = note(1.25, 1.4, 57, 3)
        notes.insert(5, high)
        audio = np.zeros(40000)
        phase = 2*np.pi*110*np.arange(3200)/16000
        audio[20000:23200] = np.sin(phase)+.2*np.sin(2*phase)
        self.assertNotIn(high, review_picked_pairs(audio, notes))
        audio[20000:23200] += .08*np.sin(6*phase)
        self.assertIn(high, review_picked_pairs(audio, notes))
        audio *= 1e-3
        self.assertIn(high, review_picked_pairs(audio, notes))

    def test_rolled_chord_preserves_binary_run(self):
        notes = [note(.2+i*.125, .3+i*.125, 64, 1) for i in range(16)]
        notes.insert(3, note(.491, .59, 59, 2))
        notate(notes, pulse(4))
        self.assertEqual([e["tick"] for e in notes], [0, 120, 240, *range(240, 1920, 120)])
        self.assertEqual(notes[3]["start"], .491)

    def test_distinct_offbeat_survives_in_short_phrase(self):
        notes = [note(.2+i*.125, .3+i*.125, 64, 1) for i in range(8)]
        notes.insert(3, note(.505, .59, 59, 2))
        notate(notes, pulse(4))
        self.assertEqual([e["tick"] for e in notes], [0, 120, 240, 300, *range(360, 960, 120)])

    def test_two_attacks_straddling_pulse_are_not_both_pushed_late(self):
        notes = [note(.2+i*.25, .3+i*.25, 64, 1) for i in range(8)]
        notes[3] = note(.928, .95, 62, 1)
        notes.insert(4, note(.972, 1.15, 64, 1))
        notate(notes, pulse(4))
        self.assertEqual([n["tick"] for n in notes[2:6]], [480, 700, 740, 960])

    def test_transient_without_tonal_growth_is_not_a_second_string(self):
        from phrases import review_picked_pairs
        notes = [note(.25*i, .25*i+.2, 45, 5) for i in range(1, 10)]
        transient = dict(note(1.25, 1.33, 69, 1), strength=.5, rise=.15)
        notes.insert(5, transient)
        audio = np.zeros(40000)
        phase = 2*np.pi*110*np.arange(3200)/16000
        audio[20000:23200] = np.sin(phase)
        self.assertNotIn(transient, review_picked_pairs(audio, notes))
        transient["phaseReset"] = True
        self.assertIn(transient, review_picked_pairs(audio, notes))

    def test_repeated_strum_requires_local_energy_and_onset(self):
        from fretboard import strum_support

        frames = np.zeros((200, 177))
        frames[:, 0] = np.arange(200)*.01
        t = np.arange(32000)/16000
        events = []
        for i in (20, 50, 80, 110, 140):
            for pitch in (50, 55, 57):
                frames[i, pitch+68] = .74
                frames[i:i+7, pitch-20] = .32
                if pitch != 57:
                    events.append(dict(start=i/100, frame=i, midi=pitch))
        # A quiet third string is present at only one of the five strokes.
        x = .01*(t >= .8)*(t < .91)*np.sin(2*np.pi*220*t)
        added = [e for e in strum_support(x, frames, events) if e.get("strumSupport")]
        self.assertEqual([(e["frame"], e["midi"]) for e in added], [(80, 57)])
        frames[80, 57+68] = 0
        self.assertEqual(strum_support(x, frames, events), events)

    def test_regular_picking_retains_independent_quiet_string(self):
        from fretboard import check_picking

        frames = np.zeros((200, 177))
        frames[:, 0] = np.arange(200)*.01
        t = np.arange(32000)/16000
        events = [dict(start=i/100, frame=i, midi=57, strength=.9, rise=.6, level=.8)
                  for i in range(20, 180, 20)]
        events.insert(4, dict(start=.8, frame=80, midi=62, strength=.62, rise=.25, level=.6))
        x = (t >= .8)*np.sin(2*np.pi*220*t)
        self.assertEqual(len(check_picking(x, frames, events)), 8)
        x += .45*(t >= .8)*np.sin(2*np.pi*293.66*t)
        self.assertEqual(check_picking(x, frames, events), events)

    def test_stereo_octave_across_voicings(self):
        from fretboard import strum_support

        t = np.arange(32000)/16000
        for bass, interval in ((40, 7), (45, 8), (49, 6), (53, 9), (55, 10)):
            with self.subTest(bass=bass, interval=interval):
                frames = np.zeros((200, 177))
                frames[:, 0] = np.arange(200)*.01
                middle, high = bass+interval, bass+12
                events = []
                for i in (20, 50, 80, 110, 140):
                    for m in (bass, middle):
                        events.append(dict(start=i/100, frame=i, midi=m))
                        frames[:, m-20] = .6
                        frames[i, m+68] = .8
                frames[80, high+68] = .62
                frames[80:90, high-20] = .31
                phase = 2*np.pi*440*2**((bass-69)/12)*t
                low = np.sin(phase)
                upper = (t >= .8)*np.sin(2*phase)
                wide = np.column_stack((low, upper))
                mono = wide.mean(1)
                added = [e for e in strum_support(mono, frames, events, wide)
                         if e.get("innerOctave")]
                self.assertEqual([(e["frame"], e["midi"]) for e in added], [(80, high)])
                centered = np.column_stack((mono, mono))
                self.assertEqual(strum_support(mono, frames, events, centered), events)

    def test_grip_recovers_only_detected_playable_attacks(self):
        from fretboard import restore_grip_notes

        strings = [(40, 6), (47, 5), (52, 4), (56, 3)]
        notes = []
        for start in (.2, .6):
            for midi, string in strings:
                if start == .6 and string == 6:
                    continue
                n = note(start, start+.2, midi, string)
                notes.append(dict(n, frame=round(start*100), positions=[(6-string, n["fret"])]))
        self.assertEqual(restore_grip_notes(notes, notes), notes)
        weak = dict(start=.6, frame=60, gain=3., rise=.25, onset=.66, midi=40, ridgeEnd=.8)
        self.assertEqual(restore_grip_notes(notes+[dict(weak, onset=.2)], notes), notes)
        restored = restore_grip_notes(notes+[weak], notes)
        self.assertEqual(len(restored), 8)
        self.assertEqual(restored[-1]["string"], 6)
        # A later pick bounds the new note, never the existing one.
        occupied = notes+[dict(note(.75, .9, 41, 6), frame=75)]
        bounded = restore_grip_notes(notes+[weak], occupied)
        self.assertEqual(len(bounded), len(occupied)+1)
        self.assertEqual(bounded[-2]["end"], .75)
        self.assertEqual(bounded[-1], occupied[-1])
        busy = notes+[dict(note(.64, .9, 41, 6), frame=64)]
        self.assertEqual(restore_grip_notes(notes+[weak], busy), busy)

    def test_double_peak_does_not_cut_sustain_or_erase_repluck(self):
        from fretboard import distinct_attacks

        frames = np.zeros((100, 177))
        frames[20:29, 57+68] = .7
        t = np.arange(16000)/16000
        x = np.sin(2*np.pi*220*t)
        first = dict(note(.2,.28,57,3), frame=20, ridgeEnd=.6)
        second = dict(note(.28,.6,57,3), frame=28, gain=1.4, ridgeEnd=.6)
        merged = distinct_attacks([first.copy(),second], x, frames)
        self.assertEqual([n["end"] for n in merged], [.6])
        reset = np.sin(2*np.pi*220*t+2*(t >= .28))
        self.assertEqual(len(distinct_attacks([first,second], reset, frames)), 2)
        loud = dict(second, gain=4.)
        self.assertEqual(len(distinct_attacks([first.copy(), loud], x, frames)), 1)
        self.assertEqual(len(distinct_attacks([first, loud], reset, frames)), 2)
        picked = x * np.where(t < .28, 1., 2.)
        self.assertEqual(len(distinct_attacks([first, loud], picked, frames)), 2)
        frames[24, 57+68] = .1
        self.assertEqual(len(distinct_attacks([first,second], x, frames)), 2)

    def test_repeated_phrase_requires_local_attack_and_matching_partials(self):
        from phrases import supported_pick

        t = np.arange(32000)/16000
        frames = np.zeros((200, 177))
        frames[:, 0] = np.arange(200)*.01
        frames[80, 57+68] = .5
        frames[80:90, 57-20] = .45
        refs = [dict(start=s, string=3, fret=2, positions=[(3,2)]) for s in (.3, 1.3)]
        x = np.zeros_like(t)
        for s in (.3, 1.3):
            x += ((t >= s) & (t < s+.12))*np.sin(2*np.pi*220*t)
        def pick(audio):
            return supported_pick(audio, frames, 57, np.int64(75), np.int64(85), refs)
        self.assertIsNone(pick(x))
        self.assertIsNone(pick(x+(t >= .8)*np.sin(2*np.pi*440*t)*(t < .92)))
        x += .01*(t >= .8)*np.sin(2*np.pi*220*t)*(t < .92)
        restored = pick(x)
        self.assertEqual(restored["phraseMatches"], 2)
        self.assertEqual(restored["start"], .8)
        json.dumps(restored)
        frames[80, 57+68] = .1
        self.assertIsNone(pick(x))

    def test_regular_gap_needs_real_local_attack(self):
        from phrases import review_picked_pairs
        frames = np.zeros((300,177))
        frames[:,0] = np.arange(300)*.01
        frames[140,125] = .54
        frames[140:151,37] = .55
        notes = []
        audio = np.zeros(48000)
        tone = np.sin(2*np.pi*220*np.arange(1600)/16000)
        for i in range(1,14):
            if i == 7:
                continue
            notes.append(dict(note(i*.2, i*.2+.1, 57, 3), positions=[(3,2)]))
            audio[i*3200:i*3200+1600] = tone
        self.assertEqual(review_picked_pairs(audio, notes, frames), notes)
        audio[22400:24000] = .01*tone
        restored = review_picked_pairs(audio, notes, frames)
        self.assertEqual(len(restored), 13)
        self.assertAlmostEqual(restored[6]["start"], 1.4)
        frames[140,125] = 0.
        self.assertEqual(review_picked_pairs(audio, notes, frames), notes)

    def test_two_real_octave_parts_survive(self):
        from phrases import cross_partials
        low, high = [], []
        a, b = np.zeros(32000), np.zeros(32000)
        for i, pitch in enumerate((45,47,48,50), 1):
            s = i*.3
            low.append(note(s,s+.2,pitch,5))
            high.append(note(s,s+.2,pitch+12,3))
            phase = 2*np.pi*440*2**((pitch-69)/12)*np.arange(3200)/16000
            a[i*4800:i*4800+3200] = np.sin(phase)
            b[i*4800:i*4800+3200] = np.sin(2*phase)
        tracks = [dict(notes=low),dict(notes=high)]
        cross_partials([a,b], tracks)
        self.assertEqual(tracks[1]["notes"], high)

    def test_repeated_grip_does_not_invent_stroke_direction(self):
        notes = [note(t+delay*i,t+.18,m,s)
                 for t,delay in ((.2,.012),(.45,0.),(.7,.012))
                 for i,(m,s) in enumerate(((40,6),(47,5),(52,4)))]
        articulation(np.zeros(16000), notes, mobile=True)
        self.assertEqual(notes[3]["kind"], "strum")
        self.assertNotIn("direction", notes[3])

    def test_repeated_strokes_need_audio_at_the_missing_pitch(self):
        from fretboard import stroke_evidence
        for base, interval in ((40, .18), (47, .32), (54, .45)):
            frames = np.zeros((300,177))
            frames[:,0] = np.arange(300)*.01
            events = []
            missing = base+7
            for i in range(5):
                j = round((.3+i*interval)*100)
                for m in (base, base+4, missing):
                    frames[j, m+68] = .55
                    frames[j:j+7, m-20] = .5
                    if i == 2 and m == missing:
                        center = j
                        continue
                    events.append(dict(start=j/100, frame=j, midi=m, onset=.55))
            x = np.zeros(48000)
            self.assertEqual(len(stroke_evidence(x, frames, events)), len(events))
            start = center*160
            freq = 440*2**((missing-69)/12)
            x[start:start+1600] = .001*np.sin(2*np.pi*freq*np.arange(1600)/16000)
            restored = stroke_evidence(x, frames, events)
            self.assertEqual([n["midi"] for n in restored if n.get("recovered")], [missing])
            frames[center, missing+68] = 0.
            self.assertEqual(len(stroke_evidence(x, frames, events)), len(events))

    def test_phrase_neighbors_exclude_overlapping_windows(self):
        from phrases import neighbors

        rng = np.random.default_rng(19)
        pattern = rng.random((20, 55), dtype=np.float32)
        matches = dict(neighbors(np.tile(pattern, (7, 1))))
        self.assertEqual(set(matches[8]), set(range(28, 140, 20)))
        self.assertFalse(list(neighbors(np.zeros((80,55), dtype=np.float32))))

    def test_compact_barre_in_multiple_positions(self):
        frames = np.zeros((100, 177))
        frames[:, 0] = np.arange(100)*.01
        for fret in (3, 5, 7, 9):
            events = [dict(frame=10, start=.1, level=.8, onset=.8, rise=.6,
                           gain=3., strength=.9, midi=m+fret) for m in STANDARD[2:]]
            result = solve(events, frames, dict(tuning=STANDARD, capo=0))
            self.assertEqual([(n["string"], n["fret"]) for n in result],
                             [(s, fret) for s in (4, 3, 2, 1)])

    def test_distinct_open_pitches_and_transposed_tunings(self):
        from fretboard import tuning_options

        for shift in (-2, 0, 2, 4):
            chord = tuple(m+shift for m in STANDARD)
            choices = tuning_options([dict(midi=m, strength=.9) for m in chord])
            sounds = [tuple(m+s["capo"] for m in s["tuning"]) for s in choices]
            self.assertEqual(sounds[0], chord)
            self.assertEqual(len(set(sounds)), len(sounds))

    def test_polyphony(self):
        frames = np.zeros((100,177))
        frames[:,0] = np.arange(100)*.01
        events = [dict(frame=10,start=.1,level=.8,onset=.8,rise=.6,gain=3.,
                       strength=.9,midi=m) for m in (40,45,50,55,59,64,70)]
        notes = solve(events,frames,dict(tuning=STANDARD,capo=0))
        self.assertLessEqual(len(notes),6)
        self.assertEqual(len(notes),len({n["string"] for n in notes}))

    def test_triplets_and_ties(self):
        grid = pulse(4)
        notes = [note(.2+i/6,.2+(i+1)/6,57,3) for i in range(6)]
        notes.append(note(1.7,2.7,40,6))
        articulation(np.zeros(3*16000), notes)
        rows = notate(notes,grid)
        self.assertEqual([n["tick"] for n in notes[:6]],list(range(0,960,160)))
        self.assertTrue(rows[0]["notes"][-1]["tieOut"])
        self.assertTrue(rows[1]["notes"][0]["tieIn"])
        self.assertTrue(rows[0]["rests"])
        score = dict(duration=24,clock=grid,ppq=PPQ,tracks=[dict(notes=notes,bars=rows,
                     setup=dict(tuning=list(STANDARD),capo=0))])
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp)/"score"
            notes[0]["frame"] = np.int64(123)
            save(score,path)
            saved = json.loads((path/"Партитура.json").read_text('utf8'))
            validate(saved)
            self.assertEqual(saved["tracks"][0]["notes"][0]["frame"], 123)
            self.assertTrue((path/"Партитура.mid").read_bytes().startswith(b"MThd"))
            self.assertTrue((path/"Партия 1.wav").exists())
            compact = Path(tmp)/"Партитура.xml"
            save(score, compact)
            self.assertEqual(set(Path(tmp).iterdir()), {path, compact})
            self.assertEqual(compact.read_bytes(), (path/"Партитура.xml").read_bytes())
            xml = ET.parse(path/"Партитура.xml")
            self.assertEqual(len(xml.findall(".//staff-tuning")), 6)
            self.assertTrue(xml.findall(".//time-modification"))
            self.assertTrue(xml.findall(".//tie[@type='stop']"))
            self.assertEqual(len(xml.findall(".//technical/string")),
                             len(xml.findall(".//pitch")))

    def test_unison_voices(self):
        from score_xml import assign_voices
        notes = [dict(midi=45, tick=t, ticks=480) for t in (0, 120, 480)]
        self.assertEqual(assign_voices(notes), [1, 2, 1])


if __name__ == "__main__":
    unittest.main()
