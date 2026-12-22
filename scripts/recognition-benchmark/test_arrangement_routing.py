import unittest
from unittest.mock import Mock, patch

import numpy as np
from desktop_ensemble import decode_arrangement


class ArrangementRoutingTests(unittest.TestCase):
    def route(self, trial, count=2):
        mix = np.zeros(100)
        mono = np.ones(100)
        stereo = np.ones((100, 2))
        parts = tuple(np.zeros(100) for _ in range(count))
        channels = tuple(np.zeros((100, 2)) for _ in range(count))
        decoder = Mock(side_effect=[trial, {'original': True}])
        with (
            patch('observations.pcm', return_value=(mono, stereo)) as read,
            patch('observations.feature_binary', return_value='binary'),
            patch('observations.observe', return_value='bus features'),
        ):
            result = decode_arrangement(
                mix,
                None,
                None,
                parts,
                None,
                ['a'] * count,
                stereo_parts=channels,
                bus='clean.wav',
                decoder=decoder,
            )
        if count == 2:
            read.assert_called_once_with('clean.wav', keep_stereo=True)
            first = decoder.call_args_list[0]
            self.assertIs(first.args[3][0], mono)
            self.assertEqual(first.args[5], ['bus features'])
            self.assertTrue(first.kwargs['role_trial'])
        else:
            read.assert_not_called()
        if result.get('original'):
            self.assertIs(decoder.call_args.args[3], parts)
            self.assertIs(decoder.call_args.kwargs['stereo_parts'], channels)
        return result, decoder.call_count

    def test_confirmed_layers(self):
        self.assertEqual(
            self.route({'_confirmed_roles': True, 'tracks': [1, 2]}), ({'tracks': [1, 2]}, 1)
        )

    def test_two_tracks_alone_do_not_prove_playing_roles(self):
        self.assertEqual(self.route({'tracks': [1, 2]}), ({'original': True}, 2))

    def test_invalid_candidate_preserves_separate_tracks(self):
        self.assertEqual(self.route(ValueError('invalid fingering')), ({'original': True}, 2))

    def test_no_merge_for_other_track_counts(self):
        for count in (1, 3):
            self.assertEqual(self.route({'original': True}, count), ({'original': True}, 1))
