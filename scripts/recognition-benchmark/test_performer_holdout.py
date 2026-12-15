"""Offline contract checks; no real audio or download is needed."""
import copy
import json
import tempfile
from collections import Counter
from pathlib import Path
from unittest import TestCase, main

from performer_holdout import load_manifest, note_reference, tasks


class PerformerHoldoutTest(TestCase):
    def test_fixed_performer_split(self):
        rows = load_manifest()["recordings"]
        self.assertEqual(Counter(row["split"] for row in rows),
                         {"train": 40, "validation": 10, "holdout": 10})
        self.assertEqual(len(tasks()), 60)
        self.assertEqual(len({row["id"] for row in rows}), 60)
        self.assertEqual(
            {row["id"]: row["note_onset_offset_seconds"] for row in rows
             if row["note_onset_offset_seconds"]},
            {"04_BN3-154-E_comp": -.409, "04_Jazz1-200-B_comp": -.309},
        )

    def test_reject_duplicate_id(self):
        data = copy.deepcopy(load_manifest())
        data["recordings"][1]["id"] = data["recordings"][0]["id"]
        with tempfile.TemporaryDirectory() as root:
            p = Path(root) / "manifest.json"
            p.write_text(json.dumps(data))
            with self.assertRaisesRegex(ValueError, "unique"):
                load_manifest(p)

    def test_documented_correction_preserves_unisons_and_bars(self):
        # This is an original synthetic annotation-only fixture, not a copy of
        # any corpus note or user recording.
        ann = {
            "file_metadata": {"duration": 2.0},
            "annotations": [
                {"namespace": "note_midi", "annotation_metadata": {"data_source": str(s)},
                 "data": [{"time": .308, "duration": .2, "value": 60.1}] if s < 2 else []}
                for s in range(6)
            ] + [
                {"namespace": "beat_position", "data": [
                    {"time": 0.0, "value": {"num_beats": 4, "beat_units": 4, "position": 1}}
                ]},
                {"namespace": "tempo", "data": [{"value": 120.0}]},
            ],
        }
        take = {"id": "synthetic", "annotation_member": "synthetic.jams",
                "take": "solo", "note_onset_offset_seconds": -.309}
        raw = note_reference(take, ann, corrected=False)
        corrected = note_reference(take, ann, corrected=True)
        self.assertEqual([n[0] for n in raw["notes"]], [.308, .308])
        self.assertEqual([n[0] for n in corrected["notes"]], [0.0, 0.0])
        self.assertEqual([n[2] for n in corrected["notes"]], [60, 60])
        self.assertEqual([n[3] for n in corrected["string_note_labels"]], [0, 1])
        self.assertEqual(raw["bars"], corrected["bars"])


if __name__ == "__main__":
    main()
