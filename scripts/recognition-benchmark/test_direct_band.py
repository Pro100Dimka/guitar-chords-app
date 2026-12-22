import unittest
import xml.etree.ElementTree as ET

import numpy as np
from band_performance import backing_gain, refine_strokes, unique_hats
from direct_band import (
    TUNING,
    append_band,
    compare_cymbal_contacts,
    crash_accents,
    crash_resonances,
    cymbal_resonances,
    faint_cymbals,
    finger,
    percussion,
    recover_layered_snares,
    render_band,
    refine_slow_strokes,
    reject_duplicate_hats,
    reject_drum_overtones,
    reject_matching_drum_tails,
    reject_snare_bleed,
    resolve_ride_contacts,
    resolve_soft_snares,
    review_phrase_cymbals,
    separate_attacks,
    separate_singing,
    spatial_strokes,
    snare_decay,
    song_drums,
    stereo_cymbals,
    sync_notation,
)
from vocal_score import rhythmic_bounds


class BandTest(unittest.TestCase):
    def test_layered_snare_needs_both_head_and_wires_over_kick(self):
        audio = np.zeros(16000*7, dtype="f")
        hits = []
        t = np.arange(960)/16000
        decay = np.exp(-40*t)
        head = np.sin(2*np.pi*225*t)*decay
        wires = np.sin(2*np.pi*1200*t)*decay
        kick = np.sin(2*np.pi*55*t)*decay
        for j in range(24):
            start = (j+1)*.25
            i = round(start*16000)
            hits.append(dict(start=start, lane=1 if j < 8 else 0, tick=j*240, ticks=120, velocity=90))
            sound = head+wires if j < 8 else kick
            if j == 14:
                sound = sound+.35*(head+wires)
            elif j == 17:
                sound = sound+head
            elif j == 20:
                sound = sound+wires
            audio[i:i+len(t)] = sound
        for _ in range(2):
            recover_layered_snares(hits, audio)
            added = [n for n in hits if n["tick"] >= 8*240 and n["lane"] in (1, 2)]
            self.assertEqual([n["tick"] for n in added], [14*240])
            self.assertEqual(added[0]["ticks"], 120)
            self.assertLess(added[0]["velocity"], 90)

    def test_matching_drum_tails_require_both_spectra_and_same_onset(self):
        power = np.zeros((400, 130), dtype="f")
        hits = []
        for tick in range(11):
            frame = 10+tick*32
            hits.append(dict(start=frame/100, tick=tick, lane=1))
            power[frame:frame+10, 20] = 50
            power[frame:frame+10, 80] = 1
            if tick < 6:
                continue
            hits.append(dict(start=frame/100+(.04 if tick == 8 else 0),
                             tick=tick, lane=6 if tick == 9 else 3))
            if tick == 7:
                # Distinct treble tail despite a similar snare transient.
                power[frame:frame+10, 80] = 0
                power[frame:frame+10, 95] = 1
            if tick == 10:
                power[frame:frame+10, 80] = 4
        reject_matching_drum_tails(hits, power)
        self.assertEqual([h["tick"] for h in hits if h["lane"] == 3], [7, 8, 10])
        self.assertEqual(sum(h["lane"] == 6 for h in hits), 1)
        self.assertEqual(sum(h["lane"] == 1 for h in hits), 11)

    def test_drum_overtones_require_a_matching_drum_and_no_regular_hat_run(self):
        for lane, offset, keep in [(1, 0, True), (1, .1, False), (8, .1, False),
                                   (0, .1, True), (2, .1, False)]:
            energy = np.zeros((400, 7), dtype="f")
            hits = []
            for i in range(9):
                t = .5+i*.25
                if i == 4:
                    t += offset
                    hits.append(dict(start=t, lane=lane, tick=i*240))
                hits.append(dict(start=t, lane=3, tick=i*240))
                frame = round(t*100)
                energy[frame:frame+4, [0, 5]] = [.8, .2] if i == 4 else [1, 1]
            reject_drum_overtones(hits, energy)
            self.assertEqual(len(hits), 9+int(keep))
            self.assertTrue(any(h["lane"] == lane for h in hits))

    def test_same_bar_position_can_resolve_a_mixed_subdivision_vote(self):
        grid = dict(pulseTicks=480, bars=[
            dict(tick=k*1920, ticks=1920, beats=[2*k+j*.5 for j in range(5)])
            for k in range(7)])
        energy = np.zeros((1400, 7), dtype="f")
        hits = []
        for j in range(1, 56):
            frame = j*25
            if j == 28:
                energy[frame:frame+6, 5] = .45
                continue
            lane = 3 if j % 8 in (3, 4, 5) else 6
            hits.append(dict(start=frame/100, tick=j*240, lane=lane, velocity=80))
            energy[frame:frame+6, 5 if lane == 3 else 3] = 1
        review_phrase_cymbals(hits, energy, grid)
        self.assertEqual([h["lane"] for h in hits if h["tick"] == 28*240], [3])

    def test_adjacent_bars_confirm_multiple_contacts_but_keep_real_rests(self):
        grid = dict(pulseTicks=480, bars=[
            dict(tick=k*1920, ticks=1920, beats=[2*k+j*.5 for j in range(5)])
            for k in range(7)])
        for audible in (False, True):
            energy = np.zeros((1400, 7), dtype="f")
            hits = []
            for bar in range(7):
                for offset in (25, 50, 75, 100, 150, 175):
                    frame = bar*200+offset
                    if bar == 3 and offset in (50, 75):
                        if audible:
                            energy[frame+1:frame+7, 5] = .45
                    else:
                        hits.append(dict(start=frame/100, tick=round(frame*9.6), lane=3, velocity=80))
                        energy[frame:frame+6, 5] = 1
            review_phrase_cymbals(hits, energy, grid)
            recovered = [h["tick"] for h in hits if 6.3 < h["start"] < 6.9]
            self.assertEqual(recovered, [6240, 6480] if audible else [])

    def phrase(self, step=25, pulse=50, lane=3):
        grid = dict(pulseTicks=480, bars=[
            dict(tick=k*1920, ticks=1920, beats=[(4*k+j)*pulse/100 for j in range(5)])
            for k in range(5)])
        energy = np.zeros((1000, 7), dtype="f")
        hits = []
        for j in range(25):
            frame = 50+j*step
            if j != 12:
                hits.append(dict(start=frame/100, tick=round(frame*480/pulse), lane=lane, velocity=88))
                energy[frame:frame+6, 5] = 1
        return hits, energy, grid

    def test_phrase_preserves_measured_attack_in_straight_and_triplet_gaps(self):
        for step, pulse in [(25, 50), (20, 60)]:
            hits, energy, grid = self.phrase(step, pulse)
            frame = 50+12*step+1
            energy[frame:frame+6, 5] = .45
            for _ in range(2):
                review_phrase_cymbals(hits, energy, grid)
                self.assertEqual(len(hits), 25)
                self.assertAlmostEqual(hits[12]["start"], frame/100)
                self.assertLess(hits[12]["velocity"], 88)

    def test_phrase_does_not_invent_cymbals(self):
        for lane, length in [(3, 0), (3, 2), (5, 6)]:
            hits, energy, grid = self.phrase(lane=lane)
            energy[350:350+length, 5] = .45
            energy[362:368, 5] = .45
            review_phrase_cymbals(hits, energy, grid)
            self.assertEqual(len(hits), 24)

    def test_rare_offbeat_requires_fading_energy_to_remove(self):
        for level, expected in [(.15, 24), (.9, 25)]:
            hits, energy, grid = self.phrase()
            hits.append(dict(start=2.62, tick=2520, lane=3, velocity=60))
            energy[250:260, 5] = 1
            energy[261:267, 5] = level
            review_phrase_cymbals(hits, energy, grid)
            self.assertEqual(len(hits), expected)

    def test_hat_rejection_respects_side_decay_and_independent_attack(self):
        energy = np.zeros((600, 7), dtype="f")
        channels = np.zeros((600, 2), dtype="f")
        hits = []
        for i in range(20):
            frame = 30*i+10
            if i < 6 or i >= 12:
                hits.append(dict(tick=i, start=frame/100, lane=1))
                energy[frame:frame+4, 0] = 10
                energy[frame:frame+4, 4] = 1
            if i >= 6:
                offset = {15: .035, 19: -.01}.get(i, 0)
                hits.append(dict(tick=i, start=frame/100+offset,
                                 lane=4 if i == 16 else 3))
            if 6 <= i < 12 or i == 17:
                energy[frame:frame+4, 5] = 5
            if i == 14:
                energy[frame+4:frame+9, 5] = 3
            channels[frame:frame+4] = [4, 1] if 6 <= i <= 13 else [1, 1]
        centered = [h.copy() for h in hits]
        reject_duplicate_hats(centered, energy)
        self.assertEqual([n["tick"] for n in centered if n["lane"] == 3 and n["tick"] >= 12],
                         [14, 15, 17, 19])
        for side in (channels, channels[:, ::-1]):
            notes = [h.copy() for h in hits]
            reject_duplicate_hats(notes, energy, side)
            self.assertEqual(notes, [n for n in hits if not (n["tick"] == 18 and n["lane"] == 3)])

    def test_similar_snare_and_hat_treble_preserves_all_notes(self):
        hits = []
        energy = np.zeros((520, 7), dtype="f")
        for i in range(16):
            frame = 30*i+10
            energy[frame:frame+4, 5] = 1
            if i < 6 or i >= 12:
                energy[frame:frame+4, 0] = 12
                hits.append(dict(tick=i, start=frame/100, lane=1))
            if i >= 6:
                hits.append(dict(tick=i, start=frame/100, lane=3))
        before = [n.copy() for n in hits]
        reject_duplicate_hats(hits, energy)
        self.assertEqual(hits, before)

    def test_soft_snare_needs_distinct_profiles_and_an_isolated_contact(self):
        hits = [dict(start=i*.25, tick=i*120, lane=1 if i < 10 else 3)
                for i in range(26)]
        hits.append(dict(start=6.26, tick=25*120, lane=0))
        power = np.zeros((660, 130), dtype="f")
        for i in range(26):
            power[i*25:i*25+3, 10] = .01 if i >= 24 else 1
        resolve_soft_snares(hits, power)
        self.assertEqual([h["lane"] for h in hits[10:26]], [3]*16)
        for i in range(10, 24):
            power[i*25:i*25+3, 100] = 20
        # Same spectrum as a snare but much louder than an exposed hat.
        power[23*25:23*25+3] = 0
        power[23*25:23*25+3, 10] = 48
        resolve_soft_snares(hits, power)
        self.assertEqual([h["lane"] for h in hits[10:]], [3]*14 + [2, 0, 3])

    def test_ride_contact_requires_ringing_and_preserves_drum_timing(self):
        power = np.zeros((720, 130), dtype="f")
        hits = []
        for i in range(23):
            frame = i*30
            lane = 3 if i < 6 or i == 12 else 0 if i in (13, 14, 15) else 6
            hits.append(dict(tick=i*240, start=frame/100, lane=lane, velocity=98))
            if i < 6 or i == 18:
                power[frame:frame+3, 90] = 4
            elif i != 15:
                power[frame:frame+3, 45] = 4
                if i != 14:
                    power[frame+3:frame+11, 25] = 1
        original = [(h["start"], h["tick"]) for h in hits]
        resolve_ride_contacts(hits, power)
        self.assertEqual(len(hits), 24)
        self.assertEqual([(h["start"], h["tick"]) for h in hits],
                         original[:14] + original[13:])
        self.assertEqual([h["lane"] for h in hits[12:17]], [6, 0, 6, 0, 0])
        self.assertEqual(hits[19]["lane"], 3)
        self.assertEqual(hits[13]["velocity"], 98)
        self.assertEqual(hits[14]["velocity"], 80)

    def test_no_inferred_ride_from_simultaneous_or_silent_contacts(self):
        hits = [dict(tick=i*240, start=i*.4, lane=k) for i in range(15) for k in (0, 6)]
        hits.append(dict(tick=100, start=.2, lane=0))
        before = [h.copy() for h in hits]
        resolve_ride_contacts(hits, np.zeros((620, 130), dtype="f"))
        self.assertEqual(hits, before)

    def test_empty_drum_buffer_produces_no_part_or_preview(self):
        grid = {"bars": [{"tick": 0, "ticks": 1920, "pickup": False}], "meter": [4, 4]}
        self.assertEqual(percussion(np.zeros((44100, 2), "f"), include_decay=True)[0], [])
        self.assertEqual(list(dict(render_band(16000, [], grid, [], []))), ["VocalGuitar"])
        for gp6 in (True, False):
            root = ET.fromstring("<score-partwise><part-list/></score-partwise>")
            append_band(root, grid, [], [], gp6=gp6)
            self.assertEqual(len(root.findall("part")), 1)
            self.assertEqual(len(root.findall("part-list/score-part")), 1)
            self.assertIsNone(root.find(".//midi-unpitched"))

    def test_drum_track_requires_more_than_eight_occupied_measures(self):
        starts = [0] + [480 + i*1920 for i in range(20)]
        grid = {"bars": [dict(tick=t) for t in starts]}
        hits = [dict(tick=t+d) for t in starts[::2][:8] for d in (0, 120, 240)]
        self.assertFalse(song_drums(grid, hits))
        hits.append(dict(tick=starts[-1]))
        self.assertEqual(song_drums(grid, hits), hits)

    def test_ghost_snares_do_not_create_a_track_or_move_the_backbeat(self):
        grid = {"bars": [dict(tick=i*1920) for i in range(10)]}
        main = [dict(tick=i*1920, lane=i % 2, velocity=45) for i in range(9)]
        soft = [dict(tick=1920*i+step, lane=2, velocity=55) for i in range(10) for step in (0, 240)]
        self.assertFalse(song_drums(grid, main[:8]+soft))
        self.assertEqual(song_drums(grid, main+soft), main)

    def test_cymbal_vote_requires_agreement_after_contact(self):
        power = np.zeros((360, 130), dtype="f")
        hits = []
        for i in range(12):
            frame = 30*i
            hits.append(dict(tick=i, start=frame/100, lane=4 if i < 3 else 3))
            power[frame:frame+3, 0 if i < 6 else 10] = 10
            power[frame+3:frame+11, 5 if i == 4 else 1] = 1
        # Simultaneous metals are not reliable templates or targets.
        hits.append(dict(tick=5, start=1.5, lane=6))
        compare_cymbal_contacts(hits, power)
        self.assertEqual([h["lane"] for h in hits], [4]*4 + [3]*8 + [6])

    def test_cymbal_vote_ignores_adjacent_hits_and_silence(self):
        hits = [dict(tick=i, start=.01*i, lane=3 if i else 6) for i in range(10)]
        for level in (0, 1):
            power = np.full((20, 130), level, dtype="f")
            compare_cymbal_contacts(hits, power)
            self.assertEqual(hits[0]["lane"], 6)

    def test_snare_bleed_preserves_independent_contacts_and_mixed_hits(self):
        energy = np.zeros((500, 7), dtype="f")
        hits = []

        def add(i, lane, delay=0):
            hits.append(dict(tick=i, start=i * .3 + delay, lane=lane))

        for i in range(1, 11):
            add(i, 1 if i <= 5 else 3)
            energy[i*30:i*30+6, 0 if i <= 5 else 6] = 1
        for i in range(11, 15):
            add(i, 2)
            add(i, 4 if i == 12 else 3, .05 if i == 13 else 0)
            energy[i*30:i*30+6, 0] = 1
        energy[360:366, 6] = .35
        add(14, 5)
        incomplete = hits[1:]
        reject_snare_bleed(incomplete, energy)
        self.assertEqual(incomplete, hits[1:])
        reject_snare_bleed(hits, energy)
        self.assertEqual([h["tick"] for h in hits if h["lane"] in (3, 4)],
                         [6, 7, 8, 9, 10, 12, 13, 14])
        self.assertEqual(sum(h["lane"] == 2 for h in hits), 4)

    def test_weak_side_click_under_a_drum_is_not_a_second_ride(self):
        audio = np.zeros((200, 441, 2), dtype="f")
        t = np.arange(441)/44100
        metal = np.sin(2*np.pi*11000*t)[:, None]
        audio[10::40] = metal*[1., .5]
        audio[20::40] = metal*[.8, 1.]
        audio[30::40] = .3*metal*[.8, 1.]
        audio[40] = .3*metal*[.8, 1.] + np.sin(2*np.pi*1000*t)[:, None]
        stereo = audio.reshape(-1, 2)
        for wave in (stereo, stereo[:, ::-1]):
            rides = [at for at, lane, _ in stereo_cymbals(wave) if lane == 6]
            self.assertIn(.2, rides)
            self.assertIn(.3, rides)
            self.assertNotIn(.4, rides)

    def test_kick_needs_new_sustained_crash_partials(self):
        grid = dict(pulseTicks=480, bars=[dict(tick=0, ticks=2880, beats=list(range(7)))])
        audio = np.zeros(6*16000, dtype="f")
        t = np.arange(7200)/16000
        hits = []
        for i in range(1, 6):
            tone = 3500 if i == 4 else 2400
            rate = 80 if i == 3 else 3
            audio[16000*i:16000*i+len(t)] = np.sin(2*np.pi*tone*t)*np.exp(-rate*t)
            hits.append(dict(start=i, tick=i*480, lane=0, velocity=80))
        crash_resonances(hits, audio, grid)
        self.assertEqual(len(hits), 5)
        hits.append(dict(start=1, tick=480, lane=5))
        hits.extend(dict(start=5, tick=2400, lane=k) for k in (3, 6))
        crash_resonances(hits, audio, grid)
        self.assertEqual([(h["start"], h["lane"]) for h in hits if h["lane"]],
                         [(1, 5), (2, 5), (5, 3), (5, 6)])
        self.assertTrue(all(h["ticks"] > 0 for h in hits))

    def test_cymbal_resonance_needs_independent_matching_strokes(self):
        for lane in (4, 6):
            hits = []
            audio = np.zeros(16*4000, dtype="f")
            t = np.arange(2800)/16000
            for i in range(1, 16):
                freq = 3100 if i <= 8 else 4800
                audio[i*4000:i*4000+len(t)] = np.sin(2*np.pi*freq*t)*np.exp(-12*t)
                hits.append(dict(start=i/4, tick=i, lane=lane if i <= 5 else 3))
            hits[6]["lane"] = 5
            hits.append(dict(start=2., tick=8, lane=lane))
            hits.append(dict(start=1.5, tick=6, lane=1))
            cymbal_resonances(hits, audio)
            self.assertEqual(hits[5]["lane"], lane)
            self.assertEqual(hits[6]["lane"], 5)
            self.assertTrue(all(h["lane"] == 3 for h in hits[7:15]))

    def test_quiet_cymbal_requires_distinct_attack_and_matching_decay(self):
        grid = dict(pulseTicks=480, bars=[dict(tick=0, ticks=1920, beats=[0, 1, 2, 3, 4])])
        for lane in (3, 6):
            energy = np.zeros((400, 7))
            hits = []
            for i in (25, 75, 125, 175):
                hits.append(dict(tick=round(i*4.8), start=i/100, lane=lane))
                energy[i:i+4, 4:] = 1
            energy[225:229, 4:] = .1
            energy[250:254, 4:] = .03
            energy[275:279, :4] = .1
            energy[325:329, 4:] = .1
            hits.append(dict(tick=1560, start=3.25, lane=1))
            faint_cymbals(hits, energy, grid)
            self.assertEqual([(h["tick"], h["lane"]) for h in hits[4:]],
                             [(1080, lane), (1560, 1)])
            self.assertLess(hits[4]["velocity"], 45)
            faint_cymbals(hits, energy, grid)
            self.assertEqual(len(hits), 6)

    def test_snare_wires_do_not_imply_a_sustained_hat(self):
        energy = np.zeros((500, 7))
        hits = []
        for i in range(1, 10):
            at = i * 50
            energy[at, :] = i
            energy[at+5:at+15, 3:] = .2 * i
            hits.append(dict(tick=i, start=i/2, lane=1))
        energy[400, 3:] *= 2
        energy[405:415, 3:] = 8
        hats = [dict(tick=2, start=1., lane=4), dict(tick=8, start=4., lane=3),
                dict(tick=9, start=4.58, lane=4)]
        snare_decay(hits + hats, energy)
        self.assertEqual([h["lane"] for h in hats], [3, 4, 4])

    def test_slow_strokes_keep_unisons_and_only_move_large_errors(self):
        grid = dict(pulseTicks=480, bars=[dict(tick=0, ticks=1920, beats=[0, 1, 2, 3, 4])])
        hits = [dict(tick=t, start=s) for t, s in
                [(120, .31), (120, .312), (240, .54), (360, .81), (360, .75)]]
        refine_slow_strokes(hits, grid)
        self.assertEqual([h["tick"] for h in hits], [150, 150, 240, 360, 360])

    def test_broadband_wash_requires_a_new_attack_and_survives_a_pedal_cut(self):
        energy = np.full((500, 7), .01)
        energy[50:115] = .8
        energy[150:155] = 1
        energy[250:320, 0] = 1
        energy[350:396] = 1
        hits = [dict(tick=i, ticks=120, start=i+.5, lane=0) for i in range(4)]
        hits.append(dict(tick=3, ticks=120, start=3.5, lane=4))
        crash_accents(hits, energy)
        self.assertEqual([h["tick"] for h in hits if h["lane"] == 5], [0])
        self.assertEqual(hits[-1]["lane"], 4)

    def test_long_wash_survives_an_overlapping_short_contact(self):
        from direct_band import decay_components
        t = np.arange(180)
        level = np.zeros(180)
        elapsed = t[20:]-20
        level[20:] = np.exp(-elapsed/54)*(1-.65*np.exp(-elapsed/4))
        level[43:] += 2*np.exp(-(t[43:]-43)/2)
        first, second = decay_components(level, np.array([20, 43]))
        self.assertEqual(first.argmax(), 3)
        self.assertEqual(second.argmax(), 0)
        self.assertTrue(np.all(decay_components(level*0, np.array([0, 179])) == 0))

    def test_ride_series_protects_only_measured_unaccented_contacts(self):
        from direct_band import steady_rides
        hits = [dict(tick=i*480, lane=6, start=i*.4) for i in (1, 2, 3, 4, 6)]
        energy = np.ones((300, 7))
        energy[121] *= 3
        self.assertEqual(steady_rides(hits, energy), {960})

    def test_separate_band_decays_keep_distinct_cymbals_and_masked_crash(self):
        from direct_band import cymbal_band_decay
        energy = np.full((550, 7), .01)
        energy[:40, 4:] += 1
        t = np.arange(110)
        wash = np.exp(-t/54)*(1-.65*np.exp(-t/4))
        for i in (50, 210, 370):
            energy[i:i+110, :2] += wash[:, None]
            energy[i:i+110, 4:] += .25*wash[:, None]
        original = [(50, 0), (210, 3), (370, 3), (370, 6)]
        for gain in (1., .1):
            hits = [dict(tick=i, start=i/100, lane=k) for i, k in original]
            cymbal_band_decay(hits, gain*energy)
            self.assertEqual([(h["tick"], h["lane"]) for h in hits],
                             [(50, 0), (50, 5), (210, 5), (370, 3), (370, 6)])
        hits = [dict(tick=i, start=i/100, lane=k) for i, k in original]
        cymbal_band_decay(hits, np.zeros_like(energy))
        self.assertEqual([(h["tick"], h["lane"]) for h in hits], original)

    def test_repeated_cymbal_needs_a_new_attack_and_matching_tail(self):
        from direct_band import repeated_cymbals
        grid = dict(pulseTicks=480, bars=[dict(tick=0, ticks=1920, beats=list(range(5)))])
        rng = np.random.default_rng(30)
        audio = np.zeros(4*16000, dtype="f")
        energy = np.zeros((400, 7))
        sample = rng.normal(size=2400)
        for i in (1, 2, 3):
            audio[i*16000:i*16000+2400] = sample
            energy[i*100:i*100+15, 3:] = 1
        audio[48000:48800] = rng.normal(size=800)
        hits = [dict(start=1., tick=480, lane=4), dict(start=2., tick=960, lane=0)]
        repeated_cymbals(hits, audio, energy, grid)
        self.assertEqual([(h["tick"], h["lane"]) for h in hits],
                         [(480, 4), (960, 0), (960, 4)])

    def test_crash_without_kick_requires_continuous_wash_and_one_lane(self):
        from direct_band import sustained_crashes
        energy = np.full((400, 7), .01)
        energy[50:117] = 1
        energy[150:183] = 1
        energy[250:319, :2] = 1
        hits = [dict(start=t, tick=int(t*100), lane=k)
                for t, k in ((.5, 6), (.5, 3), (1.5, 4), (2.5, 6), (3.8, 3))]
        sustained_crashes(hits, energy)
        self.assertEqual([h["lane"] for h in hits], [5, 3, 4, 6, 3])

    def test_snare_ringing_keeps_independent_and_stronger_hat_contacts(self):
        from direct_band import reject_wire_ringing
        energy = np.zeros((1000, 7))
        hits = []
        for i in range(1, 10):
            energy[i*100:i*100+5, :2] = 1.
            energy[i*100+5:i*100+16] = .5 if i == 7 else .1
            hits.append(dict(tick=i, start=i, lane=1))
            if i >= 6:
                hits.append(dict(tick=i, start=i+(.06 if i == 8 else 0), lane=4))
        reject_wire_ringing(hits, energy)
        self.assertEqual([h["tick"] for h in hits if h["lane"] == 4], [7, 8])
        self.assertEqual(sum(h["lane"] == 1 for h in hits), 9)

    def test_cymbal_pan_is_mirror_invariant_and_ignores_mono(self):
        mono = np.zeros(44100 * 2, dtype="f")
        mono.reshape(-1, 4410)[:, :441] = np.random.default_rng(1).normal(size=441)
        stereo = np.column_stack((mono, mono * .5))
        attacks = stereo_cymbals(stereo)
        self.assertGreater(len(attacks), 4)
        self.assertEqual(attacks, stereo_cymbals(stereo[:, ::-1]))
        self.assertEqual(stereo_cymbals(np.column_stack((mono, mono))), [])

    def test_ride_side_requires_consistent_solo_attacks_and_checks_decay(self):
        from direct_band import _check_ride_side
        channels = np.ones((100, 2))
        contacts = np.zeros(100, dtype=bool)
        contacts[60] = True
        anchors = [(i, 6, 1.1) for i in range(10, 50, 10)]
        attacks = anchors + [(50, 6, .3), (60, 6, .3), (70, 6, .3), (80, 3, .6)]
        channels[49:, 1] = 2
        self.assertEqual(_check_ride_side(attacks, channels, 0, contacts), attacks)
        channels[:45, 0] = 2
        channels[72:76, 0] = 3
        expected = anchors + attacks[5:]
        self.assertEqual(_check_ride_side(attacks, channels, 0, contacts), expected)
        self.assertEqual(_check_ride_side(attacks, channels[:, ::-1], 1, contacts), expected)

    def test_two_independent_cymbal_voices_share_a_tick(self):
        grid = dict(pulseTicks=480, bars=[dict(tick=0, ticks=1920, beats=[0, .5, 1, 1.5, 2])])
        hats = [(i / 2, 3, .6) for i in range(4)]
        rides = [(i / 4, 6, .6) for i in range(8)]
        hits = []
        spatial_strokes(hits, sorted(hats + rides), grid)
        self.assertEqual([h["lane"] for h in hits if h["tick"] == 480], [3, 6])
        self.assertEqual(len(hits), 12)

    def test_breath_precedes_alignment_to_a_shared_triplet(self):
        axis = np.arange(4) * 0.9
        plans = [{0: ([0.3, 0.595], [1 / 3, 0.66], (3, [1, 2]))}]
        events = [
            {"start": 0.28, "end": 0.51, "tick": 150, "ticks": 150},
            {"start": 0.595, "end": 0.68, "tick": 300, "ticks": 60},
        ]
        sync_notation(axis, plans, events, [])
        self.assertEqual(
            [(n["tick"], n["ticks"]) for n in events], [(150, 120), (320, 40)]
        )

    def test_incompatible_subdivisions_keep_a_displaced_drum_voice(self):
        axis = np.arange(4) * 0.5
        for starts, expected in [([0.33], 300), ([0.33, 0.35], 320)]:
            plans = [{0: ([0.0625, 0.33], [0.125, 0.66], (8, [1, 5]))}]
            hits = [{"start": t, "tick": 320} for t in starts]
            sync_notation(axis, plans, [], hits)
            self.assertEqual([h["tick"] for h in hits], [expected] * len(starts))
            self.assertEqual(plans[0][0][2], (8, [1, 5]))

    def test_refit_a_neighbor_only_if_both_picks_get_closer(self):
        axis = np.arange(4) * 0.5
        plans = [{0: ([0.0, 0.186, 0.314], [0, 0.372, 0.628], (3, [0, 1, 2]))}]
        hits = [{"start": 0.186, "tick": 180}]
        sync_notation(axis, plans, [], hits)
        self.assertEqual(plans[0][0][2], (8, [0, 3, 5]))

    def test_short_breath_survives_rounding_without_moving_an_attack(self):
        axis = np.arange(4) * 0.8
        for tick, release, expected in [
            (300, 0.75, 450),
            (320, 0.74, 440),
            (450, 0.75, 480),
            (300, 0.82, 480),
            (300, 0.79, 480),
        ]:
            events = [
                {"start": 0.5, "end": release, "tick": tick, "ticks": 480 - tick},
                {"start": 0.82, "end": 1.2, "tick": 480, "ticks": 240},
            ]
            for _ in range(2):
                sync_notation(axis, [], events, [])
                self.assertEqual(events[0]["tick"] + events[0]["ticks"], expected)
                self.assertEqual(events[0]["end"], release)
                self.assertEqual(events[1]["tick"], 480)

    def test_drum_grid_refits_an_independent_pick_only_when_closer(self):
        axis = np.arange(4) * 0.5
        for last, shared, align in [
            (0.456, False, True),
            (0.456, True, False),
            (0.438, False, False),
        ]:
            plans = [
                {0: ([0.095, last], [0.19, last * 2], (8, [1, 7]))},
                {0: ([0.103], [0.206], (4, [1]))},
            ]
            hits = [{"start": t, "tick": 80} for t in (0.095, 0.103)]
            if shared:
                hits.append({"start": last, "tick": 420})
            sync_notation(axis, plans, [], hits)
            self.assertEqual(plans[0][0][2], (12, [2, 11]) if align else (8, [1, 7]))
            self.assertEqual(plans[1][0][2], (6, [1]) if align else (4, [1]))

    def test_shared_beat_moves_only_a_connected_vocal_boundary(self):
        axis = np.arange(4) * 0.5
        for end, expected in [(0.47, 480), (0.45, 450)]:
            plans = [{1: ([0.47], [0.0], (2, [0]))}]
            events = [
                {"start": 0.25, "end": end, "tick": 240, "ticks": 210},
                {"start": 0.47, "end": 0.75, "tick": 450, "ticks": 270},
            ]
            hits = [{"start": 0.47, "tick": 480}]
            sync_notation(axis, plans, events, hits)
            self.assertEqual(events[0]["ticks"] + 240, expected)
            self.assertEqual(events[1]["tick"], expected)
            self.assertEqual(events[1]["ticks"] + expected, 720)
            self.assertEqual(events[0]["end"], end)
            self.assertEqual(hits[0]["tick"], 480)

    def test_common_drum_stem_requires_a_better_tick_for_both_guitars(self):
        for second, align in [(0.103, True), (0.105, False), (0.108, False)]:
            axis = np.arange(4) * 0.5
            plans = [
                {0: ([0.095], [0.19], (8, [1]))},
                {0: ([second], [second * 2], (4, [1]))},
            ]
            hits = [{"start": t, "tick": 80} for t in (0.095, second)]
            sync_notation(axis, plans, [], hits)
            ticks = [p[0][2][1][0] * 480 // p[0][2][0] for p in plans]
            self.assertEqual(ticks, [80, 80] if align else [60, 120])
            self.assertEqual([h["tick"] for h in hits], [80, 80])

    def test_shared_syllable_just_before_a_beat_preserves_end_and_rest(self):
        axis = np.arange(4) * 0.5
        plans = [{1: ([0.47], [0.0], (2, [0]))}]
        events = [{"start": 0.47, "end": 0.75, "tick": 450, "ticks": 270}]
        sync_notation(axis, plans, events, [])
        self.assertEqual((events[0]["tick"], events[0]["ticks"]), (480, 240))
        self.assertEqual(events[0]["start"], 0.47)
        events[0].update(tick=450, ticks=60)
        sync_notation(axis, plans, events, [])
        self.assertEqual(events[0]["tick"], 450)

    def test_common_attack_moves_the_entire_stroke_and_syllable_boundary(self):
        axis = np.arange(3) * 0.5
        plans = [{0: ([0.25], [0.5], (2, [1]))} for _ in range(2)]
        events = [
            {"start": 0, "end": 0.25, "tick": 0, "ticks": 210},
            {"start": 0.25, "end": 0.5, "tick": 210, "ticks": 270},
        ]
        hits = [{"start": t, "tick": 210} for t in (0.25, 0.248)]
        sync_notation(axis, plans, events, hits)
        self.assertEqual(
            [(n["tick"], n["ticks"]) for n in events], [(0, 240), (240, 240)]
        )
        self.assertEqual([h["tick"] for h in hits], [240, 240])
        self.assertEqual([h["start"] for h in hits], [0.25, 0.248])

    def test_two_guitars_follow_a_more_accurate_drum_without_moving_other_picks(self):
        axis = np.arange(3) * 0.5
        plans = [{0: ([0.0, 0.1875], [0, 0.375], (4, [0, 2]))} for _ in range(2)]
        hits = [{"start": 0.1875, "tick": 180}]
        sync_notation(axis, plans, [], hits)
        for plan in plans:
            self.assertEqual(plan[0][2], (8, [0, 3]))
        self.assertEqual(hits[0]["tick"], 180)

    def test_sync_preserves_flam_rest_and_distinct_pick(self):
        axis = np.arange(3) * 0.5
        plans = [{0: ([0.25], [0.5], (2, [1]))}]
        hits = [{"start": 0.25, "tick": 210}, {"start": 0.28, "tick": 270}]
        events = [
            {"start": 0, "end": 0.24, "tick": 0, "ticks": 240},
            {"start": 0.25, "end": 0.5, "tick": 270, "ticks": 210},
        ]
        sync_notation(axis, plans, events, hits)
        self.assertEqual([h["tick"] for h in hits], [210, 270])
        self.assertEqual(events[1]["tick"], 270)
        self.assertEqual(plans[0][0][2], (2, [1]))
        separate = [{"start": 0.26, "tick": 270}]
        sync_notation(axis, plans, [], separate)
        self.assertEqual(separate[0]["tick"], 270)

    def test_unison_rejoins_metal_but_not_a_flam_or_open_hat(self):
        grid = {"pulseTicks": 480, "bars": [{"beats": [0, 0.48]}]}
        for lanes, expected in [
            ((0, 3), [120, 120]),
            ((2, 1), [60, 120]),
            ((3, 4), [60, 120]),
        ]:
            hits = [
                {"tick": 60, "start": 0.115, "lane": lanes[0]},
                {"tick": 120, "start": 0.12, "lane": lanes[1]},
            ]
            self.assertEqual(
                [h["tick"] for h in separate_attacks(hits, grid)], expected
            )

    def test_distinct_strokes_keep_unisons_and_neighboring_rolls(self):
        grid = {"pulseTicks": 480, "bars": [{"beats": [0, 0.5, 1]}]}
        hits = [
            {"tick": tick, "start": start, "lane": lane, "velocity": 83}
            for tick, start, lane in [
                (0, 0.01, 0),
                (0, 0.13, 1),
                (0, 0.12, 3),
                (240, 0.24, 0),
                (240, 0.26, 3),
                (420, 0.44, 1),
                (480, 0.43, 3),
                (480, 0.50, 0),
                (720, 0.75, 3),
                (720, 0.99, 0),
            ]
        ]
        heard = sorted((h["start"], h["lane"], h["velocity"]) for h in hits)
        result = separate_attacks(hits, grid)
        self.assertEqual(
            [h["tick"] for h in result],
            [0, 120, 120, 240, 240, 420, 480, 480, 720, 720],
        )
        self.assertEqual(
            heard, sorted((h["start"], h["lane"], h["velocity"]) for h in result)
        )
        self.assertTrue(all(h["ticks"] > 0 for h in result))

    def test_split_on_existing_triplet_grid(self):
        grid = {"pulseTicks": 480, "bars": [{"beats": [0, 0.6]}]}
        hits = [
            {"tick": 160, "start": 0.1, "lane": 1},
            {"tick": 160, "start": 0.2, "lane": 0},
        ]
        result = separate_attacks(hits, grid)
        self.assertEqual([h["tick"] for h in result], [80, 160])
        self.assertEqual(result[0]["ticks"], 80)

    def test_vocal_guitar_uses_only_envelope_inside_the_sung_note(self):
        axis = np.arange(32000)
        wave = np.sin(2 * np.pi * 220 * axis / 32000) * np.exp(-axis / 7000)
        bank = [(57, axis, wave)]
        events = [{"start": 0.1, "end": 0.9, "string": 6, "midi": 57, "velocity": 100}]
        voice = np.sin(2 * np.pi * 330 * np.arange(16000) / 16000)

        def play(source):
            return next(render_band(16000, bank, {}, events, [], vocal_audio=source))[1]

        dry, held = play(None), play(voice)
        np.testing.assert_array_equal(dry[:3200], held[:3200])
        np.testing.assert_array_equal(held[14400:], 0)
        np.testing.assert_array_equal(play(-voice), held)
        np.testing.assert_array_equal(play(voice * 0), dry)
        self.assertGreater(np.std(held[9600:12800]), 2 * np.std(dry[9600:12800]))

    def test_stroke_timing_moves_only_whole_groups_inside_bar(self):
        grid = {
            "bars": [
                {"tick": i * 480, "ticks": 480, "beats": [i, i + 1]} for i in range(3)
            ],
            "pulseTicks": 480,
        }
        hits = [
            {"tick": tick, "lane": lane, "start": at}
            for tick, lane, at in [
                (120, 0, 0.37),
                (120, 3, 0.38),
                (240, 0, 0.50),
                (240, 3, 0.61),
                (480, 1, 0.87),
                (640, 3, 1.49),
                (960, 1, 2.04),
                (1020, 1, 2.23),
                (1080, 1, 2.25),
            ]
        ]
        starts = [h["start"] for h in hits]
        result = refine_strokes(hits, grid)
        self.assertEqual(
            [h["tick"] for h in result], [180, 180, 240, 240, 480, 720, 960, 1020, 1080]
        )
        self.assertEqual([h["start"] for h in result], starts)
        self.assertTrue(all(h["ticks"] > 0 for h in result))
        self.assertEqual(refine_strokes([], grid), [])

    def test_voice_and_guitar_may_play_in_unison(self):
        events = [
            {"start": t, "end": t + 0.3, "midi": p}
            for t, p in [(1, 63), (1.5, 65), (2, 67), (2.6, 70)]
        ]
        lead = [(e["start"], e["end"], e["midi"] + 12) for e in events[:3]]
        quiet = np.zeros(10)
        self.assertEqual(separate_singing(events, lead, quiet), events[3:])
        self.assertEqual(separate_singing(events, lead, np.ones(10)), events)
        self.assertEqual(separate_singing(events, lead[:2], quiet), events)
        self.assertEqual(separate_singing(events, lead, None), events)
        delayed = [(a + 0.15, b + 0.15, p) for a, b, p in lead]
        self.assertEqual(separate_singing(events, delayed, quiet), events)
        # Within a confirmed phrase a split vowel on a held guitar note
        # is redundant, but a different pitch is still an independent voice.
        extra = {"start": 1.16, "end": 1.29, "midi": 63}
        split = [dict(events[0], end=1.16), extra, *events[1:]]
        self.assertEqual(separate_singing(split, lead, quiet), events[3:])
        extra["midi"] = 62
        self.assertEqual(separate_singing(split, lead, quiet), [extra, events[3]])

    def test_hat_candidates_on_one_rise_keep_the_best_aligned_stroke(self):
        grid = {
            "bars": [{"tick": 0, "ticks": 480, "beats": [0, 0.5]}],
            "pulseTicks": 480,
        }
        top = np.ones(101)
        hits = [
            {"tick": tick, "lane": 3, "start": t, "velocity": 80}
            for tick, t in [(180, 0.23), (240, 0.25), (300, 0.26)]
        ]
        self.assertEqual([h["tick"] for h in unique_hats(hits, grid, top)], [240])
        top[51] = 0
        self.assertEqual([h["tick"] for h in unique_hats(hits, grid, top)], [240, 300])
        pair = [dict(hits[0], start=0.215), hits[1]]
        top[43:51] = np.linspace(0.1, 1, 8)
        self.assertEqual([h["tick"] for h in unique_hats(pair, grid, top)], [240])
        early = dict(pair[0], tick=180, velocity=30, start=0.205)
        late = dict(pair[1], tick=240, velocity=80, start=0.23)
        rise = np.linspace(0, 1, len(top))
        self.assertEqual(unique_hats([early, late], grid, rise)[0]["tick"], 240)
        top[46] = 0.1
        self.assertEqual(len(unique_hats(pair, grid, top)), 2)

    def test_single_hat_evidence_survives_once_but_real_roll_stays(self):
        grid = {
            "bars": [{"tick": 0, "ticks": 480, "beats": [0, 0.5]}],
            "pulseTicks": 480,
        }
        hits = [
            {"tick": tick, "lane": lane, "start": time, "velocity": 80}
            for tick, lane, time in [
                (180, 3, 0.235),
                (240, 0, 0.25),
                (240, 3, 0.25),
                (300, 3, 0.25),
            ]
        ]
        top = np.ones(101)
        self.assertEqual([h["tick"] for h in unique_hats(hits, grid, top)], [240, 240])
        top[49] = 0
        self.assertEqual(
            [h["tick"] for h in unique_hats(hits, grid, top)], [180, 240, 240]
        )

    def test_single_loud_strike_does_not_overpower_accompaniment(self):
        mix = np.full((32000, 2), 0.1)
        mix[0] = 1
        audio = np.ones(32000)
        self.assertAlmostEqual(backing_gain(mix, audio), 0.1)
        self.assertEqual(backing_gain(mix * 0, audio), 0)

    def test_performance_preserves_measured_onsets_and_shared_edge(self):
        times = []
        ticks = rhythmic_bounds(
            [(0.113, 0.316), (0.316, 0.503)], [0, 0.5, 1], [0, 480, 960], measured=times
        )
        self.assertEqual(times[0][1], times[1][0])
        self.assertEqual(ticks[0, 1], ticks[1, 0])
        bank = [(64, np.arange(40000), np.ones(40000))]
        events = [
            {
                "tick": ticks[0, 0],
                "start": times[0][0],
                "end": times[0][1],
                "string": 6,
                "midi": 64,
                "velocity": 90,
            }
        ]
        hits = [{"tick": 480, "start": 0.473, "lane": 1, "velocity": 100}]
        result = dict(render_band(16000, bank, {}, events, hits))
        self.assertEqual(np.flatnonzero(result["VocalGuitar"])[0], 1808)
        self.assertEqual(np.flatnonzero(result["VocalGuitar"])[-1], 5055)
        self.assertEqual(np.flatnonzero(result["Drums"])[0], 7568)

    def test_low_phrase_keeps_intervals_and_resets_after_rest(self):
        notes = [
            {"midi": p, "tick": t, "ticks": 120}
            for p, t in [(38, 0), (43, 240), (43, 1920)]
        ]
        finger(notes)
        self.assertEqual([n["midi"] for n in notes], [50, 55, 43])
        for n in notes:
            self.assertEqual(n["midi"], TUNING[6 - n["string"]] + n["fret"])

    def test_drum_timing_survives_unisons_tempo_changes_and_trimmed_intro(self):
        from score_xml import write_drums

        bars = [dict(tick=0, ticks=1920, pickup=False, beats=[1, 1.5, 2, 2.5, 3]),
                dict(tick=1920, ticks=1920, pickup=False, beats=[3, 4, 5, 6, 7])]
        grid = dict(bars=bars, meter=[4, 4])
        hits = [dict(tick=t, lane=k, start=s, velocity=90) for t, k, s in
                [(0, 0, .99), (480, 1, 1.475), (480, 3, 1.525), (1920, 0, 2.975),
                 (2400, 4, 4.025)]]
        for gp6 in (True, False):
            root = ET.fromstring("<score-partwise><part-list/></score-partwise>")
            write_drums(root, root[0], grid, hits, gp6)
            notes = root.findall(".//note[unpitched]")
            self.assertEqual([n.get("attack") for n in notes], [None, "-24", "24", "-24", "12"])
            self.assertTrue(all(n.get("attack") == n.get("release") for n in notes))
            self.assertIsNotNone(notes[2].find("chord"))
            for bar in root.iter("measure"):
                self.assertEqual(sum(int(n.findtext("duration")) for n in bar.iter("note")
                                     if n.find("chord") is None), 1920)

    def test_drum_offsets_follow_exported_tempo_not_unrounded_source(self):
        from score_xml import drum_offsets

        bars = [dict(tick=0, ticks=1920, beats=[0, .51, 1, 1.5, 2.01]),
                dict(tick=1920, ticks=1920, beats=[2.01, 2.51, 3.01, 3.51, 4.01])]
        hits = [dict(tick=1920, start=2.01), dict(tick=2400)]
        self.assertEqual(drum_offsets(bars, hits, [120, 120]), [10, 0])

    def test_percussion_keys_and_empty_guitar(self):
        grid = {"bars": [{"tick": 0, "ticks": 1920, "pickup": False}], "meter": [4, 4]}
        hits = [{"tick": 480, "lane": i, "velocity": 90} for i in (0, 3)]
        for gp6 in (True, False):
            root = ET.fromstring("<score-partwise><part-list/></score-partwise>")
            append_band(root, grid, [], hits, gp6=gp6)
            self.assertEqual(int(root.findtext(".//midi-unpitched")), 35 if gp6 else 37)
            self.assertEqual(len(root.findall(".//staff-tuning")), 6)
            for part in root.findall("part"):
                self.assertEqual(
                    sum(
                        int(n.findtext("duration"))
                        for n in part.iter("note")
                        if n.find("chord") is None
                    ),
                    1920,
                )
