//! Experimental 2-state Viterbi event tracker over Basic Pitch frame/onset heads.
//!
//! This research decoder is OFF in production and compiles only with the
//! experimental-note-hmm feature. The training-agnostic state costs below
//! are hypotheses, not calibrated probabilities. No reference score, song
//! identity or network input enters the model. Real-audio paired A/B is
//! mandatory before considering any replacement of the current decoder.
use crate::chord_notes::{FIRST_MIDI_NOTE, NOTE_COUNT};
use crate::note_events::{self, NoteEvent, NoteEvents, NoteFrames, MAX_NOTE_EVENTS};
use std::cmp::Ordering;
use std::collections::BinaryHeap;

// The previous broad lowering to 0.50 admitted 166 false events for 29
// recovered notes. Retain the proven 0.55 strong onset threshold and allow
// 0.50–0.55 only with independent recovery of the pitch-activity head.
const ONSET_MIN: f32 = 0.55;
const WEAK_ONSET_MIN: f32 = 0.50;
const MIN_ACTIVE: f32 = 0.40;
const MIN_SECONDS: f64 = 0.035;
const ATTACK_SEPARATION: f64 = 0.065;
const EPS: f64 = 1e-9;

fn round_time(time: f64) -> f64 {
    format!("{time:.6}").parse().unwrap_or(time)
}

fn event_order(a: &NoteEvent, b: &NoteEvent) -> Ordering {
    a.start.total_cmp(&b.start).then(a.midi.cmp(&b.midi)).then(a.end.total_cmp(&b.end))
}

struct EventRank(NoteEvent);
impl PartialEq for EventRank {
    fn eq(&self, other: &Self) -> bool { self.cmp(other) == Ordering::Equal }
}
impl Eq for EventRank {}
impl PartialOrd for EventRank {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> { Some(self.cmp(other)) }
}
impl Ord for EventRank {
    fn cmp(&self, other: &Self) -> Ordering { event_order(&self.0, &other.0) }
}
struct Limited {
    heap: BinaryHeap<EventRank>,
    first_dropped: Option<f64>,
    duration: f64,
}
impl Limited {
    fn new(duration: f64) -> Self {
        Self { heap: BinaryHeap::new(), first_dropped: None, duration: round_time(duration) }
    }
    fn dropped(&mut self, start: f64) {
        self.first_dropped = Some(self.first_dropped.map_or(start, |prev| prev.min(start)));
    }
    fn push(&mut self, mut e: NoteEvent) {
        e.start = round_time(e.start).clamp(0.0, self.duration);
        e.end = round_time(e.end).clamp(0.0, self.duration);
        if !e.start.is_finite() || !e.end.is_finite() || e.end <= e.start { return; }
        if self.heap.len() < MAX_NOTE_EVENTS {
            self.heap.push(EventRank(e));
        } else if self.heap.peek().is_some_and(|last| event_order(&e, &last.0).is_lt()) {
            let displaced = self.heap.pop().unwrap().0;
            self.dropped(displaced.start);
            self.heap.push(EventRank(e));
        } else {
            self.dropped(e.start);
        }
    }
    fn finish(self) -> NoteEvents {
        let mut events: Vec<_> = self.heap.into_iter().map(|e| e.0).collect();
        events.sort_by(event_order);
        note_events::suppress_octave_shadows(&mut events);
        NoteEvents {
            events,
            truncated: self.first_dropped.is_some(),
            coverage_end: self.first_dropped.unwrap_or(self.duration),
        }
    }
}

/// Temporal on/off state probabilities are decoded jointly over the complete
/// pitch sequence rather than thresholding isolated spectral or model peaks.
/// A time-varying attack cue may justify a new state even for a soft note,
/// but switching is penalized to bridge transient activity dropouts.
fn active_path(source: &impl NoteFrames, pitch: usize) -> Vec<bool> {
    let mut back = vec![[false; 2]; source.len()];
    let (mut off, mut on) = (0.0f32, -3.5f32);
    let mut last_activity = 0.0f32;
    for (i, step) in back.iter_mut().enumerate() {
        let frame = source.frame(i);
        let activity = frame.notes[pitch].clamp(0., 1.);
        let onset = frame.onsets[pitch].clamp(0., 1.);
        let rise = (activity - last_activity).max(0.);
        // A short acoustic dropout must cost less than two state changes.
        // These transition costs are research hypotheses and will be
        // compared with real reference attacks before any production use.
        let emission_on = (activity - 0.40) * 2.5;
        let emission_off = -emission_on;
        let off_hold = off;
        let off_release = on - 3.6;
        let on_hold = on;
        let on_attack = off - 3.2 + onset * 3.2 + rise * 2.0;
        step[0] = off_release > off_hold; // previous ON when current OFF
        step[1] = on_hold >= on_attack;    // previous ON when current ON
        let next_off = emission_off + off_hold.max(off_release);
        let next_on = emission_on + on_hold.max(on_attack);
        (off, on) = (next_off, next_on);
        last_activity = activity;
    }
    let mut state = on > off;
    let mut result = vec![false; source.len()];
    for i in (0..source.len()).rev() {
        result[i] = state;
        state = back[i][state as usize];
    }
    result
}

