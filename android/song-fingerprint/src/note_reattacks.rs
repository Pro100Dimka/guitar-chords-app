//! Conservative same-pitch continuation repair. An onset head can react to a
//! different string even while this pitch's note head is declining. Only
//! merge adjacent intervals when the pitch head continues to decay through
//! that onset and does not recover afterward. A loud peer alone is not enough.
use super::{NoteEvent, NoteFrames};
use crate::chord_notes::{FIRST_MIDI_NOTE, NOTE_COUNT};

const PEER_RADIUS: f64 = 0.047;
const MIN_PREVIOUS_DURATION: f64 = 0.068;
const STRONGER_PEER_MARGIN: f32 = 0.10;
const CLEAR_ONSET: f32 = 0.70;
const MIN_ONSET: f32 = 0.50;
const ADJACENT_EPSILON: f64 = 1e-6;

// Keep harmonic counterparts out of the peer check: a real, quiet re-pluck
// can excite its own stronger overtone, rather than a different string.
fn independent_pitch(a: usize, b: usize) -> bool {
    let distance = a.abs_diff(b) as f64;
    (1..=8).all(|h| (distance - 12.0 * (h as f64).log2()).abs() > 0.4)
}

fn first_frame_at(source: &impl NoteFrames, time: f64) -> usize {
    let (mut low, mut high) = (0, source.len());
    while low < high {
        let mid = low + (high - low) / 2;
        if source.frame(mid).time < time {
            low = mid + 1;
        } else {
            high = mid;
        }
    }
    low
}

/// Require a definite downward pitch trajectory, not merely a weak pitch or
/// no amplitude increase. Preserve steady, saturated and recovering note
/// heads, weak independently confirmed attacks, and incomplete observations.
fn continued_decay(source: &impl NoteFrames, pitch: usize, onset: f64) -> bool {
    let mut pre_count = 0;
    let mut near_count = 0;
    let mut post_count = 0;
    let mut near_first = 0.0f32;
    let mut near_last = 0.0f32;
    let mut near_min = 1.0f32;
    let mut post_max = 0.0f32;
    let mut first_time = None;
    let mut last_time = None;
    for index in first_frame_at(source, onset - 0.130)..source.len() {
        let frame = source.frame(index);
        let dt = frame.time - onset;
        if dt >= 0.140 {
            break;
        }
        let value = frame.notes[pitch];
        if !dt.is_finite() || !value.is_finite() || !(0.0..=1.0).contains(&value) {
            return false;
        }
        // Center timestamps are normally 11.61ms apart (shorter at inference
        // seams). Never infer a continuous trend across missing observations.
        if let Some(previous_time) = last_time {
            let gap = frame.time - previous_time;
            if gap <= 0.0 || gap > 0.025 {
                return false;
            }
        }
        first_time.get_or_insert(frame.time);
        last_time = Some(frame.time);
        if dt < -0.045 {
            pre_count += 1;
        } else if dt < 0.055 {
            if near_count == 0 {
                near_first = value;
            }
            // A brief genuine re-pluck may rise then decay before the post
            // window. Do not erase its attack just because net trend is down.
            if near_count > 0 && value > near_min + 0.08 {
                return false;
            }
            near_count += 1;
            near_last = value;
            near_min = near_min.min(value);
        } else {
            post_count += 1;
            post_max = post_max.max(value);
        }
    }
    first_time.is_some_and(|t| t - onset <= -0.105)
        && last_time.is_some_and(|t| t - onset >= 0.115)
        && pre_count >= 2
        && near_count >= 2
        && post_count >= 2
        && near_last - near_first <= -0.08
        && post_max <= near_min + 0.03
}

