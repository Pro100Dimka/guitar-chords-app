//! Sparse, audio-derived note events, separate from the chord decoder.
//!
//! These are estimated pitch activity and attacks, not instrument, fingering,
//! velocity, or picking-direction labels. All windows use source-frame seconds:
//! the Basic Pitch window seams do not have a uniform frame hop.
use crate::chord_notes::{NoteFrame, FIRST_MIDI_NOTE, NOTE_COUNT};
use std::cmp::Ordering;
use std::collections::BinaryHeap;

#[cfg(not(feature = "experimental-note-hmm"))]
#[path = "note_reattacks.rs"]
mod note_reattacks;

pub const NOTE_EVENTS_VERSION: usize = 1;
pub const MAX_NOTE_EVENTS: usize = 24_000;
const ACTIVITY_START: f32 = 0.35;
const ACTIVITY_END: f32 = 0.20;
const STRONG_ACTIVITY: f32 = 0.65;
const STRONG_ONSET: f32 = 0.50;
const MIN_SUPPORT_SECONDS: f64 = 0.06;
// Short notes are credible only if both independent heads agree. A bare
// activation spike still has to meet the sustained-note support threshold.
const FAST_SUPPORT_SECONDS: f64 = 0.030;
const CLEAR_ONSET: f32 = 0.70;
const RELEASE_SECONDS: f64 = 0.05;
const ONSET_PAIR_RADIUS: f64 = 0.06;
const ONSET_SUPPORT_WINDOW: f64 = 0.18;
const MIN_ATTACK_SEPARATION: f64 = 0.06;
const MIN_ONSET_PROMINENCE_RATIO: f32 = 0.20;
const TIME_EPSILON: f64 = 1e-9;

#[derive(Debug, Clone)]
pub struct NoteEvent {
    pub start: f64,
    pub end: f64,
    pub midi: usize,
    /// Peak note-head activation in this event, not a probability or velocity.
    pub note_evidence: f32,
    /// The confirmed onset peak at the start; zero for activity-only events.
    pub onset_evidence: f32,
    /// Independent pitch-head recovery at a weak model onset. Zero means
    /// no inferred reattack; this is evidence strength, not a probability.
    pub onset_rise_evidence: f32,
    /// Strength of a sustained note-head fall after this interval. An end
    /// created by another attack or the file boundary has no release evidence.
    /// This is NOT a calibrated probability or a score duration.
    pub offset_fall_evidence: f32,
}

#[derive(Debug, Clone)]
pub struct NoteEvents {
    pub events: Vec<NoteEvent>,
    pub truncated: bool,
    /// All accepted attacks strictly before this time are retained. When not
    /// truncated, coverage reaches duration. This does not assert note accuracy.
    pub coverage_end: f64,
}

pub(crate) trait NoteFrames {
    fn len(&self) -> usize;
    fn frame(&self, index: usize) -> &NoteFrame;
}

fn rounded_time(time: f64) -> f64 {
    // Match Analysis::json exactly, including half-microsecond ties. Rounding
    // time*1e6 separately can disagree with float formatting at those boundaries.
    format!("{time:.6}")
        .parse()
        .expect("a formatted floating-point timestamp remains parseable")
}

fn event_order(a: &NoteEvent, b: &NoteEvent) -> Ordering {
    a.start
        .total_cmp(&b.start)
        .then(a.midi.cmp(&b.midi))
        .then(a.end.total_cmp(&b.end))
}

// A max heap retains the earliest events even though pitches are decoded one at
// a time. A per-pitch quota or stopping at the first full buffer would favor bass.
struct HeapEvent(NoteEvent);

impl PartialEq for HeapEvent {
    fn eq(&self, other: &Self) -> bool {
        self.cmp(other) == Ordering::Equal
    }
}
impl Eq for HeapEvent {}
impl PartialOrd for HeapEvent {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}
impl Ord for HeapEvent {
    fn cmp(&self, other: &Self) -> Ordering {
        event_order(&self.0, &other.0)
    }
}

struct EventCollector {
    heap: BinaryHeap<HeapEvent>,
    limit: usize,
    duration: f64,
    first_dropped_start: Option<f64>,
}

impl EventCollector {
    fn new(limit: usize, duration: f64) -> Self {
        Self {
            heap: BinaryHeap::new(),
            limit,
            duration: rounded_time(duration),
            first_dropped_start: None,
        }
    }

    fn dropped(&mut self, start: f64) {
        self.first_dropped_start = Some(
            self.first_dropped_start
                .map_or(start, |previous| previous.min(start)),
        );
    }

    fn push(&mut self, mut event: NoteEvent) {
        event.start = rounded_time(event.start).clamp(0.0, self.duration);
        event.end = rounded_time(event.end).clamp(0.0, self.duration);
        // Validate after rounding, using the exact values subsequently written
        // to JSON. In particular, never serialize a zero-duration interval.
        if !event.start.is_finite()
            || !event.end.is_finite()
            || event.end <= event.start
        {
            return;
        }
        if self.heap.len() < self.limit {
            self.heap.push(HeapEvent(event));
            return;
        }
        if self
            .heap
            .peek()
            .is_some_and(|last| event_order(&event, &last.0) == Ordering::Less)
        {
            let displaced = self.heap.pop().unwrap().0;
            self.dropped(displaced.start);
            self.heap.push(HeapEvent(event));
        } else {
            self.dropped(event.start);
        }
    }

    fn finish(self) -> NoteEvents {
        let mut events: Vec<NoteEvent> = self.heap.into_iter().map(|event| event.0).collect();
        events.sort_by(event_order);
        NoteEvents {
            events,
            truncated: self.first_dropped_start.is_some(),
            coverage_end: self.first_dropped_start.unwrap_or(self.duration),
        }
    }
}

/// Index of the first observation whose coverage may intersect `start`.
fn first_overlapping(source: &impl NoteFrames, start: f64) -> usize {
    let (mut lo, mut hi) = (0, source.len());
    while lo < hi {
        let mid = lo + (hi - lo) / 2;
        if source.frame(mid).end <= start {
            lo = mid + 1;
        } else {
            hi = mid;
        }
    }
    lo
}

fn evidence(source: &impl NoteFrames, note: usize, start: f64, end: f64) -> (f32, f64) {
    if end <= start {
        return (0.0, 0.0);
    }
    let mut peak = 0.0f32;
    let mut supported_seconds = 0.0;
    for index in first_overlapping(source, start)..source.len() {
        let frame = source.frame(index);
        if frame.start >= end {
            break;
        }
        let overlap = (frame.end.min(end) - frame.start.max(start)).max(0.0);
        if overlap > 0.0 {
            peak = peak.max(frame.notes[note]);
            if frame.notes[note] >= ACTIVITY_START {
                supported_seconds += overlap;
            }
        }
    }
    (peak, supported_seconds)
}

fn supported(peak: f32, attack: f32, seconds: f64) -> bool {
    let required = if attack >= CLEAR_ONSET && peak >= 0.4 {
        FAST_SUPPORT_SECONDS
    } else {
        MIN_SUPPORT_SECONDS
    };
    seconds + TIME_EPSILON >= required
}