fn emit(
    source: &impl NoteFrames,
    pitch: usize,
    first: usize,
    stop: usize,
    start: f64,
    end: f64,
    onset: f32,
    out: &mut Limited,
) {
    if end - start + EPS < MIN_SECONDS || stop <= first { return; }
    let peak = (first..stop)
        .map(|index| source.frame(index).notes[pitch]).fold(0.0, f32::max);
    // Model-frame-only events need stronger pitch evidence. Soft chord tones
    // must have an independent model onset, not just neighboring harmonics.
    if peak < MIN_ACTIVE || (onset < ONSET_MIN && peak < 0.65) { return; }
    out.push(NoteEvent {
        start,
        end,
        midi: FIRST_MIDI_NOTE + pitch,
        note_evidence: peak,
        onset_evidence: onset,
        onset_rise_evidence: 0.0,
        offset_fall_evidence: note_events::offset_fall_evidence(source, pitch, end),
    });
}

/// The model onset and note head must independently corroborate a borderline
/// pluck. A weak lobe during constant ringing is not an event, regardless of
/// its relationship to nearby reference material (which is never available).
fn supported_onset(source: &impl NoteFrames, pitch: usize, index: usize) -> bool {
    let frame = source.frame(index);
    let onset = frame.onsets[pitch];
    if onset >= ONSET_MIN {
        return true;
    }
    if onset < WEAK_ONSET_MIN {
        return false;
    }
    let mut floor = frame.notes[pitch];
    for earlier in (0..index).rev() {
        let prev = source.frame(earlier);
        if frame.time - prev.time > 0.06 {
            break;
        }
        floor = floor.min(prev.notes[pitch]);
    }
    let mut renewed = frame.notes[pitch];
    for later in index..source.len() {
        let next = source.frame(later);
        if next.time - frame.time > 0.04 {
            break;
        }
        renewed = renewed.max(next.notes[pitch]);
    }
    renewed >= 0.70 && renewed - floor >= 0.24
}

fn append_run(source: &impl NoteFrames, pitch: usize, first: usize, stop: usize,
              duration: f64, out: &mut Limited) {
    if stop <= first { return; }
    let end = if stop < source.len() {
        source.frame(stop).start.min(duration)
    } else {
        duration
    };
    let start = source.frame(first).start;
    if end <= start { return; }
    let mut attacks: Vec<(usize, f64, f32)> = Vec::new();
    let mut last_time = f64::NEG_INFINITY;
    // Include possible neural onset lead before pitch activity.
    let earliest = (0..first)
        .rev()
        .take_while(|&i| start - source.frame(i).time <= 0.06)
        .last()
        .unwrap_or(first);
    for i in earliest..stop {
        let frame = source.frame(i);
        let onset = frame.onsets[pitch];
        if !supported_onset(source, pitch, i)
            || (i > 0 && onset <= source.frame(i - 1).onsets[pitch])
            || (i + 1 < source.len() && onset < source.frame(i + 1).onsets[pitch])
        {
            continue;
        }
        if frame.time - last_time < ATTACK_SEPARATION {
            if let Some(previous) = attacks.last_mut() {
                if onset > previous.2 {
                    *previous = (i, frame.time, onset);
                    last_time = frame.time;
                }
            }
        } else {
            attacks.push((i, frame.time, onset));
            last_time = frame.time;
        }
    }
    if attacks.is_empty() {
        emit(source, pitch, first, stop, start, end, 0.0, out);
        return;
    }
    if attacks[0].1 > start + MIN_SECONDS {
        let first_attack = attacks[0].1.min(end);
        emit(source, pitch, first, stop, start, first_attack, 0.0, out);
    }
    for (index, &(at, time, onset)) in attacks.iter().enumerate() {
        let following = attacks.get(index + 1).map_or(end, |attack| attack.1.min(end));
        emit(source, pitch, at.max(first), stop, time.max(0.0), following, onset, out);
    }
}