/// Input events have already been collected in chronological order. Make
/// every decision using only the original events and model observations.
/// Merge accepted continuations afterward, without fabricating a new attack,
/// modifying the coverage boundary, or extending over a release/gap.
pub(super) fn merge_correlated_decays(source: &impl NoteFrames, events: &mut Vec<NoteEvent>) {
    let mut previous_by_pitch = [None; NOTE_COUNT];
    let mut merges = vec![None; events.len()];
    let (mut peer_start, mut peer_end) = (0, 0);
    for (index, current) in events.iter().enumerate() {
        let Some(pitch) = current.midi.checked_sub(FIRST_MIDI_NOTE) else {
            continue;
        };
        if pitch >= NOTE_COUNT {
            continue;
        }
        let previous = previous_by_pitch[pitch].replace(index);
        let Some(previous) = previous else {
            continue;
        };
        let previous_event = &events[previous];
        // A real gap, overlap, or release disqualifies a continuation.
        // Only ordinary moderate onset-head events are eligible; a rise
        // independently confirmed by the note head must survive.
        if !current.start.is_finite()
            || !current.end.is_finite()
            || current.end <= current.start
            || !previous_event.start.is_finite()
            || !previous_event.end.is_finite()
            || (current.start - previous_event.end).abs() > ADJACENT_EPSILON
            || previous_event.end - previous_event.start < MIN_PREVIOUS_DURATION
            || !(previous_event.onset_evidence >= MIN_ONSET
                || (previous_event.onset_evidence >= 0.32
                    && previous_event.onset_rise_evidence >= 0.28))
            || previous_event.offset_fall_evidence != 0.0
            || current.onset_rise_evidence != 0.0
            || !(MIN_ONSET..CLEAR_ONSET).contains(&current.onset_evidence)
        {
            continue;
        }
        while peer_start < events.len()
            && events[peer_start].start <= current.start - PEER_RADIUS
        {
            peer_start += 1;
        }
        peer_end = peer_end.max(peer_start);
        while peer_end < events.len() && events[peer_end].start < current.start + PEER_RADIUS {
            peer_end += 1;
        }
        // A dense attack can be a genuine chord, with some strings still
        // sounding from a preceding stroke. Do not infer a false reattack
        // from another string when more than two attacks share this window.
        if peer_end - peer_start != 2 {
            continue;
        }
        let stronger_peer = events[peer_start..peer_end].iter().any(|peer| {
            (peer.start - current.start).abs() < PEER_RADIUS
                && peer.onset_evidence.is_finite()
                && peer.onset_evidence >= current.onset_evidence + STRONGER_PEER_MARGIN
                && independent_pitch(current.midi, peer.midi)
        });
        if stronger_peer && continued_decay(source, pitch, current.start) {
            merges[index] = Some(previous);
        }
    }
    if !merges.iter().any(Option::is_some) {
        return;
    }
    // Reconstruct in original chronological order. Merges into a prior
    // continuation use its retained owner, but never change the decisions.
    let original = std::mem::take(events);
    let mut retained_index = vec![0; original.len()];
    events.reserve(original.len());
    for (index, event) in original.into_iter().enumerate() {
        if let Some(previous) = merges[index] {
            let owner = retained_index[previous];
            retained_index[index] = owner;
            let retained = &mut events[owner];
            retained.end = retained.end.max(event.end);
            retained.note_evidence = retained.note_evidence.max(event.note_evidence);
            retained.offset_fall_evidence = event.offset_fall_evidence;
        } else {
            retained_index[index] = events.len();
            events.push(event);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::chord_notes::NoteFrame;

    struct Frames(Vec<NoteFrame>);
    impl NoteFrames for Frames {
        fn len(&self) -> usize {
            self.0.len()
        }
        fn frame(&self, index: usize) -> &NoteFrame {
            &self.0[index]
        }
    }

    fn frames(midi: usize, recovering: bool) -> Frames {
        Frames(
            (0..120)
                .map(|i| {
                    let t = (i as f64 + 0.5) * 0.01;
                    // Prior pitch decays steadily through 0.50 s. A quiet
                    // genuine second attack has a pitch-head recovery even
                    // when a louder neighboring note is also attacked.
                    let strength = if t < 0.455 {
                        0.80
                    } else if t < 0.505 {
                        0.80 - ((t - 0.455) / 0.05) as f32 * 0.18
                    } else if recovering {
                        (0.62 + ((t - 0.505) / 0.05) as f32 * 0.22).min(0.84)
                    } else {
                        (0.62 - ((t - 0.505) / 0.05) as f32 * 0.15).max(0.12)
                    };
                    let mut notes = [0.0; NOTE_COUNT];
                    notes[midi - FIRST_MIDI_NOTE] = strength;
                    NoteFrame {
                        time: t,
                        start: i as f64 * 0.01,
                        end: (i + 1) as f64 * 0.01,
                        notes,
                        onsets: [0.0; NOTE_COUNT],
                    }
                })
                .collect(),
        )
    }

    fn note(start: f64, end: f64, midi: usize, onset: f32, release: f32) -> NoteEvent {
        NoteEvent {
            start,
            end,
            midi,
            note_evidence: 0.75,
            onset_evidence: onset,
            onset_rise_evidence: 0.0,
            offset_fall_evidence: release,
        }
    }

    fn scenario() -> Vec<NoteEvent> {
        vec![
            note(0.20, 0.50, 45, 0.88, 0.0),
            note(0.50, 0.68, 45, 0.55, 0.39),
            note(0.50, 0.73, 50, 0.91, 0.42),
        ]
    }

    #[test]
    fn correlated_decay_merges_only_the_repeated_pitch_and_transfers_release() {
        let mut events = scenario();
        merge_correlated_decays(&frames(45, false), &mut events);
        assert_eq!(events.len(), 2);
        assert_eq!(events[0].midi, 45);
        assert_eq!(events[0].start, 0.20);
        assert_eq!(events[0].end, 0.68);
        assert_eq!(events[0].onset_evidence, 0.88);
        assert_eq!(events[0].offset_fall_evidence, 0.39);
        assert_eq!(events[1].midi, 50);
        assert_eq!(events[1].start, 0.50);
        assert_eq!(events[1].end, 0.73);
        assert_eq!(events[1].offset_fall_evidence, 0.42);
    }

    #[test]
    fn simultaneous_quiet_pluck_with_pitch_recovery_is_preserved() {
        let mut events = scenario();
        merge_correlated_decays(&frames(45, true), &mut events);
        assert_eq!(events.len(), 3);
    }

    #[test]
    fn a_third_coincident_attack_protects_a_possible_real_chord_stroke() {
        let mut events = scenario();
        events.push(note(0.52, 0.72, 57, 0.76, 0.0));
        merge_correlated_decays(&frames(45, false), &mut events);
        assert_eq!(events.len(), 4);
    }

    #[test]
    fn clear_attacks_harmonic_peers_releases_gaps_and_unknowns_are_preserved() {
        for variant in 0..9 {
            let mut events = scenario();
            let mut input = frames(45, false);
            match variant {
                0 => events[1].onset_evidence = 0.76,
                1 => events[2].midi = 57, // own octave is not an independent peer
                2 => events[0].end = 0.49, // do not fill even a quiet 10ms gap
                3 => events[0].offset_fall_evidence = 0.50,
                4 => events[1].onset_rise_evidence = 0.28,
                5 => input.0.truncate(59), // incomplete post-onset window
                6 => events[2].onset_evidence = 0.57,
                7 => events[0].onset_evidence = 0.0, // preserve first real attack after prefix
                8 => {
                    // A short recovery inside the near window, then decay.
                    input.0[51].notes[45 - FIRST_MIDI_NOTE] = 0.77;
                }
                _ => unreachable!(),
            }
            merge_correlated_decays(&input, &mut events);
            assert_eq!(events.len(), 3, "variant {variant}");
        }
    }
}
