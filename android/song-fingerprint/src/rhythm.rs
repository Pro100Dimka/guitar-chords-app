//! Local beat tracking on the original (pre-separation) time axis. All times
//! are absolute seconds. The two amplitude envelopes already collected by the
//! streaming analyzer cost one pair of floats per 16 ms, independent of PCM
//! chunking, note recognition and harmonic coverage.

use std::fmt::Write;

#[derive(Debug, Clone)]
pub(crate) struct Bar {
    pub numerator: usize,
    pub denominator: usize,
    pub beats: Vec<f64>,
}

#[derive(Debug, Clone)]
pub(crate) struct Grid {
    pub tempo: f64,
    pub confidence: f64,
    pub bars: Vec<Bar>,
}

impl Grid {
    pub fn append_json(&self, out: &mut String) {
        let _ = write!(
            out,
            ",\"rhythmGrid\":{{\"confidence\":{:.4},\"bars\":[",
            self.confidence
        );
        for (i, bar) in self.bars.iter().enumerate() {
            if i != 0 {
                out.push(',');
            }
            let _ = write!(
                out,
                "{{\"numerator\":{},\"denominator\":{},\"beats\":[",
                bar.numerator, bar.denominator
            );
            for (j, time) in bar.beats.iter().enumerate() {
                if j != 0 {
                    out.push(',');
                }
                let _ = write!(out, "{time:.6}");
            }
            out.push(']');
            if bar.beats.len() <= bar.numerator {
                out.push_str(",\"pickup\":true");
            }
            out.push('}');
        }
        out.push_str("]}");
    }
}

fn onset_strength(body: &[f32], treble: &[f32], rate: f64) -> Vec<f64> {
    // Integrate rises over two frames to retain softer bass attacks. Compare
    // against the local RMS, not the global peak (quiet introductions/outros).
    let energy: Vec<f64> = body
        .iter()
        .zip(treble)
        .map(|(&b, &t)| b as f64 + t as f64 * 1.6)
        .collect();
    let mut integral = vec![0.0; body.len() + 1];
    for (i, &x) in energy.iter().enumerate() {
        integral[i + 1] = integral[i] + x * x;
    }
    let radius = (1.5 * rate) as usize;
    let mut peak = vec![0.0; body.len()];
    for i in 0..energy.len() {
        let a = i.saturating_sub(radius);
        let b = (i + radius + 1).min(energy.len());
        let level = ((integral[b] - integral[a]) / (b - a) as f64)
            .sqrt()
            .max(0.0005);
        let rise = |channel: &[f32]| {
            let old = if i < 2 {
                0.0
            } else {
                channel[i - 2].min(channel[i - 1])
            };
            (channel[i] - old).max(0.0) as f64
        };
        let change = rise(body) + 1.6 * rise(treble);
        // Ignore nearly stationary beds, then compress sharp percussion.
        peak[i] = ((change / level - 0.10).max(0.0)).ln_1p();
    }
    // Smooth the novelty, not the final beat intervals. This makes 1-2 frame
    // jitter inexpensive while preserving the real local maxima.
    (0..peak.len())
        .map(|i| {
            peak[i] * 0.5 + 0.25 * (peak[i.saturating_sub(1)] + peak[(i + 1).min(peak.len() - 1)])
        })
        .collect()
}

// Period likelihood, estimated in overlapping windows. Removing the mean
// avoids high correlation in dense, unstructured noise.
fn periodicity(x: &[f64], max_lag: usize) -> Vec<f64> {
    let mut acf = vec![0.0; max_lag + 1];
    let mean = x.iter().sum::<f64>() / x.len() as f64;
    let power = x.iter().map(|v| (v - mean).powi(2)).sum::<f64>();
    if power < 0.09 {
        return acf;
    }
    for (lag, y) in acf.iter_mut().enumerate().take(x.len()).skip(1) {
        let mut sum = 0.0;
        for i in lag..x.len() {
            sum += (x[i] - mean) * (x[i - lag] - mean);
        }
        *y = (sum / power).max(0.0);
    }
    acf
}