pub(crate) fn decode(source: &impl NoteFrames, duration: f64) -> NoteEvents {
    let mut output = Limited::new(duration);
    for pitch in 0..NOTE_COUNT {
        let active = active_path(source, pitch);
        let mut start = None;
        for (i, &on) in active.iter().enumerate() {
            if on {
                start.get_or_insert(i);
            } else if let Some(first) = start.take() {
                append_run(source, pitch, first, i, duration, &mut output);
            }
        }
        if let Some(first) = start {
            append_run(source, pitch, first, source.len(), duration, &mut output);
        }
    }
    output.finish()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::chord_notes::NoteFrame;

    // Vec<NoteFrame> implements NoteFrames in the shared note-events tests.

    fn frames(n: usize) -> Vec<NoteFrame> {
        (0..n).map(|i| NoteFrame {
            time: (i as f64 + 0.5) / 100.0,
            start: i as f64 / 100.0,
            end: (i + 1) as f64 / 100.0,
            notes: [0.0; NOTE_COUNT],
            onsets: [0.0; NOTE_COUNT],
        }).collect()
    }

    fn pluck(data: &mut [NoteFrame], midi: usize, first: usize, stop: usize) {
        let pitch = midi - FIRST_MIDI_NOTE;
        for f in &mut data[first..stop] { f.notes[pitch] = 0.82; }
        data[first].onsets[pitch] = 0.95;
    }

    #[test]
    fn silence_yields_complete_empty_output() {
        let data = frames(100);
        let result = decode(&data, 1.0);
        assert!(result.events.is_empty());
        assert!(!result.truncated);
        assert_eq!(result.coverage_end, 1.0);
    }

    #[test]
    fn notes_in_polyphonic_chord_survive_joint_temporal_tracking() {
        let mut data = frames(120);
        for midi in [48, 52, 55] { pluck(&mut data, midi, 10, 90); }
        let out = decode(&data, 1.2);
        assert_eq!(out.events.len(), 3, "{:?}", out.events);
        assert_eq!(out.events.iter().map(|e| e.midi).collect::<Vec<_>>(), vec![48, 52, 55]);
    }

    #[test]
    fn temporary_pitch_dropout_does_not_erase_a_ringing_note() {
        let mut data = frames(120);
        pluck(&mut data, 52, 10, 95);
        for f in &mut data[50..52] { f.notes[52 - FIRST_MIDI_NOTE] = 0.0; }
        let out = decode(&data, 1.2);
        assert_eq!(out.events.len(), 1, "{:?}", out.events);
    }

    #[test]
    fn five_frame_real_gap_preserves_two_independent_note_events() {
        let mut data = frames(120);
        pluck(&mut data, 52, 10, 50);
        pluck(&mut data, 52, 55, 95);
        let out = decode(&data, 1.2);
        assert_eq!(out.events.len(), 2, "{:?}", out.events);
        assert!(out.events[1].start - out.events[0].end >= 0.035);
    }

    #[test]
    fn a_borderline_model_onset_needs_independent_pitch_head_recovery() {
        let mut data = frames(120);
        pluck(&mut data, 52, 10, 95);
        data[55].onsets[52 - FIRST_MIDI_NOTE] = 0.51;
        let stable = decode(&data, 1.2);
        assert_eq!(stable.events.len(), 1, "{:?}", stable.events);
        // The same onset lobe now accompanies a real renewed note head.
        for frame in &mut data[50..55] {
            frame.notes[52 - FIRST_MIDI_NOTE] = 0.42;
        }
        let plucked = decode(&data, 1.2);
        assert_eq!(plucked.events.len(), 2, "{:?}", plucked.events);
        assert_eq!(plucked.events[1].onset_evidence, 0.51);
    }

    #[test]
    fn separate_strong_reattack_preserves_two_notes_of_the_same_pitch() {
        let mut data = frames(120);
        pluck(&mut data, 52, 10, 95);
        data[55].onsets[52 - FIRST_MIDI_NOTE] = 0.98;
        let out = decode(&data, 1.2);
        assert_eq!(out.events.len(), 2, "{:?}", out.events);
        assert!(out.events[1].start > out.events[0].start + 0.3);
    }
}
