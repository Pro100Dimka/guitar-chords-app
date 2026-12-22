import unittest
import xml.etree.ElementTree as ET
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

import numpy as np
from direct_cli import drum_activity, stems, write_bus
from fretboard import STANDARD
from gp6_titles import copy_for_gp6
from metrical_score import chunks
from score_cleanup import prune
from tonal_context import phrase_meter


class UnifiedTest(unittest.TestCase):
    def test_desktop_direct_accepts_launcher_flags_without_modal_callback(self):
        import re
        from direct_cli import main

        launcher = Path(__file__).resolve().parents[2] / "FreeTune-Direct-Vocals.cmd"
        text = launcher.read_text(encoding="utf-8")
        self.assertIn('set "FREETUNE_DIRECT_GUITAR=direct"', text)
        self.assertIn('set "FREETUNE_TABGEN="', text)
        self.assertIn('set "FREETUNE_EDITOR_XML=1"', text)
        line, = (line for line in text.splitlines() if "direct_cli.py" in line)
        options = re.findall(r"--[a-z-]+", line)
        self.assertEqual(set(options), {"--audio", "--check-lead", "--lead-mask", "--vocals",
                                        "--joint-guitars", "--joint-double-stops", "--verify-solo"})
        with (TemporaryDirectory() as folder,
              patch.dict("os.environ", FREETUNE_TABGEN="", FREETUNE_DIRECT_GUITAR="direct"),
              patch("direct_cli.ThreadPoolExecutor") as pool):
            pool.return_value.__enter__.return_value.submit.side_effect = RuntimeError("split requested")
            with self.assertRaisesRegex(RuntimeError, "split requested"):
                main([*options, "input.mp3", str(Path(folder) / "score")], splitter=None)
            pool.return_value.__enter__.return_value.submit.assert_called_once_with(
                None, Path("input.mp3"), True, True, [])

    def test_gp6_conversion_keeps_one_kit_and_one_snare_with_two_dynamics(self):
        from gp6_titles import prepare_gp6
        from score_xml import write_drums

        grid = dict(meter=(4, 4), bars=[dict(tick=0, ticks=1920, pickup=False)])
        hits = [dict(tick=120*i, lane=i, velocity=30 if i == 2 else 90) for i in range(10)]
        for native in (True, False):
            root = ET.fromstring("<score-partwise><part-list/></score-partwise>")
            write_drums(root, root.find("part-list"), grid, hits, native)
            if not native:
                self.assertEqual(root.findall(".//midi-unpitched")[1].text, "39")
                prepare_gp6(root)
            before = ET.tostring(root)
            prepare_gp6(root)
            self.assertEqual(ET.tostring(root), before)
            part, = root.findall("part-list/score-part")
            body, = root.findall("part")
            keys = {m.get("id"): int(m.findtext("midi-unpitched")) for m in part.findall("midi-instrument")}
            self.assertEqual(set(keys), {i.get("id") for i in part.findall("score-instrument")})
            self.assertEqual(len(keys), 9)
            notes = body.findall(".//note[unpitched]")
            self.assertEqual([keys[n.find("instrument").get("id")] for n in notes],
                             [35, 38, 38, 42, 46, 49, 51, 43, 45, 48])
            for n in notes[1:3]:
                self.assertEqual(n.findtext("unpitched/display-step"), "C")
                self.assertEqual(n.findtext("unpitched/display-octave"), "5")
            self.assertEqual(notes[2].find("notehead").get("parentheses"), "yes")
            self.assertLess(float(notes[2].get("dynamics")), float(notes[1].get("dynamics")))

    def test_separator_suppresses_only_residual_drum_and_bass_channels(self):
        labels = ["Гитары", "Ударные", "Вокал", "Бас"]
        mix = np.random.default_rng(4).normal(0, .15, (4000, 2)).astype("f")
        saved = mix.copy()
        layers = np.stack([mix.T, .003*mix.T, .5*mix.T, .002*mix.T])
        with (
            patch("separate.N", len(mix)),
            patch("separate.RATE", 1000),
            patch("separate.LABELS", labels),
            patch("direct_cli.predict_block", return_value=layers),
        ):
            result = stems(mix, None, labels)
        np.testing.assert_array_equal(mix, saved)
        np.testing.assert_array_equal(result[0], mix)
        np.testing.assert_array_equal(result[2], .5*mix)
        self.assertFalse(result[1].any())
        self.assertFalse(result[3].any())

    def test_drum_activity_compares_against_the_mix_before_gain(self):
        rate = 1000
        mix = np.full((rate*60, 2), .3, dtype="f")
        leakage = mix * .005
        leakage[::rate*10] = .8
        quiet = leakage.copy()
        quiet[::500, 0] = .18
        late = leakage.copy()
        late[-10*rate::500] = .6
        for gain in (.01, 1):
            self.assertFalse(drum_activity(mix*gain, leakage*gain, rate))
            self.assertTrue(drum_activity(mix*gain, quiet*gain, rate))
            self.assertTrue(drum_activity(mix*gain, late*gain, rate))

    def test_global_pulse_requires_consistent_phase_across_phrases(self):
        from isolated_rhythm import consistent_pulse

        fps = 50
        peaks = np.zeros(4800)
        peaks[7::12] = 0.6
        peaks[7::24] = 1
        ticks = np.r_[np.arange(0.14, 48, 0.48), np.arange(48.14, 96, 0.36)]
        fixed = consistent_pulse(ticks, peaks, fps)
        self.assertGreaterEqual(fixed[0], 0)
        np.testing.assert_allclose(np.diff(fixed), 0.48, atol=0.001)
        np.testing.assert_allclose(fixed[0], 0.14, atol=0.005)
        # The same timing change with audible support must be preserved.
        peaks[2400:] = 0
        peaks[2407::18] = 1
        np.testing.assert_array_equal(consistent_pulse(ticks, peaks, fps), ticks)
        peaks[2400:] = np.roll(peaks[:2400], 6)
        np.testing.assert_array_equal(consistent_pulse(ticks, peaks, fps), ticks)
        self.assertIs(consistent_pulse(ticks, np.zeros_like(peaks), fps), ticks)

    def test_recovery_requires_two_independent_checks_and_keeps_original_audio(self):
        from direct_cli import recover_gaps

        rate = 1000
        t = np.arange(rate * 4) / rate
        stereo = np.stack([np.sin(2 * np.pi * f * t) for f in (40, 72)])
        block = stereo[None]
        layers = np.stack([stereo * 0, stereo])
        original = layers.copy()

        def classify(x, net):
            return np.stack([x[0], x[0] * 0])

        with patch("direct_cli.predict_block", side_effect=classify):
            clips = recover_gaps(block, layers, 0, 1, None, rate)
        self.assertTrue(clips)
        for start, clip in clips:
            np.testing.assert_array_equal(clip, stereo.T[start : start + len(clip)])
        np.testing.assert_array_equal(layers, original)
        with patch("direct_cli.predict_block") as check:
            check.side_effect = lambda x, net: (
                classify(x, net) if check.call_count == 1 else layers
            )
            self.assertEqual(recover_gaps(block, layers, 0, 1, None, rate), [])
            self.assertEqual(check.call_count, 2)

    def test_band_fragments_round_trip_without_moving_the_main_audio(self):
        from io import BytesIO

        from direct_cli import split_guitar

        layers = np.arange(80, dtype="f").reshape(4, 10, 2)
        fragments = [(1, layers[0, 1:4]), (6, layers[0, 6:8])]

        def predict(mix, network, labels, *, gaps):
            gaps.extend(fragments)
            return layers

        buf = BytesIO()
        with (
            patch("separate.decode"),
            patch("separate.session"),
            patch("direct_cli.stems", side_effect=predict),
        ):
            write_bus("--band-gaps", Path("mix"), buf)
        result = []
        with patch("direct_cli.subprocess.check_output", return_value=buf.getvalue()):
            guitar, voice, drums, bass = split_guitar(Path("mix"), band=True, gaps=result)
        np.testing.assert_array_equal(guitar, layers[0])
        np.testing.assert_array_equal(voice, layers[1].mean(1))
        np.testing.assert_array_equal(drums, layers[2])
        np.testing.assert_array_equal(bass, layers[3].mean(1))
        for (a, x), (b, y) in zip(fragments, result, strict=True):
            self.assertEqual(a, b)
            np.testing.assert_array_equal(x, y)

    def test_long_progression_can_have_a_four_beat_accent(self):
        idx = np.arange(129)
        bands = np.zeros((len(idx), 2, 12))
        # A chord lasts four pulses. No return within the recurrence search.
        bands[idx, 0, (idx // 4) % 12] = 1
        values = np.resize([3.0, 0.0, 2.0, 0.0], len(idx))
        self.assertEqual(phrase_meter(2, 0, idx, bands, values), (4, 0))
        # Identical harmonic changes every two beats lack this distinction.
        bands[:] = 0
        bands[idx, 0, (idx // 2) % 12] = 1
        self.assertEqual(phrase_meter(2, 0, idx, bands, values), (2, 0))

    def test_overlapping_windows_preserve_both_channels(self):
        from unittest.mock import Mock

        x = np.random.default_rng(8).normal(size=(100, 2)).astype("f")
        net = Mock()
        net.run.side_effect = lambda _, inputs: [inputs["mix"][:, None]]
        with (
            patch("separate.N", 32),
            patch("separate.LABELS", ["Гитары"]),
            patch("separate.validate_prediction"),
        ):
            result = stems(x, net, ["Гитары"])
        np.testing.assert_allclose(result[0], x, atol=1e-6)

    def test_stem_windows_preserve_slot_order_and_crossfade(self):
        from unittest.mock import Mock

        net = Mock()
        x = np.arange(2 * 42, dtype="f").reshape(42, 2)

        def predict(_, inputs):
            block = inputs["mix"]
            return [np.stack([block + block[0, 0, 0], -block], axis=1)]

        net.run.side_effect = predict
        with (
            patch("separate.N", 32),
            patch("separate.LABELS", ["one", "two"]),
            patch("separate.validate_prediction"),
        ):
            short = stems(x[:13], net, ["two", "one"])
            full = stems(x, net, ["two", "one"])
        np.testing.assert_array_equal(short, [-x[:13], x[:13]])
        expected = x.copy()
        a = np.linspace(0, 1, 22, dtype="f")[:, None]
        expected[10:32] = x[10:32] * (1 - a) + (x[10:32] + 20) * a
        expected[32:] += 20
        np.testing.assert_array_equal(full[1], expected)
        np.testing.assert_allclose(full[0], -x, rtol=1e-6)

    def test_band_bus_order_and_channel_count(self):
        from io import BytesIO

        layers = np.arange(32, dtype="f").reshape(4, 4, 2)
        buf = BytesIO()
        with (
            patch("separate.decode"),
            patch("separate.session"),
            patch("direct_cli.stems", return_value=layers) as run,
        ):
            write_bus("--band", Path("mix"), buf)
        self.assertEqual(run.call_args.args[2], ["Гитары", "Вокал", "Ударные", "Бас"])
        np.testing.assert_equal(
            np.frombuffer(buf.getvalue(), "<f4"),
            np.r_[layers[0].ravel(), layers[1].mean(1), layers[2].ravel(), layers[3].mean(1)],
        )

    def test_three_eighths_need_no_tie(self):
        self.assertEqual(list(chunks(120, 480, {})), [(120, 360, "1/8.")])

    def test_duple_and_quadruple(self):
        idx = np.arange(65)
        p = np.zeros((65, 2, 12))
        p[idx, 0, (idx // 2) % 4] = 1
        self.assertEqual(
            phrase_meter(2, 0, idx, p, np.resize([3.0, 0.0, 2.0, 0.0], 65)), (4, 0)
        )
        p[:] = 0
        self.assertEqual(
            phrase_meter(2, 0, idx, p, np.resize([3.0, 0.0, 3.0, 0.0], 65)), (2, 0)
        )

    def test_keep_phrase_and_remove_isolated_duplicate(self):
        def note(t, p):
            return {"tick": t, "ticks": 240, "midi": p, "string": 1, "fret": p - 64}

        main = [note(0, 65), note(4000, 66)]
        keep, move, drop = prune(
            main, [note(0, 65), note(4000, 66), note(4300, 68)], STANDARD, {}, 1920
        )
        self.assertEqual((len(keep), move, drop), (2, 0, 1))

    def test_title_round_trip(self):
        with TemporaryDirectory() as tmp:
            a, b, c = [Path(tmp) / s for s in ("original.xml", "ru.xml", "latin.xml")]
            a.write_text(
                "<score-partwise><movement-title>Весна</movement-title></score-partwise>",
                encoding="utf8",
            )
            copy_for_gp6(a, b)
            copy_for_gp6(a, c, latin=True)
            self.assertTrue(b.read_bytes().isascii())
            self.assertEqual(ET.parse(b).findtext("movement-title"), "Весна")
            self.assertEqual(ET.parse(c).findtext("movement-title"), "Vesna")
