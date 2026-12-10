//! Experimental note-event recall repair: preserve only highly corroborated
//! attacks omitted by temporal Viterbi, without accepting all threshold spikes.
//! Disabled in Android/iOS release builds. Must outperform both base engines
//! on independently chosen TRAIN/dev audio before any consideration for shipping.
use crate::note_events::{self, NoteEvent, NoteEvents, NoteFrames, MAX_NOTE_EVENTS};

const MIN_FALLBACK_ONSET: f32 = 0.75;
const MIN_FALLBACK_PITCH: f32 = 0.70;
const SAME_ATTACK_SECONDS: f64 = 0.07;

/// Pure combination of two independently decoded event collections from the
/// SAME immutable Basic Pitch frame stream. No labels, song IDs or known BPM.
pub(crate) fn merge_events(mut temporal: NoteEvents, original: NoteEvents) -> NoteEvents {
    // Strong new attacks may have failed the temporal occupancy transition.
    // Do not duplicate them when the Viterbi decoder already captured a
    // slightly earlier/later instance of the SAME pitch and pluck.
    for note in original.events {
        if note.onset_evidence < MIN_FALLBACK_ONSET
            || note.note_evidence < MIN_FALLBACK_PITCH
            || temporal.events.iter().any(|old|
                old.midi == note.midi
                    && (old.start - note.start).abs() <= SAME_ATTACK_SECONDS
            )
        {
            continue;
        }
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
    temporal.coverage_end = temporal.coverage_end.min(original_coverage_floor());
    temporal
}

// No separate coverage loss is introduced by an empty merge: the temporal
// decoder's explicit earliest-drop coverage remains authoritative.
fn original_coverage_floor() -> f64 { f64::INFINITY }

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
        let temporal = events(vec![note(0.1, 52, .81, .90)]);
        let original = events(vec![
            note(.12, 52, .9, .9), // already covered, no duplicate
            note(.8, 57, .77, .81), // independent clearly heard note
            note(1.1, 59, .74, .99), // below onset corroboration
            note(1.4, 60, .9, .69), // below pitch corroboration
        ]);
        let joined = merge_events(temporal, original);
        assert_eq!(joined.events.len(), 2);
        assert_eq!(joined.events.iter().map(|e|e.midi).collect::<Vec<_>>(), vec![52,57]);
        assert_eq!(joined.coverage_end, 5.0);
        assert!(!joined.truncated);
    }

    #[test]
    fn same_pitch_replucks_outside_70ms_remain_separate() {
        let joined = merge_events(events(vec![note(.1, 52, .8, .9)]),
                                  events(vec![note(.3, 52, .9, .9)]));
        assert_eq!(joined.events.len(), 2);
        assert!(joined.events[0].start < joined.events[1].start);
    }
}