/// Independent offset observation: was a fall in the pitch head actually
/// observed beyond the candidate end? Reattacks may cut an interval without
/// supplying any evidence that the old string was muted.
pub(crate) fn offset_fall_evidence(source: &impl NoteFrames, note: usize, end: f64) -> f32 {
    let mut before = 0.0_f32;
    let mut after = 1.0_f32;
    let mut low_seconds = 0.0;
    let mut recovered = false;
    let mut observed_low = false;
    for i in first_overlapping(source, (end - 0.08).max(0.0))..source.len() {
        let frame = source.frame(i);
        if frame.start >= end + 0.07 {
            break;
        }
        if frame.time < end {
            before = before.max(frame.notes[note]);
        } else {
            let overlap = (frame.end.min(end + 0.07) - frame.start.max(end)).max(0.0);
            if overlap <= 0.0 {
                continue;
            }
            if frame.notes[note] < ACTIVITY_END {
                low_seconds += overlap;
                after = after.min(frame.notes[note]);
                observed_low = true;
            } else if observed_low && frame.notes[note] >= ACTIVITY_START {
                // A temporary dropout followed by renewed pitch activity
                // cannot establish a physical note-off. The next onset is
                // modeled separately, without manufacturing a release.
                recovered = true;
            }
        }
    }
    // A single low activation frame is not proof of damping. Demand
    // sustained subthreshold activity after the candidate offset.
    if before >= ACTIVITY_START && low_seconds >= 0.030 && !recovered {
        (before - after).clamp(0.0, 1.0)
    } else {
        0.0
    }
}

fn emit_interval(
    source: &impl NoteFrames,
    note: usize,
    start: f64,
    end: f64,
    onset_evidence: f32,
    onset_rise_evidence: f32,
    output: &mut EventCollector,
) {
    let (note_evidence, support) = evidence(source, note, start, end);
    if supported(note_evidence, onset_evidence, support)
        && (onset_evidence >= STRONG_ONSET || note_evidence >= STRONG_ACTIVITY)
    {
        output.push(NoteEvent {
            start,
            end,
            midi: FIRST_MIDI_NOTE + note,
            note_evidence,
            onset_evidence,
            onset_rise_evidence,
            offset_fall_evidence: offset_fall_evidence(source, note, end),
        });
    }
}

/// A plucked reattack can be visible as a renewed rise in the pitch head when
/// the independent onset head remains subthreshold. Require both a weak model
/// onset and a substantial rise after an already active note; isolated harmonic
/// and decay fluctuations do not qualify.
fn reattack_pitch_rise(source: &impl NoteFrames, note: usize, index: usize) -> f32 {
    let frame = source.frame(index);
    if frame.notes[note] < 0.70 {
        return 0.0;
    }
    let mut previous_low = frame.notes[note];
    let mut sustained = 0.0;
    let from = first_overlapping(source, (frame.time - 0.055).max(0.0));
    for earlier in from..index {
        let prior = source.frame(earlier);
        if prior.time >= frame.time {
            break;
        }
        previous_low = previous_low.min(prior.notes[note]);
        if prior.notes[note] >= ACTIVITY_START {
            sustained += (prior.end - prior.start).max(0.0);
        }
    }
    let rise = frame.notes[note] - previous_low;
    if sustained + TIME_EPSILON >= 0.035 && rise >= 0.28 {
        rise
    } else {
        0.0
    }
}

fn decode_activity_run(
    source: &impl NoteFrames,
    note: usize,
    first: usize,
    previous_end: f64,
    end: f64,
    output: &mut EventCollector,
) {
    let start = source.frame(first).start.max(previous_end);
    if end <= start {
        return;
    }
    // The onset head may lead the frame head. Keep the lead bounded and never
    // move an event into a preceding activity run of the same pitch.
    let search_start = (start - ONSET_PAIR_RADIUS).max(previous_end).max(0.0);
    let mut attacks: Vec<(f64, f32, f32)> = Vec::new();
    // The current onset lobe's crest and the lowest value since that crest.
    // Keep this separate from event timing, including local peaks coalesced
    // within 60 ms, so a later ripple cannot reuse an earlier lobe's valley.
    let mut onset_lobe: Option<(f32, f32)> = None;
    for index in first_overlapping(source, search_start)..source.len() {
        let frame = source.frame(index);
        if frame.time >= end {
            break;
        }
        if frame.time < search_start {
            continue;
        }
        let value = frame.onsets[note];
        if let Some((_, valley)) = onset_lobe.as_mut() {
            *valley = (*valley).min(value);
        }
        let before = if index > 0 {
            source.frame(index - 1).onsets[note]
        } else {
            0.0
        };
        // The independent pitch head can confirm a weaker model onset at a
        // genuine re-pluck. Do not infer the first attack or promote onset-free
        // ringing; these are only supported reattacks of an existing note.
        let onset_rise_evidence = if !attacks.is_empty() && (0.32..STRONG_ONSET).contains(&value) {
            reattack_pitch_rise(source, note, index)
        } else {
            0.0
        };
        // Select the leading frame of a flat maximum, not every plateau frame.
        if (value < STRONG_ONSET && onset_rise_evidence == 0.0) || value <= before {
            continue;
        }
        // A flat shelf can still rise to a higher peak. Inspect its far edge
        // before accepting the leading frame; only that frame scans the shelf.
        let mut following = index + 1;
        while following < source.len() && source.frame(following).onsets[note] == value {
            following += 1;
        }
        if following < source.len() && source.frame(following).onsets[note] > value {
            continue;
        }
        let (nearby_note, _) = evidence(
            source,
            note,
            (frame.time - ONSET_PAIR_RADIUS).max(start),
            (frame.time + ONSET_PAIR_RADIUS).min(end),
        );
        let (_, future_support) = evidence(
            source,
            note,
            frame.time.max(start),
            (frame.time + ONSET_SUPPORT_WINDOW).min(end),
        );
        if nearby_note < ACTIVITY_START
            || !supported(nearby_note, value, future_support)
        {
            continue;
        }
        // On bowed or noisy decays, the onset head can ride above its
        // usual floor and produce a succession of weak local maxima. Look
        // for recovery of pitch activity, a deep onset valley, or a clear
        // attack before splitting the same ringing string again.
        let trough = onset_lobe.map_or(0.0, |(_, valley)| valley);
        if !attacks.is_empty() && value < CLEAR_ONSET {
            let lo = first_overlapping(source, frame.time - ONSET_PAIR_RADIUS);
            let floor = (lo..index)
                .map(|i| source.frame(i).notes[note])
                .fold(1.0, f32::min);
            let (following, _) = evidence(
                source, note, frame.time, (frame.time + ONSET_PAIR_RADIUS).min(end),
            );
            let background = (lo..index)
                .map(|i| source.frame(i).onsets[note])
                .fold(1.0, f32::min);
            if following - floor < 0.15 && background > 0.10 {
                // A weaker string of a real strum can stay active under
                // the next stroke. Other, distinct pitch attacks corroborate
                // that stroke if this pitch has its own prominent onset.
                let mut nearby = first_overlapping(source, frame.time - 0.03)
                    ..first_overlapping(source, frame.time + 0.03);
                let strum = value - background >= 0.25 && nearby
                    .any(|i| {
                        let f = source.frame(i);
                        f.onsets.iter().enumerate().any(|(pitch, &onset)| {
                            pitch % 12 != note % 12 && onset >= CLEAR_ONSET
                                && f.notes[pitch] >= ACTIVITY_START
                        })
                    });
                if !strum {
                    continue;
                }
            }
        }
        let (separate_lobe, weaker_peak) = if let Some((crest, valley)) = onset_lobe.as_mut() {
            let weaker = value < *crest;
            let lower_peak = (*crest).min(value);
            let separate = lower_peak - *valley >= lower_peak * MIN_ONSET_PROMINENCE_RATIO;
            if separate || !weaker {
                // Keep ambiguous rising/equal peaks as before, with a fresh
                // valley search. An early shoulder can precede a real attack.
                *crest = value;
                *valley = value;
            }
            (separate, weaker)
        } else {
            onset_lobe = Some((value, value));
            (true, false)
        };
        if let Some(last) = attacks.last_mut() {
            // Two well-separated lobes can represent faster tremolo
            // than the normal 60 ms grouping window. Coalesce shoulders.
            let spacing = if frame.time - last.0 < MIN_ATTACK_SEPARATION
                && value.min(last.1) >= CLEAR_ONSET
                && value.min(last.1) - trough >= 0.4
                && (index + 1..source.len())
                    .take_while(|&i| source.frame(i).time - frame.time <= FAST_SUPPORT_SECONDS)
                    .any(|i| value - source.frame(i).onsets[note] >= 0.20)
            {
                FAST_SUPPORT_SECONDS
            } else {
                MIN_ATTACK_SEPARATION
            };
            if frame.time - last.0 + TIME_EPSILON < spacing {
                if value > last.1 {
                    *last = (frame.time, value, onset_rise_evidence);
                }
                continue;
            }
        }
        // Keep the existing close-peak coalescing above. Beyond that window,
        // suppress only a weaker shallow ripple after a stronger onset peak.
        // Rising/equal peaks remain ambiguous and retain the previous behavior.
        // Never require recovery of the note head's preceding activity peak.
        if weaker_peak && !separate_lobe && onset_rise_evidence == 0.0 {
            continue;
        }
        attacks.push((frame.time, value, onset_rise_evidence));
    }
    if attacks.is_empty() {
        emit_interval(source, note, start, end, 0.0, 0.0, output);
        return;
    }
    // A late confirmed reattack must not erase an earlier strong sustained
    // note. An activity-only prefix has onsetEvidence=0, not a fabricated attack.
    if attacks[0].0 > start {
        emit_interval(source, note, start, attacks[0].0, 0.0, 0.0, output);
    }
    for (index, &(attack, strength, rise)) in attacks.iter().enumerate() {
        let next = attacks.get(index + 1).map_or(end, |event| event.0);
        emit_interval(source, note, attack, next, strength, rise, output);
    }
}