fn tempo_path(x: &[f64], rate: f64) -> Option<(Vec<f64>, f64)> {
    let min = (rate * 60.0 / 202.0).floor() as usize;
    let max = (rate * 60.0 / 40.0).ceil() as usize;
    let stride = (rate * 1.5).round() as usize;
    let radius = (rate * 4.0).round() as usize;
    let mut prev = vec![0.0; max + 1];
    let mut links = vec![];
    let mut strengths = vec![];
    for center in (0..x.len()).step_by(stride) {
        let window = &x[center.saturating_sub(radius)..(center + radius).min(x.len())];
        let acf = periodicity(window, max * 3 + 2);
        let support = |lag: usize, radius: usize| {
            acf[lag - radius..=lag + radius]
                .iter()
                .copied()
                .fold(0.0, f64::max)
        };
        let mut scores = vec![0.0; max + 1];
        let mut step = vec![0; max + 1];
        for lag in min..=max {
            // Penalize integer multiples of an already convincing pulse while
            // allowing stronger alternating accents to favor the lower octave.
            let harmonic = support(lag * 2, 1) * 0.35 + support(lag * 3, 2) * 0.15;
            let half = if lag >= 2 * min {
                support(lag / 2, 1)
            } else {
                0.0
            };
            let bpm = 60.0 * rate / lag as f64;
            let prior = (-0.09 * (bpm / 112.0).log2().powi(2)).exp();
            let local = (acf[lag] + harmonic - 0.36 * half) * prior;
            let mut best = f64::NEG_INFINITY;
            for (old, &value) in prev.iter().enumerate().skip(min) {
                let delta = (old as f64 / lag as f64).ln().abs();
                let score = value - 1.5 * delta;
                if score > best {
                    best = score;
                    step[lag] = old;
                }
            }
            scores[lag] = local + best;
        }
        prev = scores;
        links.push(step);
        strengths.push(acf);
    }
    let mut lag = (min..=max).max_by(|&a, &b| prev[a].total_cmp(&prev[b]))?;
    let mut periods = vec![0.0; links.len()];
    let mut score = 0.0;
    for i in (0..links.len()).rev() {
        let acf = &strengths[i];
        let curvature = (2.0 * acf[lag] - acf[lag - 1] - acf[lag + 1]).max(1e-8);
        periods[i] =
            lag as f64 + (0.5 * (acf[lag + 1] - acf[lag - 1]) / curvature).clamp(-0.5, 0.5);
        score += acf[lag];
        lag = links[i][lag];
    }
    score /= periods.len() as f64;
    if score < 0.13 {
        return None;
    }
    Some((
        (0..x.len())
            .map(|i| periods[(i / stride).min(periods.len() - 1)])
            .collect(),
        score,
    ))
}

// Maximize onset support along a sequence of locally plausible beat times.
// The transition penalty allows expressive timing and brief missing attacks.
fn beat_path(x: &[f64], period: &[f64], rate: f64, duration: f64) -> Option<Vec<f64>> {
    let onset = x.iter().position(|&v| v >= 0.075)?;
    let mut scores = vec![0.0; x.len()];
    let mut link = vec![None; x.len()];
    for i in onset..x.len() {
        let p = period[i];
        let mut best = 0.0;
        for t in i.saturating_sub((1.38 * p).ceil() as usize).max(onset)
            ..=i.saturating_sub((0.65 * p).floor() as usize)
        {
            let dist = (i - t) as f64 / p - 1.0;
            let score = scores[t] - 18.0 * dist * dist;
            if score > best {
                best = score;
                link[i] = Some(t);
            }
        }
        scores[i] = best + x[i].min(1.35);
    }
    let mut i = (onset..x.len()).max_by(|&a, &b| scores[a].total_cmp(&scores[b]))?;
    let mut path = vec![];
    loop {
        path.push(i);
        match link[i] {
            Some(t) => i = t,
            None => break,
        }
    }
    path.reverse();
    if path.len() < 5 {
        return None;
    }
    // If the optimal phase begins after a quiet pickup, project backwards,
    // stopping at that pickup, not at the start of an initial silent lead-in.
    let first = path[0];
    let count = (((first - onset) as f64 / period[first]) + 0.25).floor() as usize;
    let mut beats = Vec::with_capacity(count + path.len() + 8);
    for n in (1..=count).rev() {
        beats.push(((first as f64 - period[first] * n as f64) / rate).max(0.0));
    }
    for &t in &path {
        let d = x[t] - x[t.saturating_sub(1)];
        let dd = d + x[t] - x[(t + 1).min(x.len() - 1)];
        let shift = if dd > 1e-8 {
            (d / dd - 0.5).clamp(-0.5, 0.5)
        } else {
            0.0
        };
        // The two-frame novelty peaks around half a frame after a rising edge.
        beats.push(((t as f64 + shift - 0.5) / rate).max(0.0));
    }
    let n = beats.len();
    let interval = (beats[n - 1] - beats[n - 5]) / 4.0;
    if interval <= 0.0 {
        return None;
    }
    // A last chord can sustain through multiple bars without a new attack.
    while *beats.last()? < duration - interval * 0.10 {
        beats.push(beats.last()? + interval);
    }
    Some(beats)
}

