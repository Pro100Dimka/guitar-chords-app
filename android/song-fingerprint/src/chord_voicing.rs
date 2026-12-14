//! Refine a decoded harmony only when its sustained voicing is observable.
//! Keep the root path small: adding every voicing to the Viterbi lattice
//! would multiply its memory cost and make inversion changes look like roots.
use super::{NoteStorage, Segment, FIRST_MIDI_NOTE, NAMES, QUALITIES};

const EXTENSIONS: &[(&str, &[usize])] = &[
    ("dim7", &[0, 3, 6, 9]),
    ("m7b5", &[0, 3, 6, 10]),
    ("mMaj7", &[0, 3, 7, 11]),
    ("7sus4", &[0, 5, 7, 10]),
    ("7b5", &[0, 4, 6, 10]),
    ("7#5", &[0, 4, 8, 10]),
    ("9", &[0, 2, 4, 7, 10]),
    ("m9", &[0, 2, 3, 7, 10]),
    ("maj9", &[0, 2, 4, 7, 11]),
    ("7b9", &[0, 1, 4, 7, 10]),
    ("7#9", &[0, 3, 4, 7, 10]),
];

fn pitch_set(root: usize, tones: &[usize]) -> u16 {
    tones
        .iter()
        .fold(0, |mask, tone| mask | (1 << ((root + tone) % 12)))
}

pub(super) fn refine(storage: &NoteStorage, segments: &mut [Segment]) {
    for segment in segments {
        if segment.chord == "N" {
            continue;
        }
        let name_len = 1 + usize::from(segment.chord.as_bytes().get(1) == Some(&b'#'));
        let (name, suffix) = segment.chord.split_at(name_len);
        let Some(root) = NAMES.iter().position(|&n| name == n) else {
            continue;
        };
        let Some((_, tones)) = QUALITIES.iter().find(|(s, _)| suffix == *s) else {
            continue;
        };

        let (lo, hi) = storage.range(segment.start, segment.end);
        let mut bass = [0.0; 12];
        let mut support = [0.0; 12];
        let mut attacks = 0u16;
        let mut polyphony = 0.0;
        let mut voiced = 0.0;
        for frame in lo..hi {
            let f = storage.get(frame);
            let seconds = (f.end.min(segment.end) - f.start.max(segment.start)).max(0.0);
            let mut set = 0u16;
            for (index, &strength) in f.notes.iter().enumerate() {
                if strength < 0.40 {
                    continue;
                }
                let pc = (index + FIRST_MIDI_NOTE) % 12;
                if set == 0 {
                    bass[pc] += seconds;
                    voiced += seconds;
                }
                if set & (1 << pc) == 0 {
                    support[pc] += seconds;
                    set |= 1 << pc;
                }
                if f.onsets[index] >= 0.5 || strength >= 0.65 {
                    attacks |= 1 << pc;
                }
            }
            if set.count_ones() >= 3 {
                polyphony += seconds;
            }
        }
        // Avoid naming a passing bass, an isolated melody, or an arpeggio
        // whose sequential notes do not establish a persistent lowest voice.
        if voiced < 0.12 || polyphony < 0.35 * voiced {
            continue;
        }
        let stable = (0..12).fold(0u16, |mask, pc| {
            if support[pc] >= 0.4 * voiced {
                mask | (1 << pc)
            } else {
                mask
            }
        });
        let lowest = (0..12).find(|&pc| bass[pc] > voiced * 0.60 && attacks & (1 << pc) != 0);
        let mut quality = suffix;
        let mut base = root;
        let mut chord = pitch_set(root, tones);
        // Require every additional pitch class to have its own onset or
        // strong activity and to last through a substantial part of the
        // harmony. Prefer the bass in symmetric diminished voicings.
        if stable.count_ones() >= 4 && stable & attacks == stable {
            if let Some((candidate, suffix)) = lowest.into_iter().chain([root]).find_map(|r| {
                EXTENSIONS.iter().find_map(|&(s, formula)| {
                    (pitch_set(r, formula) == stable && (r == root || s == "dim7"))
                        .then_some((r, s))
                })
            }) {
                base = candidate;
                quality = suffix;
                chord = stable;
            }
        }
        let mut label = format!("{}{quality}", NAMES[base]);
        if let Some(b) = lowest {
            if b != base && chord & (1 << b) != 0 && stable & chord == chord {
                label.push('/');
                label.push_str(NAMES[b]);
            }
        }
        segment.chord = label;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::chord_notes::{NoteFrame, NOTE_COUNT};

    fn classify(label: &str, held: &[usize], passing: &[usize]) -> String {
        let mut notes = NoteStorage::default();
        notes.extend(
            (0..100)
                .map(|i| {
                    let mut frame = NoteFrame {
                        time: (i as f64 + 0.5) / 100.0,
                        start: i as f64 / 100.0,
                        end: (i + 1) as f64 / 100.0,
                        notes: [0.0; NOTE_COUNT],
                        onsets: [0.0; NOTE_COUNT],
                    };
                    for &midi in held.iter().chain(passing.iter().filter(|_| i < 15)) {
                        frame.notes[midi - FIRST_MIDI_NOTE] = 0.8;
                        if i == 0 {
                            frame.onsets[midi - FIRST_MIDI_NOTE] = 0.9;
                        }
                    }
                    frame
                })
                .collect(),
        );
        let mut segments = [Segment {
            start: 0.0,
            end: 1.0,
            chord: label.into(),
            confidence: 0.8,
        }];
        refine(&notes, &mut segments);
        segments[0].chord.clone()
    }

    #[test]
    fn sustained_extensions_and_bass_are_distinct_from_short_melody_notes() {
        assert_eq!(classify("C7", &[48, 52, 55, 58, 62], &[]), "C9");
        assert_eq!(classify("C7", &[48, 52, 55, 58], &[40, 62]), "C7");
        assert_eq!(classify("Am7", &[43, 45, 52, 60, 71], &[]), "Am9/G");
        assert_eq!(classify("D#dim", &[36, 51, 54, 57], &[]), "Cdim7");
        assert_eq!(classify("G", &[47, 50, 55], &[]), "G/B");
        assert_eq!(classify("C", &[48, 52, 55], &[40]), "C");
        assert_eq!(classify("N", &[48, 52, 55], &[]), "N");
    }
}