pub(crate) fn decode(source: &impl NoteFrames, duration: f64) -> NoteEvents {
    let mut notes = decode_with_limit(source, duration, MAX_NOTE_EVENTS);
    suppress_octave_shadows(&mut notes.events);
    notes
}

/// Production-only continuation and harmonic refinement. The existing decoder
/// remains available as the research baseline. Never infer a complete local
/// attack group from a truncated event list; retain the original cap metadata.
#[cfg(not(feature = "experimental-note-hmm"))]
pub(crate) fn decode_production(source: &impl NoteFrames, duration: f64) -> NoteEvents {
    let mut notes = decode(source, duration);
    refine_production(source, &mut notes);
    notes
}

#[cfg(not(feature = "experimental-note-hmm"))]
fn refine_production(source: &impl NoteFrames, notes: &mut NoteEvents) {
    if notes.truncated {
        return;
    }
    // Evaluate the dense-group guard before continuation merging so that
    // removing a reattack cannot make a dense chord appear to be a triad.
    suppress_higher_harmonic_shadows(&mut notes.events);
    note_reattacks::merge_correlated_decays(source, &mut notes.events);
}

// A weak second harmonic sometimes triggers both model heads in the
// same frames as a much stronger fundamental. Leave voiced octaves alone
// when they have independent attacks, comparable strength or a longer tail.
// Avoid all-pairs work by searching only adjacent attacks in sorted time.
pub(crate) fn suppress_octave_shadows(events: &mut Vec<NoteEvent>) {
    let mut keep = vec![true; events.len()];
    let mut first = 0;
    for (i, upper) in events.iter().enumerate() {
        if upper.note_evidence >= STRONG_ACTIVITY {
            continue;
        }
        while events[first].start < upper.start - 0.025 {
            first += 1;
        }
        let mut simultaneous = events[first..].iter()
            .take_while(|lower| lower.start <= upper.start + 0.025);
        // A broad chord commonly doubles a pitch on another string.
        // Keep it unless the upper event is particularly weak.
        let margin = if simultaneous.clone().count() >= 4 { 0.35 } else { 0.20 };
        keep[i] = !simultaneous.any(|lower| {
            lower.midi + 12 == upper.midi
                && lower.onset_evidence >= CLEAR_ONSET.max(upper.onset_evidence)
                && lower.note_evidence >= upper.note_evidence + margin
                && lower.end + 0.025 >= upper.end
        });
    }
    let mut flags = keep.into_iter();
    events.retain(|_| flags.next().unwrap_or(true));
}

// Higher harmonic rejection must not infer a chord from a single loud
// string's overtone series. The two model heads alone are not sufficient to
// distinguish an isolated weak octave or twelfth from a genuinely played
// upper string. Restrict this additional gate to a *corroborated* fourth and
// eighth harmonic (24 and 36 semitones), with a strong common fundamental.
// Other simultaneous structures and larger groups are left untouched. This
// is a heuristic on the pinned model's outputs, not a calibrated probability;
// a real weak three-octave chord can still be acoustically ambiguous.
fn local_attack_range(events: &[NoteEvent], at: f64) -> std::ops::Range<usize> {
    let first = events.partition_point(|event| event.start < at - 0.025);
    let last = events.partition_point(|event| event.start <= at + 0.025);
    first..last
}

fn weak_higher_harmonic(lower: &NoteEvent, upper: &NoteEvent) -> bool {
    let overlap = lower.end.min(upper.end) - lower.start.max(upper.start);
    matches!(upper.midi.checked_sub(lower.midi), Some(24) | Some(36))
        && (lower.start - upper.start).abs() <= 0.025
        && lower.note_evidence >= 0.80
        && lower.onset_evidence >= 0.93
        && upper.note_evidence < 0.67
        && upper.onset_evidence > 0.0
        && upper.onset_rise_evidence == 0.0
        && lower.note_evidence >= upper.note_evidence + 0.15
        && lower.onset_evidence >= upper.onset_evidence + 0.08
        && overlap >= 0.055_f64.min(0.60 * (upper.end - upper.start))
        && upper.end <= lower.end + 0.09
}