#[derive(Clone, Copy)]
struct Meter {
    n: usize,
    d: usize,
    // Bar length in half-pulses. Compound meters can beat in dotted
    // quarters, quarters (subdivisions audible), or individual eighths.
    span: usize,
}

impl Meter {
    const fn new(n: usize, d: usize, span: usize) -> Self {
        Self { n, d, span }
    }
}

const METERS: [Meter; 12] = [
    Meter::new(4, 4, 8),
    Meter::new(3, 4, 6),
    Meter::new(2, 4, 4),
    Meter::new(5, 4, 10),
    Meter::new(6, 8, 6),
    Meter::new(7, 8, 7),
    Meter::new(12, 8, 12),
    Meter::new(6, 8, 4),
    Meter::new(12, 8, 8),
    Meter::new(6, 8, 12),
    Meter::new(7, 8, 14),
    Meter::new(12, 8, 24),
];

fn time_at(beats: &[f64], pos: f64) -> f64 {
    let i = (pos.floor() as usize).min(beats.len() - 2);
    beats[i] + (pos - i as f64) * (beats[i + 1] - beats[i])
}

fn accent(x: &[f64], t: f64, rate: f64) -> f64 {
    let frame = (t * rate).round() as usize;
    let a = frame.saturating_sub(2);
    if a >= x.len() {
        return 0.0;
    }
    x[a..(frame + 3).min(x.len())]
        .iter()
        .copied()
        .fold(0.0, f64::max)
}

// Score the contrast of a candidate first beat against the rest of a bar.
// Normalize the contrast by period so a shorter meter does not win simply
// because it offers more first beats. Additional evidence for subdivision
// groups distinguishes e.g. three quarter accents from two dotted quarters.
fn measure_score(m: Meter, pos: usize, accents: &[f64], beat_seconds: f64) -> f64 {
    let step = 3 * m.span / m.n; // observations per denominator unit at 6/pulse
    let start = 3 * pos;
    let mut sum = 0.0;
    let mut groups = 0.0;
    let mut obs = 0usize;
    for k in 0..m.n {
        let Some(&strength) = accents.get(start + step * k) else {
            break;
        };
        sum += strength;
        if k % 3 == 0 {
            groups += strength;
        }
        obs += 1;
    }
    if obs < 2 {
        return 0.0;
    }
    let mean = sum / obs as f64;
    let scale = 0.15 + mean;
    let first = (accents[start] - mean) / scale;
    let contrast = first / (m.n as f64 - 1.0).sqrt();
    let mut score = contrast;
    if m.d == 4 {
        // Common meter is only a weak tie-break in the absence of accents.
        score += match m.n {
            4 => 0.035,
            3 => 0.012,
            2 => 0.0,
            _ => -0.016,
        };
    } else {
        let pulse_bpm = 60.0 / beat_seconds;
        let quarter_bpm = pulse_bpm * m.n as f64 / m.span as f64;
        if !(40.0..=201.0).contains(&quarter_bpm) {
            return -1.0;
        }
        if step == 6 && pulse_bpm < 138.0 {
            return -1.0;
        }
        // Strong secondary grouping is evidence for compound meters.
        // For odd meters a downbeat can fall between consecutive pulses.
        if m.n != 7 {
            let group_mean = groups / (obs.div_ceil(3) as f64);
            score += 0.21 * (group_mean - mean) / scale;
        }
        if step == 2 {
            // Dotted pulses require two audible subdivisions. Compare
            // both against the halfway accent, especially on swung tracks.
            let mut triplets = 0.0;
            let mut count = 0;
            let group_mean = groups / (obs.div_ceil(3) as f64);
            for k in (start..start + 3 * m.span).step_by(6) {
                if k + 4 >= accents.len() {
                    break;
                }
                triplets += accents[k + 2].min(accents[k + 4]) - accents[k + 3];
                count += 1;
            }
            let support = triplets / count.max(1) as f64 / (0.15 + group_mean);
            let downbeat = (accents[start] - group_mean) / (0.15 + group_mean);
            score = downbeat / (m.n as f64 / 3.0 - 1.0).sqrt() + 0.75 * support - 0.055;
        } else if step < 6 {
            let primary = accents[start..(start + 3 * m.span).min(accents.len())]
                .iter()
                .step_by(6)
                .copied();
            let (a, b) = primary.fold((0.0, 0), |(s, n), v| (s + v, n + 1));
            score -= 0.65 * (a / b as f64 - mean).max(0.0) / scale;
        }
        score -= if step == 6 { 0.09 } else { 0.055 };
    }
    score * 0.5 * m.span as f64
}

