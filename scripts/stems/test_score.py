"""Run with the stems venv. Synthetic evidence, no network or training labels."""
import json
from pathlib import Path
import tempfile
import unittest
import xml.etree.ElementTree as ET

import numpy as np

from fretboard import hand, solve, STANDARD, candidates, choose_positions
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
        weak = dict(start=.6, frame=60, gain=3., rise=.25, midi=40, ridgeEnd=.8)
        restored = restore_grip_notes(notes+[weak], notes)
        self.assertEqual(len(restored), 8)
        self.assertEqual(restored[-1]["string"], 6)
        # A later pick already needs this string while the candidate rings.
        occupied = notes+[dict(note(.75, .9, 41, 6), frame=75)]
        self.assertEqual(restore_grip_notes(notes+[weak], occupied), occupied)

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

    def test_phrase_neighbors_exclude_overlapping_windows(self):
        from phrases import neighbors

        rng = np.random.default_rng(19)
        pattern = rng.random((20, 55), dtype=np.float32)
        matches = dict(neighbors(np.tile(pattern, (7, 1))))
        self.assertEqual(set(matches[8]), set(range(28, 140, 20)))
        self.assertFalse(list(neighbors(np.zeros((80,55), dtype=np.float32))))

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
            save(score,path)
            validate(json.loads((path/"Партитура.json").read_text('utf8')))
            self.assertTrue((path/"Партитура.mid").read_bytes().startswith(b"MThd"))
            self.assertTrue((path/"Партия 1.wav").exists())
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