/// Input must be the chronological, previously accepted event list.
/// No PCM is modified, no notes are synthesized, and attacks/durations of
/// retained events are unchanged. A removed weak event cannot become an
/// anchor: the anchor threshold (>= .80) and shadow threshold (< .67)
/// are disjoint, and removed events never serve as evidence in this pass.
pub(crate) fn suppress_higher_harmonic_shadows(events: &mut Vec<NoteEvent>) {
    let mut keep = vec![true; events.len()];
    for (i, lower) in events.iter().enumerate() {
        if !keep[i] || lower.note_evidence < 0.80 || lower.onset_evidence < 0.93 {
            continue;
        }
        let near = local_attack_range(events, lower.start);
        if near.len() != 3 {
            continue;
        }
        let mut fourth = None;
        let mut eighth = None;
        for k in near {
            let upper = &events[k];
            if !keep[k] || !weak_higher_harmonic(lower, upper) {
                continue;
            }
            match upper.midi.checked_sub(lower.midi) {
                Some(24) => fourth = Some(k),
                Some(36) => eighth = Some(k),
                _ => {}
            }
        }
        if let (Some(fourth), Some(eighth)) = (fourth, eighth) {
            let fourth_start = events[fourth].start;
            let eighth_start = events[eighth].start;
            // A slow strum or larger group is ambiguous. Both shadows must
            // belong to the same tightly coincident three-event group.
            if (fourth_start - eighth_start).abs() > 0.025
                || local_attack_range(events, fourth_start).len() != 3
                || local_attack_range(events, eighth_start).len() != 3
            {
                continue;
            }
            keep[fourth] = false;
            keep[eighth] = false;
        }
    }
    let mut flags = keep.into_iter();
    events.retain(|_| flags.next().unwrap_or(true));
}

fn decode_with_limit(source: &impl NoteFrames, duration: f64, limit: usize) -> NoteEvents {
    let mut output = EventCollector::new(limit, duration);
    for note in 0..NOTE_COUNT {
        let mut first = None;
        let mut release = None;
        let mut previous_end = 0.0;
        for index in 0..source.len() {
            let frame = source.frame(index);
            if first.is_none() {
                if frame.notes[note] >= ACTIVITY_START {
                    first = Some(index);
                } else {
                    continue;
                }
            }
            if frame.notes[note] < ACTIVITY_END {
                let release_index = *release.get_or_insert(index);
                let release_start = source.frame(release_index).start;
                if frame.end - release_start + TIME_EPSILON >= RELEASE_SECONDS {
                    decode_activity_run(
                        source,
                        note,
                        first.take().unwrap(),
                        previous_end,
                        release_start.min(duration),
                        &mut output,
                    );
                    previous_end = release_start;
                    release = None;
                }
            } else {
                release = None;
            }
        }
        if let Some(first) = first {
            let end = release.map_or(duration, |index| source.frame(index).start.min(duration));
            decode_activity_run(source, note, first, previous_end, end, &mut output);
        }
    }
    output.finish()
}

#[cfg(test)]
mod tests {
    use super::*;

    impl NoteFrames for Vec<NoteFrame> {
        fn len(&self) -> usize {
            Vec::len(self)
        }
        fn frame(&self, index: usize) -> &NoteFrame {
            &self[index]
        }
    }

    fn frames(count: usize) -> Vec<NoteFrame> {
        (0..count)
            .map(|index| NoteFrame {
                time: index as f64 * 0.01 + 0.005,
                start: index as f64 * 0.01,
                end: (index + 1) as f64 * 0.01,
                notes: [0.0; NOTE_COUNT],
                onsets: [0.0; NOTE_COUNT],
            })
            .collect()
    }

    fn activate(frames: &mut [NoteFrame], midi: usize, first: usize, end: usize, value: f32) {
        for frame in &mut frames[first..end] {
            frame.notes[midi - FIRST_MIDI_NOTE] = value;
        }
    }

    #[test]
    fn offset_evidence_requires_sustained_release_not_a_single_dropout() {
        let midi = 52;
        let mut input = frames(100);
        activate(&mut input, midi, 10, 90, 0.80);
        for frame in &mut input[40..42] {
            frame.notes[midi - FIRST_MIDI_NOTE] = 0.05;
        }
        assert_eq!(offset_fall_evidence(&input, midi - FIRST_MIDI_NOTE, 0.40), 0.0);

        // Even a longer quiet patch is ambiguous if the same pitch
        // immediately recovers without a newly resolved note event.
        for frame in &mut input[42..45] {
            frame.notes[midi - FIRST_MIDI_NOTE] = 0.05;
        }
        assert_eq!(offset_fall_evidence(&input, midi - FIRST_MIDI_NOTE, 0.40), 0.0);

        for frame in &mut input[45..90] {
            frame.notes[midi - FIRST_MIDI_NOTE] = 0.05;
        }
        assert!(offset_fall_evidence(&input, midi - FIRST_MIDI_NOTE, 0.40) > 0.70);
    }

    #[test]
    fn empty_and_silent_frames_report_complete_coverage() {
        for input in [Vec::new(), frames(100)] {
            let result = decode(&input, 1.0);
            assert!(result.events.is_empty());
            assert!(!result.truncated);
            assert_eq!(result.coverage_end, 1.0);
        }
    }

    #[test]
    fn noisy_sustain_does_not_split_but_a_new_strong_pluck_survives() {
        let mut input = frames(100);
        activate(&mut input, 52, 0, 90, 0.75);
        for frame in &mut input {
            frame.onsets[52 - FIRST_MIDI_NOTE] = 0.24;
        }
        for (i, attack) in [(1, 0.86), (15, 0.52), (31, 0.59), (60, 0.83)] {
            input[i].onsets[52 - FIRST_MIDI_NOTE] = attack;
        }
        let result = decode(&input, 1.0);
        assert_eq!(result.events.len(), 2);
        assert_eq!(result.events[0].end, 0.605);
        assert_eq!(result.events[1].end, 0.9);
    }

    #[test]
    fn clear_short_attacks_are_kept_without_extending_a_final_release() {
        let mut input = frames(30);
        activate(&mut input, 64, 0, 26, 0.72);
        for i in [0, 5, 10, 15, 20] {
            input[i].onsets[64 - FIRST_MIDI_NOTE] = 0.82;
        }
        let result = decode(&input, 0.30);
        assert_eq!(result.events.len(), 5);
        assert_eq!(result.events[4].end, 0.26);
    }

    #[test]
    fn weak_coincident_octave_is_filtered_but_a_real_upper_voice_survives() {
        for (start, end, strength, expected) in [
            (11, 60, 0.46, 1),
            (16, 60, 0.46, 2),
            (11, 90, 0.46, 2),
            (11, 60, 0.76, 2),
        ] {
            let mut input = frames(100);
            activate(&mut input, 48, 10, 70, 0.85);
            input[10].onsets[48 - FIRST_MIDI_NOTE] = 0.86;
            activate(&mut input, 60, start, end, strength);
            input[start].onsets[60 - FIRST_MIDI_NOTE] = 0.70;
            let result = decode(&input, 1.0);
            assert_eq!(result.events.len(), expected);
        }
    }

    fn harmonic_fixture_event(midi: usize, start: f64, end: f64, note: f32, onset: f32) -> NoteEvent {
        NoteEvent {
            start,
            end,
            midi,
            note_evidence: note,
            onset_evidence: onset,
            onset_rise_evidence: 0.0,
            offset_fall_evidence: 0.5,
        }
    }

