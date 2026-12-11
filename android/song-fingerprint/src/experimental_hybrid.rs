//! Experimental note-event recall repair: preserve only highly corroborated
//! attacks omitted by temporal Viterbi, without accepting all threshold spikes.
//! Disabled in Android/iOS release builds. Must outperform both base engines
//! on independently chosen TRAIN/dev audio before any consideration for shipping.
use crate::note_events::{self, NoteEvent, NoteEvents, NoteFrames, MAX_NOTE_EVENTS};
use std::collections::{BTreeSet, HashMap};

const MIN_FALLBACK_ONSET: f32 = 0.75;
const MIN_FALLBACK_PITCH: f32 = 0.70;
const SAME_ATTACK_SECONDS: f64 = 0.07;

/// Pure combination of two independently decoded event collections from the
/// SAME immutable Basic Pitch frame stream. No labels, song IDs or known BPM.
pub(crate) fn merge_events(mut temporal: NoteEvents, original: NoteEvents) -> NoteEvents {
    // Strong new attacks may have failed the temporal occupancy transition.
    // Do not duplicate them when the Viterbi decoder already captured a
    // slightly earlier/later instance of the SAME pitch and pluck.
    // A long recording may have thousands of detected attacks. Comparing
    // every original event with every temporal event is quadratic and defeats
    // the mobile memory/latency constraints. Index microsecond onset stamps
    // by pitch and use a bounded B-tree interval query instead.
    const MICROS: f64 = 1_000_000.0;
    let tolerance = (SAME_ATTACK_SECONDS * MICROS).round() as i64;
    let mut seen: HashMap<usize, BTreeSet<i64>> = HashMap::new();
    for note in &temporal.events {
        let stamp = (note.start * MICROS).round() as i64;
        seen.entry(note.midi).or_default().insert(stamp);
    }
    for note in original.events {
        if note.onset_evidence < MIN_FALLBACK_ONSET
            || note.note_evidence < MIN_FALLBACK_PITCH
        {
            continue;
        }
        let stamp = (note.start * MICROS).round() as i64;
        let pitches = seen.entry(note.midi).or_default();
        if pitches.range(stamp.saturating_sub(tolerance)..=stamp.saturating_add(tolerance))
            .next().is_some()
        {
            continue;
        }
        pitches.insert(stamp);
        temporal.events.push(note);
    }
    temporal.events.sort_by(|a, b| a.start.total_cmp(&b.start)
        .then(a.midi.cmp(&b.midi)).then(a.end.total_cmp(&b.end)));
    note_events::suppress_octave_shadows(&mut temporal.events);
    if temporal.events.len() > MAX_NOTE_EVENTS {
        let dropped = temporal.events[MAX_NOTE_EVENTS].start;
        temporal.coverage_end = temporal.coverage_end.min(dropped);
        temporal.events.truncate(MAX_NOTE_EVENTS);
        temporal.truncated = true;
    }
    // Retain the temporal decoder's existing coverage guarantee; the
    // fallback does not truncate any prior temporal result.
    temporal
}

pub(crate) fn decode(source: &impl NoteFrames, duration: f64) -> NoteEvents {
    let temporal = crate::experimental_event_hmm::decode(source, duration);
    let baseline = note_events::decode(source, duration);
    merge_events(temporal, baseline)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn note(start: f64, midi: usize, onset: f32, level: f32) -> NoteEvent {
        NoteEvent {
            start, end: start + 0.3, midi,
            note_evidence: level, onset_evidence: onset,
            onset_rise_evidence: 0.0, offset_fall_evidence: 0.0,
        }
    }
    fn events(values: Vec<NoteEvent>) -> NoteEvents {
        NoteEvents {events: values, truncated: false, coverage_end: 5.0}
    }

    #[test]
    fn only_high_confidence_missing_attacks_reenter_temporal_track() {
        let temporal = events(vec![note(0.1, 52, 0.81, 0.90)]);
        let original = events(vec![
            note(0.12, 52, 0.9, 0.9), // already covered, no duplicate
            note(0.8, 57, 0.77, 0.81), // independent clearly heard note
            note(1.1, 59, 0.74, 0.99), // below onset corroboration
            note(1.4, 60, 0.9, 0.69), // below pitch corroboration
        ]);
        let joined = merge_events(temporal, original);
        assert_eq!(joined.events.len(), 2);
        assert_eq!(joined.events.iter().map(|e|e.midi).collect::<Vec<_>>(), vec![52,57]);
        assert_eq!(joined.coverage_end, 5.0);
        assert!(!joined.truncated);
    }

    #[test]
    fn repeated_original_plucks_do_not_enter_twice_inside_one_attack_window() {
        let output = merge_events(events(vec![]), events(vec![
            note(0.2, 52, 0.9, 0.8),
            note(0.23, 52, 0.9, 0.8),
            note(0.5, 52, 0.9, 0.8),
            note(0.24, 57, 0.9, 0.8),
        ]));
        assert_eq!(output.events.len(), 3);
        assert_eq!(output.events.iter().map(|e| e.midi).collect::<Vec<_>>(),
                   vec![52, 57, 52]);
    }

    #[test]
    fn same_pitch_replucks_outside_70ms_remain_separate() {
        let joined = merge_events(events(vec![note(0.1, 52, 0.8, 0.9)]),
                                  events(vec![note(0.3, 52, 0.9, 0.9)]));
        assert_eq!(joined.events.len(), 2);
        assert!(joined.events[0].start < joined.events[1].start);
    }
}