fn bar_path(x: &[f64], beats: &[f64], rate: f64) -> Vec<Bar> {
    let end = 2 * (beats.len() - 1);
    let accents: Vec<f64> = (0..end * 3)
        .map(|i| accent(x, time_at(beats, i as f64 / 6.0), rate))
        .collect();
    let mut best = vec![[f64::NEG_INFINITY; METERS.len()]; end + 1];
    let mut links = vec![[None; METERS.len()]; end + 1];
    for pos in 0..end {
        let seconds = time_at(beats, pos as f64 / 2.0 + 1.0) - time_at(beats, pos as f64 / 2.0);
        for (j, &m) in METERS.iter().enumerate() {
            // The first less-than-full bar is an anacrusis. A moderate
            // transition cost requires sustained evidence of a meter change.
            if pos < m.span && (pos * m.n) % m.span == 0 {
                best[pos][j] = if pos == 0 { 0.0 } else { -0.32 };
            }
            let (i, score) = (0..METERS.len())
                .map(|i| (i, best[pos][i] - if i == j { 0.0 } else { 2.6 }))
                .max_by(|a, b| a.1.total_cmp(&b.1))
                .unwrap();
            let score = score + measure_score(m, pos, &accents, seconds);
            let next = (pos + m.span).min(end);
            if score > best[next][j] {
                best[next][j] = score;
                links[next][j] = Some((pos, i));
            }
        }
    }
    let mut cursor = end;
    let mut j = (0..METERS.len())
        .max_by(|&a, &b| best[end][a].total_cmp(&best[end][b]))
        .unwrap();
    let mut bars = vec![];
    while cursor > 0 {
        let m = METERS[j];
        let link = links[cursor][j];
        let (pos, i) = link.unwrap_or((0, j));
        let n = if link.is_some() {
            m.n
        } else {
            cursor * m.n / m.span
        };
        let times = (0..=n)
            .map(|k| {
                let half_beats = pos as f64 + (k * m.span) as f64 / m.n as f64;
                time_at(beats, half_beats * 0.5)
            })
            .collect();
        bars.push(Bar {
            numerator: m.n,
            denominator: m.d,
            beats: times,
        });
        cursor = pos;
        j = i;
    }
    bars.reverse();
    bars
}

pub(crate) fn track(body: &[f32], treble: &[f32], step: f64, duration: f64) -> Option<Grid> {
    if body.len() != treble.len() || duration < 2.5 {
        return None;
    }
    let rate = step.recip();
    let x = onset_strength(body, treble, rate);
    let (period, confidence) = tempo_path(&x, rate)?;
    let beats = beat_path(&x, &period, rate, duration)?;
    let bars = bar_path(&x, &beats, rate);
    let quarters = bars
        .iter()
        .map(|bar| (bar.beats.len() - 1) as f64 * 4.0 / bar.denominator as f64)
        .sum::<f64>();
    let seconds = bars.last()?.beats.last()? - bars.first()?.beats.first()?;
    let tempo = 60.0 * quarters / seconds;
    if !(39.0..=204.0).contains(&tempo) {
        return None;
    }
    Some(Grid {
        tempo,
        confidence,
        bars,
    })
}