    fn harmonic_fixture() -> Vec<NoteEvent> {
        vec![
            harmonic_fixture_event(45, 0.10, 0.50, 0.90, 0.98),
            harmonic_fixture_event(69, 0.11, 0.45, 0.55, 0.76),
            harmonic_fixture_event(81, 0.12, 0.43, 0.48, 0.72),
        ]
    }

    #[test]
    fn corroborated_higher_harmonics_are_filtered_without_editing_fundamental() {
        let mut events = harmonic_fixture();
        suppress_higher_harmonic_shadows(&mut events);
        assert_eq!(events.len(), 1);
        let lower = &events[0];
        assert_eq!((lower.midi, lower.start, lower.end), (45, 0.10, 0.50));
        assert_eq!(lower.note_evidence, 0.90);
        assert_eq!(lower.onset_evidence, 0.98);
        assert_eq!(lower.offset_fall_evidence, 0.5);
    }

    #[test]
    fn isolated_weak_upper_and_true_octave_twelfth_are_not_removed() {
        // Weak upper voices may really be played, even exactly together
        // with a strong bass. A single harmonic relationship is insufficient.
        for interval in [12, 19, 24, 28, 31, 34, 36] {
            let mut events = vec![
                harmonic_fixture_event(45, 0.10, 0.50, 0.90, 0.98),
                harmonic_fixture_event(45 + interval, 0.11, 0.43, 0.48, 0.72),
            ];
            suppress_higher_harmonic_shadows(&mut events);
            assert_eq!(events.len(), 2, "interval {interval}");
        }
    }

    #[test]
    fn true_upper_with_independent_evidence_or_length_preserves_ambiguous_group() {
        let cases = [
            // Strong upper note.
            (0.11, 0.45, 0.74, 0.76, 0.0),
            // Strong independent upper onset.
            (0.11, 0.45, 0.55, 0.95, 0.0),
            // A recovered independent pluck.
            (0.11, 0.45, 0.55, 0.76, 0.40),
            // Later attack should never be treated as a harmonic of an older attack.
            (0.15, 0.45, 0.55, 0.76, 0.0),
            // Upper continues after the bass dies.
            (0.11, 0.64, 0.55, 0.76, 0.0),
        ];
        for (start, end, note, onset, rise) in cases {
            let mut events = harmonic_fixture();
            events[1] = harmonic_fixture_event(69, start, end, note, onset);
            events[1].onset_rise_evidence = rise;
            events.sort_by(event_order);
            suppress_higher_harmonic_shadows(&mut events);
            assert_eq!(events.len(), 3, "{start}, {end}, {note}, {onset}, {rise}");
        }
    }

    #[test]
    fn dense_or_staggered_harmonic_group_remains_unchanged() {
        let mut dense = harmonic_fixture();
        dense.push(harmonic_fixture_event(52, 0.11, 0.43, 0.72, 0.86));
        dense.sort_by(event_order);
        suppress_higher_harmonic_shadows(&mut dense);
        assert_eq!(dense.len(), 4);

        let mut staggered = harmonic_fixture();
        // Both are near the bass, but their mutual attacks are not coincident.
        staggered[1].start = 0.08;
        staggered[2].start = 0.12;
        staggered.sort_by(event_order);
        suppress_higher_harmonic_shadows(&mut staggered);
        assert_eq!(staggered.len(), 3);
    }

    #[test]
    fn higher_harmonic_shadow_cannot_chain_into_other_later_notes() {
        let mut events = harmonic_fixture();
        // A weak removed pitch is not allowed to serve as a strong anchor
        // in another group, regardless of ordering or harmonic interval.
        events.push(harmonic_fixture_event(93, 0.15, 0.39, 0.51, 0.67));
        events.push(harmonic_fixture_event(105, 0.15, 0.39, 0.46, 0.65));
        suppress_higher_harmonic_shadows(&mut events);
        assert_eq!(events.iter().map(|event| event.midi).collect::<Vec<_>>(), vec![45, 93, 105]);
    }

    #[test]
    fn uncertain_fundamental_is_not_used_as_harmonic_anchor() {
        let mut events = harmonic_fixture();
        events[0].onset_evidence = 0.92;
        suppress_higher_harmonic_shadows(&mut events);
        assert_eq!(events.len(), 3);
        events[0].onset_evidence = 0.98;
        events[0].note_evidence = 0.79;
        suppress_higher_harmonic_shadows(&mut events);
        assert_eq!(events.len(), 3);
    }

    #[test]
    fn a_supported_pitch_rise_recovers_a_weak_repluck_but_not_a_decay_bump() {
        let mut input = frames(100);
        activate(&mut input, 52, 10, 90, 0.8);
        input[10].onsets[52 - FIRST_MIDI_NOTE] = 0.92;
        // The string stays active, but a new pluck follows a 50ms dip.
        activate(&mut input, 52, 35, 40, 0.40);
        activate(&mut input, 52, 40, 90, 0.84);
        input[40].onsets[52 - FIRST_MIDI_NOTE] = 0.42;
        let result = decode(&input, 1.0);
        assert_eq!(result.events.len(), 2);
        assert_eq!(result.events[0].end, 0.405);
        assert_eq!(result.events[1].start, 0.405);
        assert_eq!(result.events[1].onset_evidence, 0.42);
        assert!(result.events[1].onset_rise_evidence >= 0.4);

        // A new spectral bump without an independent model-onset cue is
        // still part of a single ringing string, not a fabricated reattack.
        input[40].onsets[52 - FIRST_MIDI_NOTE] = 0.24;
        let stable = decode(&input, 1.0);
        assert_eq!(stable.events.len(), 1);
        assert_eq!(stable.events[0].onset_rise_evidence, 0.0);
    }

    #[test]
    fn repeated_attacks_split_a_sustained_pitch_without_overlapping() {
        let mut input = frames(100);
        activate(&mut input, 64, 10, 80, 0.8);
        input[10].onsets[64 - FIRST_MIDI_NOTE] = 0.9;
        input[40].onsets[64 - FIRST_MIDI_NOTE] = 0.7;
        let result = decode(&input, 1.0);
        assert_eq!(result.events.len(), 2);
        assert_eq!((result.events[0].start, result.events[0].end), (0.105, 0.405));
        assert_eq!((result.events[1].start, result.events[1].end), (0.405, 0.8));
        assert!(result.events.iter().all(|event| event.midi == 64));
        assert_eq!(result.events[0].onset_evidence, 0.9);
        assert_eq!(result.events[1].onset_evidence, 0.7);
        // The first event ends at the next pluck (not an observed mute).
        // The second ends at a measured note-head fall into silence.
        assert_eq!(result.events[0].offset_fall_evidence, 0.0);
        assert!(result.events[1].offset_fall_evidence > 0.7);
    }

