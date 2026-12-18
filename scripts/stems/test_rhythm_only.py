import unittest
from unittest.mock import patch
from pathlib import Path
import tempfile

import numpy as np

from rhythm_only import attacks, pulse, run, RATE


class RhythmTests(unittest.TestCase):
    def test_separate_then_pass_only_guitar_to_rhythm(self):
        with tempfile.TemporaryDirectory() as tmp:
            source = Path(tmp)/'source.mp3'
            output = Path(tmp)/'output'
            def fake_export(audio, folder, **options):
                self.assertTrue(options['single_bus'])
                self.assertTrue(options['guitar_types'])
                for stem in ['Гитары.wav', 'Электрогитара.wav', 'Бас.wav', 'Вокал.wav']:
                    (folder/stem).touch()

            with (patch('separate.decode') as decode,
                  patch('separate.export', side_effect=fake_export),
                  patch('rhythm_only.subprocess.run') as worker):
                run(source, output)
            decode.assert_called_once_with(source)
            self.assertEqual(worker.call_count, 2)
            for call, name in zip(worker.call_args_list, ['Гитары', 'Электрогитара']):
                args = call.args[0]
                self.assertNotIn(source, args)
                self.assertEqual(args[-3], args[-2].parent/(name+'.wav'))
                self.assertEqual(args[-2].name, name)
            self.assertEqual(sorted(p.name for p in output.iterdir()),
                             ['Бас.wav', 'Вокал.wav', 'Гитары', 'Гитары.wav',
                              'Электрогитара', 'Электрогитара.wav'])

    def test_pickup_before_first_beat(self):
        logits = np.full((900, 2), -6.)
        logits[25::50, 0] = 6
        np.testing.assert_allclose(pulse(logits), np.arange(.5, 18., 1))

    def test_no_clicks_for_silence(self):
        self.assertEqual(attacks(np.zeros((RATE*3, 2)), np.arange(0, 3, .5)), [])

    def test_syncopation_rest_and_sustain(self):
        x = np.zeros((RATE*18, 2))
        expected = []
        for b in range(4):
            for offset, length in [(0, .6), (1, .32), (1.5, .32), (3, .6)]:
                when = .5+b*4+offset
                expected.append(when)
                start = round(when*RATE)
                u = np.arange(round(length*RATE))/RATE
                x[start:start+len(u)] = (np.sin(2*np.pi*220*u)*np.exp(-u*5))[:, None]
        hits = attacks(x, np.arange(.5, 18., 1))
        np.testing.assert_allclose([t for t, _ in hits], expected, atol=.015)

    def test_held_string_across_beats(self):
        t = np.arange(3*RATE)/RATE
        x = np.zeros((len(t), 2))
        x[RATE//2:, 0] = (np.sin(2*np.pi*330*t)*np.exp(-t))[:-RATE//2]
        hits = attacks(x, np.arange(0, 3, .5))
        np.testing.assert_allclose([t for t, _ in hits], [.5], atol=.015)
