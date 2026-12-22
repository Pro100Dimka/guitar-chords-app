"""Independent drum stem tests. No separator, network, or guitar model needed."""
from copy import deepcopy
import unittest
from xml.etree import ElementTree as ET

import numpy as np

from drum_score import RATE, align, attach, detect, envelopes, ghost_strokes, metal_runs, quiet_hats, score_hits, swelling_run
from drum_score import cymbal_voices, phrase_cymbals, recover_metal, recurring_strokes, soft_subdivisions
from drum_score import identify_metal, cymbal_edges, review_groove, separate_strokes, reject_bleed, hat_closures
from drum_score import ride_attacks, replayed_hits, quiet_heads, snare_resonances
from mobile_score import tablature
from score_midi import midi
from score_xml import musicxml


def clock(count=3):
    bars = [dict(tick=i*1920, ticks=1920, pickup=False, bpm=120,
                 beats=[2*i+j*.5 for j in range(5)]) for i in range(count)]
    return dict(bars=bars, bpm=120, meter=[4, 4], pulseTicks=480)


class Drums(unittest.TestCase):
    def test_floor_tom_under_another_head_needs_matching_upper_modes(self):
        from drum_score import _floor_contacts

        spectra = np.zeros((300, 90), dtype="f")
        hits = [dict(start=(i+1)/100, lane=7) for i in (20, 60, 100)]
        hits.append(dict(start=1.41, lane=9))
        for i in (20, 60, 100, 140, 180, 220):
            spectra[i:i+5, 24] = np.linspace(1, .6, 5)
            spectra[i:i+5, 37] = .2
            spectra[i:i+5, 55 if i != 180 else 79] = .1
        spectra[140:145, 37] = 2
        spectra[220:225, 24] = .05
        self.assertEqual(_floor_contacts(hits[1:], spectra), [])
        added = _floor_contacts(hits, spectra)
        self.assertEqual(len(added), 1)
        self.assertAlmostEqual(added[0][0], 1.41)
        self.assertEqual(added[0][1], 7)
        hits.append(dict(start=1.41, lane=7))
        self.assertEqual(_floor_contacts(hits, spectra), [])

    def test_single_octave_coincidence_preserves_independent_tom(self):
        from drum_score import tom_strokes
        audio = np.zeros(6*RATE, dtype="f")
        t = np.arange(RATE//4)/RATE
        head = np.sin(2*np.pi*146*t) + .25*np.sin(2*np.pi*219*t)
        for i in range(1, 4):
            kick = .4*np.sin(2*np.pi*73*t) if i == 1 else 0
            audio[i*RATE:i*RATE+len(t)] = (head+kick)*np.exp(-12*t)
        hits = tom_strokes(audio, envelopes(audio), clock())
        self.assertEqual([(h["tick"], h["lane"]) for h in hits],
                         [(960, 9), (1920, 9), (2880, 9)])

    def test_octave_dominant_kick_is_not_a_repeated_tom(self):
        from drum_score import tom_strokes
        t = np.arange(RATE//4)/RATE
        for fundamental in (47, 56, 62, 73, 79):
            partials = np.sin(2*np.pi*2*fundamental*t) + .25*np.sin(2*np.pi*3*fundamental*t)
            for low, expected in ((fundamental, 0), (40, 4)):
                with self.subTest(fundamental=fundamental, low=low):
                    audio = np.zeros(6*RATE, dtype="f")
                    stroke = (partials + .45*np.sin(2*np.pi*low*t))*np.exp(-12*t)
                    for i in range(1, 5):
                        audio[i*RATE:i*RATE+len(t)] = stroke
                    hits = tom_strokes(audio, envelopes(audio), clock())
                    self.assertEqual(len(hits), expected)

    def test_faint_unconfirmed_pair_is_not_promoted_to_playable_hits(self):
        from drum_score import tom_strokes
        audio = np.zeros(6*RATE, dtype="f")
        t = np.arange(RATE//4)/RATE
        for beat in range(1, 5):
            audio[beat*RATE:beat*RATE+len(t)] = np.sin(2*np.pi*54*t)*np.exp(-12*t)
        for at, hz in ((1.5, 157), (1.75, 123)):
            start = int(at*RATE)
            head = np.sin(2*np.pi*hz*t) + .25*np.sin(2*np.pi*1.6*hz*t)
            audio[start:start+len(t)] = .12*head*np.exp(-10*t)
        self.assertEqual(tom_strokes(audio, envelopes(audio), clock()), [])

    def test_rising_lower_mode_survives_a_brighter_overtone(self):
        from drum_score import tom_strokes
        audio = np.zeros(6*RATE, dtype="f")
        t = np.arange(RATE//4)/RATE
        split = RATE+len(t)
        audio[RATE:split] = (np.sin(2*np.pi*125*t)+.3*np.sin(2*np.pi*200*t))*np.exp(-10*t)
        # A preceding ring makes the upper partial rise faster, even
        # though the low mode is stronger and gains power at the strike.
        audio[split-1600:split] += .4*np.sin(2*np.pi*99*t[:1600])
        head = 1.2*np.sin(2*np.pi*99*t) + np.sin(2*np.pi*156*t) + .15*np.sin(2*np.pi*250*t)
        audio[split:split+len(t)] = head*np.exp(-10*t)
        hits = tom_strokes(audio, envelopes(audio), clock())
        self.assertEqual([h["lane"] for h in hits], [8, 7])

    def test_short_fill_reaches_two_heads_without_three_hits_per_head(self):
        from drum_score import tom_strokes
        t = np.arange(RATE//4)/RATE
        audio = np.zeros(6*RATE, dtype="f")
        for at, hz in ((1., 157), (1.25, 123), (4., 98)):
            start = int(at*RATE)
            head = np.sin(2*np.pi*hz*t) + .25*np.sin(2*np.pi*1.6*hz*t)
            audio[start:start+len(t)] = head*np.exp(-10*t)
        hits = tom_strokes(audio, envelopes(audio), clock())
        self.assertEqual([(h["tick"], h["lane"]) for h in hits], [(960, 9), (1200, 8)])

    def test_kick_with_a_loud_overtone_is_not_a_second_tom(self):
        from drum_score import tom_strokes
        t = np.arange(RATE//4)/RATE
        audio = np.zeros(6*RATE, dtype="f")
        for at, hz in ((1., 157), (1.25, 112), (1.5, 112)):
            start = int(at*RATE)
            wave = np.sin(2*np.pi*hz*t) + .25*np.sin(2*np.pi*1.6*hz*t)
            if hz == 112:
                wave += .5*np.sin(2*np.pi*56*t)
            audio[start:start+len(t)] = wave*np.exp(-10*t)
        self.assertEqual(tom_strokes(audio, envelopes(audio), clock()), [])

    def test_damped_high_head_has_weak_upper_mode_but_little_wire_noise(self):
        from drum_score import tom_strokes
        t = np.arange(RATE//4)/RATE
        for pitch in (146, 164):
            audio = np.zeros(6*RATE, dtype="f")
            head = (np.sin(2*np.pi*pitch*t)+.08*np.sin(2*np.pi*pitch*1.7*t))*np.exp(-12*t)
            for i in range(1, 5):
                audio[i*RATE:i*RATE+len(t)] = head
            hits = tom_strokes(audio, envelopes(audio), clock())
            self.assertEqual([h["lane"] for h in hits], [9]*4)

    def test_repeated_snare_noise_is_not_a_damped_tom_reference(self):
        from drum_score import tom_strokes
        audio = np.zeros(6*RATE, dtype="f")
        t = np.arange(RATE//4)/RATE
        rng = np.random.default_rng(10)
        for i in range(1, 5):
            head = np.sin(2*np.pi*158*t)+.08*np.sin(2*np.pi*158*1.7*t)
            hit = (head+.35*rng.normal(size=len(t)))*np.exp(-12*t)
            audio[i*RATE:i*RATE+len(t)] = hit
        self.assertEqual(tom_strokes(audio, envelopes(audio), clock()), [])

    def test_tom_does_not_erase_snare_with_wire_noise_or_an_independent_attack(self):
        from drum_score import merge_toms
        bands = np.zeros((5, 1000))
        bands[1] = 1
        bands[3, 400] = .5
        toms = [dict(tick=i*960, lane=9, start=i) for i in range(1, 5)]
        hits = [dict(tick=i*960, lane=1, start=i+delay)
                for i, delay in enumerate((0., 0., .04, 0.), 1)]
        hits.append(dict(tick=960, lane=0, start=1.))
        merge_toms(hits, toms, bands)
        self.assertEqual([h["lane"] for h in hits], [0, 1, 9, 1, 9, 1, 9, 9])

    def test_quiet_tom_under_kick_requires_a_matching_resonance(self):
        from drum_score import tom_strokes
        t = np.arange(RATE//4)/RATE
        audio = np.zeros(6*RATE, dtype="f")
        tom = (np.sin(2*np.pi*123*t)+.3*np.sin(2*np.pi*197*t))*np.exp(-10*t)
        kick = np.sin(2*np.pi*55*t)*np.exp(-14*t)
        for i, signal in enumerate((tom, tom, tom, kick+.3*tom, kick), 1):
            audio[i*RATE:i*RATE+len(t)] = signal
        hits = tom_strokes(audio, envelopes(audio), clock())
        self.assertEqual([(h["lane"], h["tick"]) for h in hits],
                         [(8, i*960) for i in range(1, 5)])

    def test_toms_require_repeated_membrane_modes(self):
        from drum_score import tom_strokes
        t = np.arange(RATE//4)/RATE
        for pitch, lane in ((98, 7), (123, 8), (147, 9)):
            audio = np.zeros(6*RATE, dtype="f")
            for i in range(1, 6):
                wave = np.sin(2*np.pi*pitch*t)
                if i != 5:
                    wave += .3*np.sin(2*np.pi*pitch*1.6*t)
                audio[i*RATE:i*RATE+len(t)] = wave*np.exp(-10*t)
            hits = tom_strokes(audio, envelopes(audio), clock())
            self.assertEqual([h["lane"] for h in hits], [lane]*4)

    def test_soft_stroke_under_fading_kick_but_not_new_bass_attack(self):
        audio = np.zeros(5*RATE, dtype="f")
        t = np.arange(1200)/RATE
        wave = (np.sin(2*np.pi*200*t)+.3*np.sin(2*np.pi*900*t))*np.exp(-30*t)
        hits = []
        for i in range(1, 8):
            at = i*RATE//2
            audio[at:at+len(t)] = wave*(1 if i <= 5 else .06)
            if i <= 5:
                hits.append(dict(start=i/2, tick=480*i, lane=1))
        bands = envelopes(audio)
        bands[0, 580:620] = np.linspace(.4, .1, 40)
        bands[0, 698:720] = .4
        snare_resonances(hits, audio, bands, clock())
        self.assertEqual([h["tick"] for h in hits if h["lane"] == 2], [2880])

    def test_soft_snare_must_match_both_resonances_even_behind_hat(self):
        audio = np.zeros(6*RATE, dtype="f")
        t = np.arange(1200)/RATE
        hits = []
        for i in range(1, 12):
            head = 320 if i == 8 else 200
            upper = 1700 if i == 9 else 900
            wave = (np.sin(2*np.pi*head*t)+.3*np.sin(2*np.pi*upper*t))*np.exp(-30*t)
            at = i*RATE//2
            audio[at:at+len(t)] = wave*(1 if i <= 5 or i == 11 else .08)
            if i <= 5 or i in (7, 10):
                hits.append(dict(start=i/2, tick=480*i, lane={7: 3, 10: 0}.get(i, 1)))
        for gain in (1, .01):
            result = deepcopy(hits)
            for _ in range(2):
                snare_resonances(result, audio*gain, envelopes(audio*gain), clock())
            self.assertEqual([h["tick"] for h in result if h["lane"] == 2], [2880, 3360])
            self.assertTrue(all(h["ticks"] > 0 for h in result))

    def test_quiet_head_with_masked_wires_needs_contact_or_matching_resonance(self):
        audio = np.zeros(6*RATE, dtype="f")
        bands = np.zeros((5, 1200))
        hits = []
        for i in range(1, 10):
            at = i*RATE//2
            freq = 500 if i == 8 else 200
            audio[at:at+960] = np.sin(2*np.pi*freq*np.arange(960)/RATE)
            bands[1, i*100:i*100+5] = 1 if i <= 5 else .05
            if i <= 5:
                hits.append(dict(tick=i*480, start=i/2, lane=1))
        bands[2] = .01
        bands[0, 900] = .5
        bands[2, 600] = .1
        quiet_heads(hits, bands, clock(), audio)
        self.assertEqual([(h["tick"], h["lane"]) for h in hits[5:]], [(2880, 2), (3360, 2)])

    def test_repeated_waveform_recovers_a_second_voice_only_with_a_separate_attack(self):
        audio = np.zeros(6*RATE, dtype="f")
        stroke = np.random.default_rng(8).normal(size=640)
        hits = []
        for i in range(1, 7):
            start = i*RATE//2
            audio[start:start+640] = stroke
            hits.append(dict(tick=i*480, start=i/2, lane=6 if i <= 4 else 3, velocity=80))
        hits[-1]["start"] += .03
        replayed_hits(hits, audio, clock())
        self.assertEqual([h["lane"] for h in hits if h["tick"] == 2400], [6])
        self.assertEqual([h["lane"] for h in hits if h["tick"] == 2880], [3, 6])
        self.assertEqual(len(hits), 7)

    def test_ride_attack_requires_fresh_matching_partials(self):
        audio = np.zeros(5*RATE, dtype="f")
        high = np.zeros(500)
        metal = {}
        for i in range(1, 10):
            metal[i] = dict(tick=i, lane=6 if i <= 5 else 3, start=i/2)
            high[50*i] = 1. if i == 8 else .2
            at = i*RATE//2
            freq = 3500 if i == 7 else 2700
            t = np.arange(1280)/RATE
            audio[at:at+1280] = np.sin(2*np.pi*freq*t)
            if i == 9:
                audio[at-1280:at] = audio[at:at+1280]
        ride_attacks(metal, [], audio, high)
        self.assertEqual([metal[i]["lane"] for i in range(6, 10)], [6, 3, 3, 3])

    def test_pedal_cut_ride_decay_and_persistent_wash(self):
        high = np.zeros(400)
        high[50:75] = .7
        high[150:200] = .7
        high[250:300] = np.linspace(.7, 0, 50)
        metal = {i: dict(start=i+.5, lane=lane) for i, lane in enumerate([6, 4, 6, 3])}
        hat_closures(metal, high)
        self.assertEqual([h["lane"] for h in metal.values()], [4, 5, 6, 3])

    def test_quiet_snare_requires_the_same_resonances_and_a_real_attack(self):
        audio = np.zeros(5*RATE, dtype="f")
        t = np.arange(960)/RATE
        for i in range(1, 9):
            freq = 220 if i != 8 else 650
            stroke = np.sin(2*np.pi*freq*t) + .2*np.sin(2*np.pi*2450*t)
            start = i*RATE//2
            audio[start:start+960] = stroke*np.exp(-40*t)*(.1 if i > 5 else 1.)
        hits = [dict(tick=i*480, lane=1, velocity=96, start=i/2) for i in range(1, 6)]
        quiet = [dict(tick=i*480, lane=2, velocity=34, start=i/2) for i in (7, 8, 9)]
        ghost_strokes(hits, quiet, audio)
        self.assertEqual(len(hits), 5)
        hits.append(dict(tick=2880, lane=2, velocity=45, start=3.))
        ghost_strokes(hits, quiet, audio)
        self.assertEqual(hits[6:], [quiet[0]])

    def test_repeated_drum_bleed_preserves_independent_hat_attacks(self):
        for lane in (0, 1):
            high = np.zeros(800)
            bands = np.zeros((5, 1600))
            drums, metal = [], {}
            for beat in range(1, 15):
                i = beat*50
                tick = beat*480
                drums.append(dict(tick=tick, start=i/100, lane=lane))
                bands[0 if lane == 0 else 3, 2*i] = 1
                bands[4, 2*i] = .5 if beat == 12 else .1
                high[i] = .5 if beat == 13 else .1
                if beat > 6:
                    metal[tick] = dict(start=i/100, lane=3)
            for side in (-1, 1):
                metal[14*480+side*240] = dict(start=7+side*.25, lane=3)
            reject_bleed(metal, drums, high, bands)
            self.assertEqual(set(metal), {12*480, 13*480, 14*480, 14*480-240, 14*480+240})

    def test_drum_bleed_does_not_create_a_metal_part(self):
        t = np.arange(RATE//4)/RATE
        body = np.sin(2*np.pi*190*t)*np.exp(-15*t)
        click = .04*np.sin(2*np.pi*5000*t)*np.exp(-80*t)
        audio = np.tile(body+click, 12)
        drums = [dict(start=i*.25) for i in range(12)]
        metal = {i: dict(start=i*.25, lane=4) for i in range(12)}
        identify_metal(metal, drums, audio)
        self.assertFalse(metal)

    def test_resonant_strokes_survive_a_simultaneous_kick(self):
        t = np.arange(RATE//4)/RATE
        bell = sum(np.sin(2*np.pi*f*t) for f in (2570, 3790, 5220))*np.exp(-4*t)
        kick = 4*np.sin(2*np.pi*68*t)*np.exp(-30*t)
        audio = np.concatenate([bell if i%2 else bell+kick for i in range(16)])
        metal = {i: dict(start=i*.25, lane=3) for i in range(16)}
        identify_metal(metal, [dict(start=i*.5) for i in range(8)], audio)
        self.assertEqual([h["start"] for h in metal.values()], [i*.25 for i in range(16)])
        self.assertEqual(metal[8]["lane"], 6)

    def test_damp_only_abrupt_end_without_another_stroke(self):
        for lane in (5, 6):
            high = np.zeros(400)
            high[50:90] = .8
            metal = {480: dict(start=.5, lane=lane)}
            cymbal_edges(metal, clock(2), high)
            self.assertEqual(metal[480]["chokeMs"], 340)
            high[90:180] = np.linspace(.6, 0, 90)
            metal = {480: dict(start=.5, lane=lane)}
            cymbal_edges(metal, clock(2), high)
            self.assertNotIn("chokeMs", metal[480])

    def test_responses_require_a_real_burst_between_kicks(self):
        bands = np.zeros((5, 800))
        drums = [dict(tick=t, lane=0) for t in range(0, 3840, 480)]
        bands[-1, [150, 250, 450, 550]] = .005
        metal = {}
        review_groove(metal, drums, clock(2), np.zeros(400), bands)
        self.assertEqual(sorted(metal), [720, 1200, 2160, 2640])

    def test_do_not_double_a_late_ride(self):
        metal = {480: dict(start=.5, lane=6), 600: dict(start=.62, lane=6)}
        separate_strokes(metal, [dict(tick=480)], np.ones(200), 480)
        self.assertEqual(list(metal), [480])

    def test_phrase_restores_eighths_preserving_silence_and_fill(self):
        grid = clock(5)
        bands = np.zeros((5, 2000))
        metal = {t: dict(tick=t, lane=3, velocity=48) for t in range(0, 4*1920, 240)}
        for tick in (720, 1920+720, 3840+720):
            del metal[tick]
        bands[-1, 150] = bands[-1, 550] = .001
        metal[1920+120] = dict(tick=2040, lane=3, velocity=25)
        metal[3840+120] = dict(tick=3960, lane=5, velocity=96)
        fill = {t: dict(tick=t, lane=4, velocity=58) for t in range(7680, 9600, 120)}
        metal.update(fill)
        drums = [dict(tick=t, lane=1) for t in fill]
        phrase_cymbals(metal, drums, grid, bands)
        self.assertIn(720, metal)
        self.assertIn(2640, metal)
        self.assertNotIn(4560, metal)
        self.assertNotIn(2040, metal)
        self.assertEqual(metal[3960]["lane"], 5)
        self.assertEqual({t: metal[t] for t in fill}, fill)

    def test_quarter_ride_does_not_spread_into_a_syncopated_phrase(self):
        grid = clock(8)
        metal = {t: dict(tick=t, lane=6, velocity=65) for t in range(0, 7680, 480)}
        metal[2160] = dict(tick=2160, lane=3, velocity=32)
        offsets = {0, 360, 480, 720, 840, 1080, 1200, 1440}
        for i in range(4, 8):
            for t in offsets:
                tick = i*1920+t
                metal[tick] = dict(tick=tick, lane=3, velocity=50)
        del metal[5*1920+840]
        bands = np.zeros((5, 3200))
        bands[-1, 2175] = .01
        phrase_cymbals(metal, [], grid, bands)
        self.assertEqual({t for t in metal if t < 7680}, set(range(0, 7680, 480)))
        for i in range(4, 8):
            self.assertEqual({t % 1920 for t in metal if t//1920 == i}, offsets)

    def test_quiet_upbeats_do_not_require_a_kick(self):
        hits = align([(i*.5+.25, 3, .12) for i in range(4)], clock(1))
        self.assertEqual([h["tick"] for h in hits], [240, 720, 1200, 1680])
        self.assertFalse(align([(.25, 3, .12)], clock(1)))

    def test_low_pass_eighths_keep_rests_and_dynamics_at_different_tempos(self):
        for bpm in (80, 125, 157):
            grid = clock(3)
            for i, bar in enumerate(grid["bars"]):
                bar["beats"] = [(4*i+j)*60/bpm for j in range(5)]
            bands = np.zeros((5, 2000))
            high = np.zeros(1000)
            expected = [n for n in range(2, 19) if n != 9]
            for n in expected:
                j = round(6000*n/bpm)
                bands[-1, j:j+5] = .004 if n % 2 else .018
            metal = {}
            soft_subdivisions(metal, grid, high, bands)
            self.assertEqual(sorted(metal), [240*n for n in expected])
            self.assertLess(metal[720]["velocity"], metal[960]["velocity"])
            bands[-1] = .02
            empty = {}
            soft_subdivisions(empty, grid, high, bands)
            self.assertFalse(empty)

    def test_patterns_cannot_insert_a_note_without_a_local_transient(self):
        anchors = {1920*i+t for i in range(3) for t in (0, 480, 960)}
        bars = clock()["bars"]
        weak = {240, 2160}
        self.assertFalse(recurring_strokes(bars, anchors, weak))
        self.assertEqual(recurring_strokes(bars, anchors | {4080}, weak), weak)
        self.assertFalse(recurring_strokes(bars, anchors | {4080}, {240}))

    def test_gap_needs_both_a_rhythm_and_a_real_attack(self):
        high = np.zeros(400)
        bands = np.zeros((5, 800))
        for step in (120, 160, 240, 480):
            metal = {480+k*step: {} for k in (-2, -1, 1, 2) if 480+k*step >= 0}
            recover_metal(metal, clock(2), high, bands)
            self.assertNotIn(480, metal)
            high[51] = .4
            bands[-1, 102] = .02
            recover_metal(metal, clock(2), high, bands)
            self.assertEqual(480 in metal, step != 480)
            high[51] = bands[-1, 102] = 0

    def test_regular_ring_is_distinct_from_single_crash_and_short_hat(self):
        audio = np.sin(np.arange(3*RATE)*(2*np.pi*3100/RATE))
        high = np.full(300, .35)
        metal = {480*i: dict(start=i*.5, lane=4) for i in range(6)}
        cymbal_voices(metal, high, audio)
        self.assertEqual([h["lane"] for h in metal.values()], [6]*6)
        high[:] = 0
        high[50:74] = .85
        high[100:104] = .8
        metal = {480: dict(start=.5, lane=4), 960: dict(start=1., lane=4)}
        cymbal_voices(metal, high, audio)
        self.assertEqual([h["lane"] for h in metal.values()], [5, 3])

    def test_short_metal_runs_keep_gaps_at_different_tempos(self):
        for bpm in (80, 120, 157):
            grid = clock(1)
            grid["bars"][0]["beats"] = [60*i/bpm for i in range(5)]
            high = np.zeros(300)
            bands = np.zeros((5, 600))
            ticks = [2, 3, 5, 6]
            for k in ticks:
                j = round(1500*k/bpm)
                high[j:j+3] = [.35, .25, .1]
                bands[-1, j*2] = .1
            self.assertEqual([round(at*bpm/15) for at, _, _ in metal_runs(high, bands, grid)],
                             ticks)
            self.assertFalse(list(metal_runs(np.full(300, .35), bands, grid)))

    def test_swell_peaks_dont_delay_or_duplicate_strokes(self):
        high = np.zeros(200)
        drums = [.25, .5, .75]
        for j in (25, 50, 75):
            high[j+6:j+19] = .6
        self.assertEqual([at for at, _, _ in swelling_run(drums, high)], drums)
        high[50:75] = 0
        self.assertFalse(list(swelling_run(drums, high)))

    def test_filtered_hat_requires_a_short_metallic_attack(self):
        bands = np.zeros((5, 400))
        bands[-1, 100:104] = [.02, .04, .08, .02]
        high = np.zeros(200)
        self.assertEqual(len(list(quiet_hats(bands, high))), 1)
        bands[2, 102] = .18
        self.assertFalse(list(quiet_hats(bands, high)))

    def test_separate_attacks_simultaneous_hits_and_dynamics(self):
        t = np.arange(RATE//2)/RATE
        noise = np.random.default_rng(8).normal(size=len(t))
        kick = np.sin(2*np.pi*(60*t+3*(1-np.exp(-52*t))))*np.exp(-17*t)
        snare = (.5*np.sin(2*np.pi*195*t)+.18*noise)*np.exp(-22*t)
        metal = np.diff(noise, n=3, prepend=[0]*3)*.03
        hat = metal*np.exp(-85*t)
        opened = metal*np.exp(-10*t)
        crash = 2*metal*np.exp(-4*t)
        audio = np.concatenate([kick, snare, hat, opened, crash, 0*t, kick+hat,
                                snare+hat, kick+snare, kick+snare+hat, .3*snare]).astype("f")
        bands = envelopes(audio)
        hits = score_hits(detect(audio, bands), clock(), None, bands, audio)
        expected = [[0], [1], [3], [4], [5], [], [0, 3], [1, 3], [0, 1], [0, 1, 3], [2]]
        self.assertEqual([(h["tick"], h["lane"]) for h in hits],
                         [(i*480, lane) for i, lanes in enumerate(expected) for lane in lanes])
        self.assertLess(hits[-1]["velocity"], hits[1]["velocity"])
        for h in hits:
            self.assertLess(abs(h["start"]-h["tick"]/960), .02)

    def test_drum_track_requires_nine_occupied_measures(self):
        t = np.arange(RATE//2)/RATE
        kick = np.sin(2*np.pi*(60*t+3*(1-np.exp(-52*t))))*np.exp(-17*t)
        for count in (1, 8, 9):
            with self.subTest(count=count):
                audio = np.zeros(36*RATE, dtype="f")
                for bar in range(0, 2*count, 2):
                    start = bar*2*RATE
                    audio[start:start+RATE] = np.tile(kick, 2)
                score = dict(clock=clock(18), duration=36)
                attach(score, audio)
                if count <= 8:
                    self.assertNotIn("drums", score)
                else:
                    self.assertEqual([h["tick"] for h in score["drums"]],
                                     [i*3840+t for i in range(count) for t in (0, 480)])

    def test_kick_click_is_not_a_hat_or_snare(self):
        t = np.arange(RATE//2)/RATE
        noise = np.random.default_rng(8).normal(size=len(t))
        kick = np.sin(2*np.pi*(60*t+3*(1-np.exp(-52*t))))*np.exp(-17*t)
        click = .25*noise*np.exp(-230*t)
        self.assertEqual([lane for _, lane, _ in detect(np.tile(kick+click, 5))], [0]*5)
        muted = .2*np.sin(2*np.pi*215*t)*np.exp(-60*t)+.02*noise*np.exp(-200*t)
        self.assertEqual([lane for _, lane, _ in detect(np.tile(muted, 5))], [2]*5)

    def test_quiet_offbeat_hats_need_repeated_attacks(self):
        events = [(i*.5, 0, .95) for i in range(4)]
        events += [(.25, 3, .12), (.75, 3, .09), (1.75, 3, .1)]
        hits = align(sorted(events), clock(1))
        self.assertEqual([h["tick"] for h in hits if h["lane"]], [240, 720, 1680])
        sparse = align(sorted(events[:-1]), clock(1))
        self.assertFalse(any(h["lane"] for h in sparse))

    def test_upper_band_recovers_masked_cymbal_without_moving_drums(self):
        attacks = [(0., 0, 1.), (.5, 1, 1.), (.5, 4, .8), (1., 0, 1.)]
        high = np.zeros(200)
        high[25:75] = .25
        high[105:120] = .9
        hits = score_hits(attacks, clock(1), high)
        self.assertEqual([(h["tick"], h["lane"]) for h in hits if h["lane"] < 3],
                         [(0, 0), (480, 1), (960, 0)])
        self.assertIn(960, [h["tick"] for h in hits if h["lane"] >= 3])
        self.assertNotIn(480, [h["tick"] for h in hits if h["lane"] >= 3])

    def test_no_phantom_part(self):
        score = dict(clock=clock(), duration=6)
        for audio in (None, np.zeros(6*RATE), np.ones(20),
                      np.random.default_rng(8).normal(size=6*RATE)*.01,
                      .03*np.sin(2*np.pi*110*np.arange(6*RATE)/RATE)):
            attach(score, audio)
            self.assertNotIn("drums", score)
        attach(dict(clock=None), np.ones(80000))

    def test_patterns_require_evidence_and_keep_unique_fill(self):
        events = [(t, 0, .8) for t in (0, 2, 4, 6)]
        events += [(.5, 1, 1), (2.5, 1, .1), (4.5, 1, .9), (7.25, 1, .7), (7.75, 3, .1)]
        hits = align(sorted(events), clock(4))
        self.assertEqual([h["tick"] for h in hits if h["lane"]], [480, 2400, 4320, 6960])

    def test_triplets_variable_tempo_and_compound_pickup(self):
        grid = clock(1)
        grid["bars"][0]["beats"] = [0, .6, 1., 1.5, 2.1]
        hits = align([(at, 0, 1) for at in [0., .2, .4, .8, 1.125, 1.95]], grid)
        self.assertEqual([h["tick"] for h in hits], [0, 160, 320, 720, 1080, 1800])
        grid = dict(pulseTicks=720, meter=[6, 8], bars=[
            dict(tick=0, ticks=720, beats=[-.1, .5], pickup=True),
            dict(tick=720, ticks=1440, beats=[.5, 1.4, 2.], pickup=False)])
        hits = align([(at, 3, 1) for at in [.1, .5, .8, 1.4, 1.9]], grid)
        self.assertEqual([h["tick"] for h in hits], [240, 720, 960, 1440, 2040])

    def test_exports_keep_guitars_and_full_bars(self):
        guitar = dict(setup=dict(tuning=[40, 45, 50, 55, 59, 64], capo=0),
                      notes=[dict(tick=0, ticks=480, midi=64, string=1, fret=0, start=0.,
                                  end=.5, strength=.8, kind="single", techniques=[])],
                      bars=[dict(notes=[dict(id=0)], chords=[]), dict(notes=[], chords=[])])
        score = dict(clock=clock(2), tracks=[guitar], ppq=480, duration=4)
        original = deepcopy(score)
        extended = dict(score, drums=align([(i*.5, i+7, 1) for i in range(3)], score["clock"]))
        for gp6 in (True, False):
            doc = ET.fromstring(musicxml(extended, gp6=gp6))
            keys = [int(e.text) for e in doc.iter("midi-unpitched")]
            self.assertEqual(keys[-3:], [key+int(not gp6) for key in (43, 45, 48)])
        for key in (43, 45, 48):
            self.assertIn(bytes([0x99, key, 112]), midi(extended))
        score["drums"] = align([(0, 0, 1), (0, 3, .8), (.5, 1, .75)], score["clock"])
        doc = ET.fromstring(musicxml(score))
        self.assertEqual([int(e.text) for e in doc.iter("midi-unpitched")],
                         [36, 38, 38, 42, 46, 49, 51])
        standard = ET.fromstring(musicxml(score, gp6=False))
        self.assertEqual([int(e.text) for e in standard.iter("midi-unpitched")],
                         [37, 39, 39, 43, 47, 50, 52])
        parts = doc.findall("part")
        self.assertEqual(len(parts), 2)
        self.assertEqual(ET.tostring(parts[0]).strip(),
                         ET.tostring(ET.fromstring(musicxml(original)).find("part")).strip())
        for bar in parts[-1]:
            self.assertEqual(sum(int(n.findtext("duration")) for n in bar.findall("note")
                                 if n.find("chord") is None), 1920)
        self.assertEqual(len(parts[-1].findall(".//unpitched")), 3)
        self.assertEqual(len(parts[-1].findall(".//chord")), 1)
        self.assertIn(bytes([0x99, 36, 112]), midi(score))
        tab = tablature(score)
        drums, = tab.pop("tracks")
        self.assertEqual(tab, tablature(original))
        self.assertEqual(drums["instrument"], "drums")
        self.assertEqual(drums["grid"], tab["grid"])
        self.assertEqual([h["tick"] for h in drums["notes"]], [0, 0, 24])
        self.assertEqual(score["tracks"], original["tracks"])
        score["drums"][1].update(lane=5, chokeMs=340)
        self.assertEqual(ET.fromstring(musicxml(score)).findtext(".//words"), "Choke")


if __name__ == "__main__":
    unittest.main()