    #[test]
    fn weaker_shallow_onset_ripples_keep_the_attack_and_its_sustain() {
        let mut input = frames(100);
        activate(&mut input, 60, 10, 90, 0.8);
        for frame in &mut input[10..90] {
            frame.onsets[60 - FIRST_MIDI_NOTE] = 0.76;
        }
        for (index, value) in [(10, 0.9), (20, 0.85), (30, 0.83), (40, 0.87), (50, 0.88)] {
            input[index].onsets[60 - FIRST_MIDI_NOTE] = value;
        }
        let result = decode(&input, 1.0);
        assert_eq!(result.events.len(), 1);
        assert_eq!((result.events[0].start, result.events[0].end), (0.105, 0.9));
        assert_eq!(result.events[0].onset_evidence, 0.9);
    }

    #[test]
    fn nearby_stronger_onset_keeps_the_existing_coalesced_time() {
        let mut input = frames(100);
        activate(&mut input, 60, 10, 90, 0.8);
        for frame in &mut input[10..15] {
            frame.onsets[60 - FIRST_MIDI_NOTE] = 0.76;
        }
        input[10].onsets[60 - FIRST_MIDI_NOTE] = 0.8;
        input[14].onsets[60 - FIRST_MIDI_NOTE] = 0.9;
        let result = decode(&input, 1.0);
        assert_eq!(result.events.len(), 1);
        assert_eq!((result.events[0].start, result.events[0].end), (0.145, 0.9));
        assert_eq!(result.events[0].onset_evidence, 0.9);
    }

    #[test]
    fn a_stronger_peak_after_an_early_shoulder_keeps_the_supported_attack() {
        let mut input = frames(100);
        activate(&mut input, 60, 14, 90, 0.45);
        for frame in &mut input[10..18] {
            frame.onsets[60 - FIRST_MIDI_NOTE] = 0.58;
        }
        input[10].onsets[60 - FIRST_MIDI_NOTE] = 0.6;
        input[17].onsets[60 - FIRST_MIDI_NOTE] = 0.9;
        let result = decode(&input, 1.0);
        // The early shoulder has less than 60 ms of note support. Merging the
        // later real attack into it would manufacture an early false onset.
        assert_eq!(result.events.len(), 1);
        assert_eq!((result.events[0].start, result.events[0].end), (0.175, 0.9));
        assert_eq!(result.events[0].onset_evidence, 0.9);
    }

    #[test]
    fn equally_strong_separate_peaks_retain_existing_attacks() {
        let mut input = frames(100);
        activate(&mut input, 60, 10, 90, 0.8);
        for frame in &mut input[10..90] {
            frame.onsets[60 - FIRST_MIDI_NOTE] = 0.76;
        }
        input[10].onsets[60 - FIRST_MIDI_NOTE] = 0.8;
        input[20].onsets[60 - FIRST_MIDI_NOTE] = 0.8;
        let result = decode(&input, 1.0);
        assert_eq!(result.events.len(), 2);
        assert_eq!((result.events[0].start, result.events[0].end), (0.105, 0.205));
        assert_eq!((result.events[1].start, result.events[1].end), (0.205, 0.9));
    }

    #[test]
    fn rapid_weaker_attacks_survive_falling_note_activity() {
        for separation in [6, 7, 8, 10] {
            let second = 10 + separation;
            let mut input = frames(100);
            activate(&mut input, 60, 10, second, 0.9);
            activate(&mut input, 60, second, 90, 0.4);
            input[10].onsets[60 - FIRST_MIDI_NOTE] = 0.95;
            input[second].onsets[60 - FIRST_MIDI_NOTE] = 0.55;
            let result = decode(&input, 1.0);
            assert_eq!(result.events.len(), 2, "{separation} frame separation");
            let second_time = rounded_time(input[second].time);
            assert_eq!((result.events[0].start, result.events[0].end), (0.105, second_time));
            assert_eq!((result.events[1].start, result.events[1].end), (second_time, 0.9));
            assert_eq!(result.events[1].onset_evidence, 0.55);
        }
    }

    #[test]
    fn distinct_onset_lobes_need_not_fall_below_the_onset_threshold() {
        let mut input = frames(100);
        activate(&mut input, 60, 10, 90, 0.8);
        for frame in &mut input[10..90] {
            frame.onsets[60 - FIRST_MIDI_NOTE] = 0.6;
        }
        input[10].onsets[60 - FIRST_MIDI_NOTE] = 0.95;
        input[20].onsets[60 - FIRST_MIDI_NOTE] = 0.9;
        let result = decode(&input, 1.0);
        assert_eq!(result.events.len(), 2);
        assert_eq!((result.events[0].start, result.events[0].end), (0.105, 0.205));
        assert_eq!((result.events[1].start, result.events[1].end), (0.205, 0.9));
    }

    #[test]
    fn rising_crests_preserve_attacks_after_an_ambiguous_early_shoulder() {
        let mut input = frames(100);
        activate(&mut input, 60, 10, 90, 0.8);
        for (first, end, value) in [(10, 20, 0.52), (20, 30, 0.88), (30, 50, 0.65)] {
            for frame in &mut input[first..end] {
                frame.onsets[60 - FIRST_MIDI_NOTE] = value;
            }
        }
        for (index, value) in [(10, 0.55), (20, 0.9), (30, 0.91), (50, 0.85)] {
            input[index].onsets[60 - FIRST_MIDI_NOTE] = value;
        }
        let result = decode(&input, 1.0);
        assert_eq!(result.events.len(), 4);
        assert_eq!((result.events[0].start, result.events[0].end), (0.105, 0.205));
        assert_eq!(result.events[0].onset_evidence, 0.55);
        assert_eq!((result.events[1].start, result.events[1].end), (0.205, 0.305));
        assert_eq!((result.events[2].start, result.events[2].end), (0.305, 0.505));
        assert_eq!((result.events[3].start, result.events[3].end), (0.505, 0.9));
    }

    #[test]
    fn a_small_recovery_bump_does_not_erase_the_valley_before_a_real_attack() {
        let mut input = frames(100);
        activate(&mut input, 60, 10, 90, 0.8);
        for (first, end, value) in [(10, 20, 0.5), (20, 30, 0.52)] {
            for frame in &mut input[first..end] {
                frame.onsets[60 - FIRST_MIDI_NOTE] = value;
            }
        }
        for (index, value) in [(10, 0.9), (20, 0.54), (30, 0.85)] {
            input[index].onsets[60 - FIRST_MIDI_NOTE] = value;
        }
        let result = decode(&input, 1.0);
        assert_eq!(result.events.len(), 2);
        assert_eq!((result.events[0].start, result.events[0].end), (0.105, 0.305));
        assert_eq!((result.events[1].start, result.events[1].end), (0.305, 0.9));
    }

    #[test]
    fn a_coalesced_lobe_cannot_leave_a_stale_valley_for_a_later_ripple() {
        let mut input = frames(100);
        activate(&mut input, 60, 10, 90, 0.8);
        for frame in &mut input[14..19] {
            frame.onsets[60 - FIRST_MIDI_NOTE] = 0.75;
        }
        input[10].onsets[60 - FIRST_MIDI_NOTE] = 0.9;
        input[14].onsets[60 - FIRST_MIDI_NOTE] = 0.8;
        input[18].onsets[60 - FIRST_MIDI_NOTE] = 0.78;
        let result = decode(&input, 1.0);
        assert_eq!(result.events.len(), 1);
        assert_eq!((result.events[0].start, result.events[0].end), (0.105, 0.9));
    }

