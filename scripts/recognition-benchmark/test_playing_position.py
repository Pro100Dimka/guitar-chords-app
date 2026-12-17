import unittest

from playing_position import STANDARD, arrange, select_sections


def track(tuning, entries):
    return {
        'setup': {'tuning': list(tuning), 'capo': 0},
        'notes': [
            {
                'midi': tuning[6 - s] + f,
                'string': s,
                'fret': f,
                'tick': i * 480,
                'ticks': 480,
                'start': i * 0.2,
                'end': i * 0.2 + 0.19,
                'techniques': [],
            }
            for i, s, f in entries
        ],
    }


class PositionTests(unittest.TestCase):
    def test_roll_must_be_playable_before_last_string_is_released(self):
        from playing_position import plan

        notes = track(STANDARD, [(0, 4, 2), (1, 5, 10), (1, 4, 9)])['notes']
        for n in notes:
            n['techniques'] = ['slide']
        notes[0]['end'] = notes[2]['start'] = .27
        self.assertIsNone(plan(notes, STANDARD, 0))
        notes[0]['end'] = .20
        self.assertIsNotNone(plan(notes, STANDARD, 0))

    def test_open_string_does_not_erase_a_position_change(self):
        part = track(STANDARD, [(0, 1, 3), (1, 4, 0), (2, 3, 0), (3, 2, 6)])
        arrange(part, [0])
        frets = [n['fret'] for n in part['notes'] if n['fret']]
        self.assertLessEqual(max(frets) - min(frets), 2)

    def test_cannot_splice_paths_across_a_held_string(self):
        notes = track(STANDARD, [(0, 3, 5), (1, 2, 3), (2, 4, 8)])['notes']
        original = [(3, 5), (2, 3), (4, 8)]
        alternate = [(2, 1), (3, 7), (3, 3)]
        for field, value in [('ticks', 960), ('end', 0.5)]:
            held = [dict(n) for n in notes]
            held[1][field] = value
            self.assertIn(
                select_sections(held, original, alternate, [0, 960]), [original, alternate]
            )

    def test_repeated_figures_keep_their_strings(self):
        part = track(STANDARD, [(0, 4, 5), (1, 3, 5), (2, 2, 5), (6, 3, 0), (7, 2, 1), (8, 1, 0)])
        arrange(part)
        strings = [n['string'] for n in part['notes']]
        self.assertEqual(strings[:3], strings[3:])

    def test_playable_standard_can_lose_to_a_more_compact_tuning(self):
        figure = [(6, 1), (5, 3), (4, 3), (3, 2), (2, 1)]
        part = track(STANDARD, [(i, s, f) for i, (s, f) in enumerate(figure * 6)])
        original = [(n['midi'], n['tick'], n['ticks']) for n in part['notes']]
        arrange(part)
        self.assertNotEqual(tuple(part['setup']['tuning']), STANDARD)
        self.assertEqual(original, [(n['midi'], n['tick'], n['ticks']) for n in part['notes']])
        for n in part['notes']:
            self.assertEqual(n['midi'], part['setup']['tuning'][6 - n['string']] + n['fret'])

    def test_standard_first(self):
        part = track([x - 2 for x in STANDARD], [(0, 6, 2), (1, 5, 2), (2, 4, 2)])
        arrange(part)
        self.assertEqual(tuple(part['setup']['tuning']), STANDARD)
        self.assertEqual([n['midi'] for n in part['notes']], [40, 45, 50])

    def test_bass_out_of_range(self):
        low = (38, *STANDARD[1:])
        part = track(low, [(0, 6, 0), (1, 6, 2)])
        arrange(part)
        self.assertEqual(tuple(part['setup']['tuning']), low)

    def test_repeated_pitch(self):
        part = track(STANDARD, [(0, 5, 10), (1, 4, 5), (2, 5, 10), (3, 4, 5)])
        arrange(part)
        self.assertEqual(len({n['string'] for n in part['notes']}), 1)

    def test_held_unison(self):
        part = track([x - 2 for x in STANDARD], [(0, 4, 0), (1, 6, 10), (1, 5, 12)])
        part['notes'][0].update(end=0.5, ticks=1440)
        arrange(part)
        self.assertEqual(part['setup']['tuning'][0], 38)
        self.assertEqual(part['notes'][0]['ticks'], 1440)
        self.assertEqual(len({n['string'] for n in part['notes']}), 3)