    #[test]
    fn short_activity_dropout_is_bridged_but_a_stable_release_separates_notes() {
        let mut input = frames(100);
        activate(&mut input, 52, 5, 25, 0.8);
        activate(&mut input, 52, 28, 50, 0.8);
        activate(&mut input, 52, 60, 80, 0.8);
        let result = decode(&input, 1.0);
        assert_eq!(result.events.len(), 2);
        assert_eq!((result.events[0].start, result.events[0].end), (0.05, 0.5));
        assert_eq!((result.events[1].start, result.events[1].end), (0.6, 0.8));
        assert!(result.events.iter().all(|event| event.onset_evidence == 0.0));
    }

    #[test]
    fn unsupported_onsets_and_short_note_spikes_are_not_events() {
        let mut input = frames(100);
        input[20].onsets[60 - FIRST_MIDI_NOTE] = 0.95;
        activate(&mut input, 64, 30, 34, 0.9);
        activate(&mut input, 67, 50, 80, 0.4);
        assert!(decode(&input, 1.0).events.is_empty());
    }

    #[test]
    fn onset_may_lead_note_activity_and_a_plateau_is_only_one_attack() {
        let mut input = frames(100);
        activate(&mut input, 60, 10, 60, 0.45);
        for frame in &mut input[6..10] {
            frame.onsets[60 - FIRST_MIDI_NOTE] = 0.8;
        }
        let result = decode(&input, 1.0);
        assert_eq!(result.events.len(), 1);
        assert_eq!((result.events[0].start, result.events[0].end), (0.065, 0.6));
        assert_eq!(result.events[0].note_evidence, 0.45);
        assert_eq!(result.events[0].onset_evidence, 0.8);
    }

    #[test]
    fn an_ascending_onset_shelf_is_not_a_separate_attack() {
        let mut input = frames(100);
        activate(&mut input, 60, 10, 60, 0.45);
        for frame in &mut input[10..20] {
            frame.onsets[60 - FIRST_MIDI_NOTE] = 0.7;
        }
        input[20].onsets[60 - FIRST_MIDI_NOTE] = 0.9;
        let result = decode(&input, 1.0);
        assert_eq!(result.events.len(), 1);
        assert_eq!((result.events[0].start, result.events[0].end), (0.205, 0.6));
        assert_eq!(result.events[0].onset_evidence, 0.9);
    }

    #[test]
    fn a_dip_separates_flat_onset_maxima_and_preserves_their_leading_times() {
        let mut input = frames(100);
        activate(&mut input, 60, 10, 80, 0.45);
        for frame in &mut input[10..20] {
            frame.onsets[60 - FIRST_MIDI_NOTE] = 0.7;
        }
        for frame in &mut input[22..32] {
            frame.onsets[60 - FIRST_MIDI_NOTE] = 0.9;
        }
        let result = decode(&input, 1.0);
        assert_eq!(result.events.len(), 2);
        assert_eq!((result.events[0].start, result.events[0].end), (0.105, 0.225));
        assert_eq!((result.events[1].start, result.events[1].end), (0.225, 0.8));
        assert_eq!(result.events[0].onset_evidence, 0.7);
        assert_eq!(result.events[1].onset_evidence, 0.9);
    }

    #[test]
    fn a_final_onset_plateau_keeps_its_leading_time() {
        let mut input = frames(100);
        activate(&mut input, 60, 10, 100, 0.45);
        for frame in &mut input[90..100] {
            frame.onsets[60 - FIRST_MIDI_NOTE] = 0.8;
        }
        let result = decode(&input, 1.0);
        assert_eq!(result.events.len(), 1);
        assert_eq!((result.events[0].start, result.events[0].end), (0.905, 1.0));
        assert_eq!(result.events[0].onset_evidence, 0.8);
    }

    #[test]
    fn nonuniform_frame_coverage_controls_support_and_tail_duration() {
        let midi = 57;
        let mut input = vec![
            NoteFrame { time: 0.01, start: 0.0, end: 0.02, notes: [0.0; NOTE_COUNT], onsets: [0.0; NOTE_COUNT] },
            NoteFrame { time: 0.035, start: 0.02, end: 0.05, notes: [0.0; NOTE_COUNT], onsets: [0.0; NOTE_COUNT] },
            NoteFrame { time: 0.07, start: 0.05, end: 0.09, notes: [0.0; NOTE_COUNT], onsets: [0.0; NOTE_COUNT] },
        ];
        activate(&mut input, midi, 0, 3, 0.8);
        let result = decode(&input, 0.09);
        assert_eq!(result.events.len(), 1, "Three frames can cover more than 60ms");
        assert_eq!((result.events[0].start, result.events[0].end), (0.0, 0.09));
        assert_eq!(result.coverage_end, 0.09);
    }

    #[test]
    fn attack_times_follow_the_actual_model_window_seam() {
        let centers = [1.55, 1.57, 1.59, 1.61, 1.636, 1.6390839002, 1.6506938776, 1.67, 1.69, 1.71, 1.73, 1.75];
        let mut input: Vec<NoteFrame> = centers.iter().enumerate().map(|(index, &time)| NoteFrame {
            time,
            start: if index == 0 { 1.54 } else { (centers[index - 1] + time) * 0.5 },
            end: centers.get(index + 1).map_or(1.76, |&next| (time + next) * 0.5),
            notes: [0.0; NOTE_COUNT],
            onsets: [0.0; NOTE_COUNT],
        }).collect();
        activate(&mut input, 64, 0, centers.len(), 0.8);
        input[5].onsets[64 - FIRST_MIDI_NOTE] = 0.9;
        let result = decode(&input, 1.76);
        assert_eq!(result.events.len(), 2); // activity-only prefix and actual reattack
        assert_eq!(result.events[1].start, 1.639084);
        assert_eq!(result.events[1].end, 1.76);
        assert_eq!(result.events[0].end, result.events[1].start);

        // A separate onset lobe only 69 ms earlier must survive the seam's
        // unusually close frame centers; separation remains measured in time.
        input[1].onsets[64 - FIRST_MIDI_NOTE] = 0.95;
        let repeated = decode(&input, 1.76);
        assert_eq!(repeated.events.len(), 2);
        assert_eq!((repeated.events[0].start, repeated.events[0].end), (1.57, 1.639084));
        assert_eq!((repeated.events[1].start, repeated.events[1].end), (1.639084, 1.76));
        assert!(repeated.events.iter().all(|event| event.onset_evidence > 0.0));
    }

    #[cfg(not(feature = "experimental-note-hmm"))]
    #[test]
    fn production_decoder_merges_correlated_decay_without_quantizing_attacks() {
        let mut input = frames(120);
        activate(&mut input, 45, 20, 45, 0.80);
        for (i, frame) in input.iter_mut().enumerate().take(73).skip(45) {
            frame.notes[45 - FIRST_MIDI_NOTE] = (0.80 - (i - 45) as f32 * 0.026).max(0.30);
        }
        activate(&mut input, 50, 50, 80, 0.85);
        input[20].onsets[45 - FIRST_MIDI_NOTE] = 0.88;
        input[50].onsets[45 - FIRST_MIDI_NOTE] = 0.55;
        input[50].onsets[50 - FIRST_MIDI_NOTE] = 0.91;
        let before = decode(&input, 1.2);
        assert_eq!(before.events.len(), 3);
        let after = decode_production(&input, 1.2);
        assert_eq!(after.events.len(), 2);
        assert_eq!(after.events[0].start, before.events[0].start);
        assert_eq!(after.events[0].end, before.events[1].end);
        assert_eq!(after.events[0].midi, 45);
        assert_eq!(after.events[1].start, before.events[2].start);
        assert_eq!(after.events[1].end, before.events[2].end);
        assert_eq!(after.coverage_end, before.coverage_end);
        assert!(!after.truncated);
    }

    // Exercise the pinned model on audio, not only constructed model heads.
    // Scheduled notes are independent of inference; no score enters the decoder.
    #[cfg(not(feature = "experimental-note-hmm"))]
    #[test]
    fn audio_harmonic_shadows_are_reduced_without_erasing_true_upper_voices() {
        use crate::chord_notes::NoteAnalyzer;
        const SR: usize = 16_000;
        const LEN: usize = 3_200;
        for true_upper_voices in [false, true] {
            let mut audio = vec![0.0_f64; 6 * SR];
            let mut expected = Vec::new();
            for index in 0..16 {
                let midi = [45usize, 50, 55, 50][index % 4];
                let start = 11_200 + 3_600 * index;
                let voices: &[(usize, f64, usize)] = if true_upper_voices {
                    &[(0, 0.28, 0), (24, 0.16, 160), (36, 0.12, 288)]
                } else {
                    &[(0, 0.28, 0)]
                };
                let partials: &[f64] = if true_upper_voices {
                    &[1.0, 0.32, 0.18, 0.09]
                } else {
                    &[1.0, 0.9, 0.8, 0.65, 0.5, 0.4, 0.35, 0.3]
                };
                for &(interval, amplitude, delay) in voices {
                    let pitch = midi + interval;
                    let freq = 440.0 * 2.0_f64.powf((pitch as f64 - 69.0) / 12.0);
                    let mut wave = Vec::with_capacity(LEN);
                    for n in 0..LEN {
                        let time = n as f64 / SR as f64;
                        let envelope = (1.0 - (-time / 0.002).exp()) * (-time / 0.095).exp();
                        let fade = if n >= LEN - 192 { (LEN - 1 - n) as f64 / 191.0 } else { 1.0 };
                        let tone = partials.iter().enumerate().map(|(h, &weight)| {
                            let harmonic = (h + 1) as f64;
                            weight * (std::f64::consts::TAU * freq * harmonic * time
                                + 0.27 * interval as f64 * harmonic).sin()
                        }).sum::<f64>();
                        wave.push(tone * envelope * fade);
                    }
                    let peak = wave.iter().map(|v| v.abs()).fold(0.0_f64, f64::max);
                    for (i, value) in wave.into_iter().enumerate() {
                        audio[start + delay + i] += value * amplitude / peak;
                    }
                    expected.push(((start + delay) as f64 / SR as f64, pitch));
                }
            }
            let pcm: Vec<i16> = audio.into_iter().map(|v| {
                (v.clamp(-0.999, 0.999) * 32768.0).round() as i16
            }).collect();
            let mut analyzer = NoteAnalyzer::new();
            let mut observations = Vec::new();
            for block in pcm.chunks(4093) {
                observations.extend(analyzer.push16k(block).unwrap());
            }
            observations.extend(analyzer.finish().unwrap());
            let before = decode(&observations, 6.0);
            let after = decode_production(&observations, 6.0);
            let matches = |events: &[NoteEvent]| {
                // Each scheduled pitch's adjacent attacks are > 150 ms apart;
                // the +/-75 ms windows cannot match one event to two truths.
                expected.iter().filter(|&&(time, pitch)| events.iter().any(|e| {
                    e.midi == pitch && (e.start - time).abs() <= 0.075
                })).count()
            };
            let baseline_matches = matches(&before.events);
            assert!(baseline_matches >= expected.len() * 9 / 10,
                "insufficient baseline evidence: {baseline_matches}/{}", expected.len());
            assert_eq!(matches(&after.events), baseline_matches,
                "real scheduled note lost, true_upper_voices={true_upper_voices}");
            if !true_upper_voices {
                assert!(after.events.len() < before.events.len(),
                    "rich single-note signal must lose at least one false harmonic");
            }
            assert_eq!(after.coverage_end, before.coverage_end);
        }
    }

    #[cfg(not(feature = "experimental-note-hmm"))]
    #[test]
    fn incomplete_attack_list_is_never_refined_as_a_complete_chord() {
        let mut result = NoteEvents {
            events: harmonic_fixture(),
            truncated: true,
            coverage_end: 0.12,
        };
        refine_production(&frames(100), &mut result);
        assert_eq!(result.events.len(), 3);
        assert!(result.truncated);
        assert_eq!(result.coverage_end, 0.12);
    }

    #[test]
    fn cap_keeps_earliest_events_across_pitches_and_reports_dropped_boundary() {
        let mut input = frames(100);
        // Lower pitches are scanned first, but may not consume an early-event quota.
        activate(&mut input, 40, 60, 80, 0.8);
        activate(&mut input, 76, 10, 25, 0.8);
        activate(&mut input, 76, 35, 50, 0.8);
        let result = decode_with_limit(&input, 1.0, 2);
        assert_eq!(result.events.len(), 2);
        assert!(result.events.iter().all(|event| event.midi == 76));
        assert_eq!(result.coverage_end, 0.6);
        assert!(result.truncated);
    }

    #[test]
    fn simultaneous_events_sort_by_midi_and_truncation_does_not_claim_whole_onset() {
        let mut input = frames(100);
        activate(&mut input, 40, 10, 40, 0.8);
        activate(&mut input, 64, 10, 40, 0.8);
        let complete = decode(&input, 1.0);
        assert_eq!(complete.events.iter().map(|event| event.midi).collect::<Vec<_>>(), vec![40, 64]);
        let partial = decode_with_limit(&input, 1.0, 1);
        assert_eq!(partial.coverage_end, 0.1);
        assert_eq!(partial.events[0].start, partial.coverage_end);
        assert!(partial.truncated);
    }

    #[test]
    fn json_rounding_never_retains_an_empty_interval() {
        let mut output = EventCollector::new(1, 1.0000004);
        output.push(NoteEvent { start: 0.2000001, end: 0.2000002, midi: 60, note_evidence: 0.8, onset_evidence: 0.8, onset_rise_evidence: 0.0, offset_fall_evidence: 0.0 });
        let result = output.finish();
        assert!(result.events.is_empty());
        assert!(!result.truncated);
        assert_eq!(result.coverage_end, 1.0);
    }

    #[test]
    fn full_coverage_uses_the_same_rounding_as_the_existing_duration_field() {
        // This PCM duration is exactly representable and lands on a decimal tie.
        let duration = 16_125.0 / 16_000.0;
        let result = EventCollector::new(1, duration).finish();
        assert_eq!(
            format!("{:.6}", result.coverage_end),
            format!("{duration:.6}")
        );
    }
}
