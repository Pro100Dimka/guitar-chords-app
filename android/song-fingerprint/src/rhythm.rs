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

#[derive(Clone, Copy)]
struct PulsePeriod {
    frames: f64,
    confidence: f64,
    unanimous: bool,
}

// Short-window autocorrelation can lock on the displacement of a syncopated
// attack instead of the pulse. Test a slower-varying hypothesis as well. Beat,
// binary/ternary subdivisions and subharmonics vote for a common frequency.
fn coherent_period(x: &[f64], rate: f64) -> Option<PulsePeriod> {
    const SIZE: usize = 16384;
    let len = x.len();
    if len < (rate * 7.0) as usize {
        return None;
    }
    let count = (len as f64 / (rate * 32.0)).ceil() as usize;
    let mut fft = chfft::RFft1D::<f32>::new(SIZE);
    let mut scores = vec![0.0; 2001];
    let mut votes = vec![];
    for i in 0..count {
        let chunk = &x[i * len / count..(i + 1) * len / count];
        let sum = chunk.iter().sum::<f64>();
        if sum < 4.0 {
            continue;
        }
        let mut a = vec![0.0; SIZE];
        for (dst, &v) in a.iter_mut().zip(chunk) {
            *dst = (v - sum / chunk.len() as f64) as f32;
        }
        let spectrum = fft.forward(&a);
        let strength = |q: f64| {
            let i = q.floor() as usize;
            spectrum[i].norm() as f64 * (1.0 - q.fract())
                + spectrum[i + 1].norm() as f64 * q.fract()
        };
        let mut best = 0.0;
        let mut peak = 0;
        let mut total = 0.0;
        for (k, value) in scores.iter_mut().enumerate() {
            let bpm = 40.0 + k as f64 / 10.0;
            let f = bpm / 60.0 * SIZE as f64 / rate;
            let power = strength(f)
                + strength(2.0 * f)
                + 0.5 * strength(3.0 * f)
                + 0.85 * strength(4.0 * f)
                + 0.6 * strength(0.5 * f)
                + 0.4 * strength(0.25 * f);
            let score = power * (-0.28 * (bpm / 115.0).log2().powi(2)).exp() / sum;
            *value += score;
            total += score;
            if score > best {
                best = score;
                peak = k;
            }
        }
        if best > 0.45 && best * scores.len() as f64 / total > 1.8 {
            votes.push(40.0 + peak as f64 / 10.0);
        }
    }
    let (i, &score) = scores
        .iter()
        .enumerate()
        .max_by(|a, b| a.1.total_cmp(b.1))?;
    let bpm = 40.0 + i as f64 / 10.0;
    let support = votes
        .iter()
        .filter(|&v| (*v / bpm - 1.0).abs() < 0.02)
        .count();
    // A change from fingerpicking to strumming can shift the largest
    // peak by an octave. Keep this candidate for the multiband test only.
    // A genuine change of tempo still goes to the local tracker.
    if votes.len() * 4 < count * 3
        || support * 3 < count
        || votes.iter().any(|&vote| {
            [0.5, 1., 2.]
                .iter()
                .all(|octave| (vote / bpm / octave - 1.).abs() >= 0.02)
        })
    {
        return None;
    }
    let bpm = refine_coherent_tempo(x, rate, bpm)?;
    Some(PulsePeriod {
        frames: rate * 60.0 / bpm,
        confidence: (score / (count as f64 * 2.0)).min(1.0),
        unanimous: support == votes.len(),
    })
}

// Resolve fractional BPM below the spectral bin width. A short-window
// peak is not sufficient to extrapolate over a long recording: require
// consistent phase across the whole song, or defer to the adaptive path.
fn refine_coherent_tempo(x: &[f64], rate: f64, bpm: f64) -> Option<f64> {
    let seconds = x.len() as f64 / rate;
    let bins = (seconds / 30.0).ceil() as i32;
    let sum = x.iter().sum::<f64>();
    let mut best = 0.0;
    let mut value = bpm;
    for k in -bins..=bins {
        let candidate = (bpm + k as f64 * 0.12 / bins as f64).clamp(40.0, 240.0);
        let mut score = 0.0;
        for m in [1.0, 2.0, 3.0, 4.0] {
            let omega = std::f64::consts::TAU * candidate * m / (60.0 * rate);
            let coeff = 2.0 * omega.cos();
            let (mut a, mut b) = (0.0, 0.0);
            for &v in x {
                (a, b) = (v + coeff * a - b, a);
            }
            score += (a * a + b * b - coeff * a * b).max(0.0).sqrt();
        }
        if score > best {
            best = score;
            value = candidate;
        }
    }
    if !(40.0..=240.0).contains(&value) || best < 0.35 * sum {
        return None;
    }
    Some(value)
}

// Relative onset weight in [body, transient] for the metrical test.
// These are accent hypotheses, never synthesized attacks. A pickup can
// shift their phase, even on a strongly periodic signal.
fn beat_weight(j: usize, n: usize, d: usize, quarter: usize) -> [f64; 2] {
    let unit = 4 * quarter / d;
    let grouped = if d == 4 {
        j % unit == 0
    } else if n == 7 {
        j % (2 * unit) == 0
    } else {
        j % (3 * unit) == 0
    };
    if j == 0 {
        [1., 0.18]
    } else if grouped {
        [0.52, 0.65]
    } else if j % (quarter / 2) == 0 {
        [0.24, 0.26]
    } else if quarter >= 4 && j % (quarter / 4) == 0 {
        [0.08, 0.1]
    } else {
        [0., 0.]
    }
}

// Compare the observed phrase against competing bar lengths and quarter
// octaves on the same clock. The fixed analysis lattice lets a fast
// hi-hat or an arpeggio run between beats without creating extra measures.
// Level and colour are folded separately: a kick may lie below the mix
// envelope even as a snare dominates the upper band on secondary beats.
fn phrase_meter(
    x: &[f64],
    body: &[f32],
    treble: &[f32],
    period: f64,
    rate: f64,
    duration: f64,
) -> Option<Grid> {
    let beats = coherent_beats(x, period, rate, duration)?;
    let slots = 4 * (beats.len() - 1);
    // Require two independent 16-pulse phrases on the same clock
    // regardless of meter. Short loops rarely resolve octave ambiguity.
    if slots < 128 {
        return None;
    }
    let mut colour = Vec::with_capacity(slots);
    let mut energy = [0.; 2];
    for j in 0..slots {
        let t = time_at(&beats, j as f64 / 4.);
        // The same two-frame tolerance as accent(), with the channels
        // sampled together. No full-length extra band buffers.
        let frame = (t * rate).round() as usize;
        let mut sample = [0f64; 2];
        for i in frame.saturating_sub(2)..(frame + 3).min(x.len()) {
            let b = body[i] as f64;
            let h = treble[i] as f64;
            sample[0] = sample[0].max(x[i] * b / (b + 3. * h + 0.0001).sqrt());
            sample[1] = sample[1].max(x[i] * h.sqrt());
        }
        for k in 0..2 {
            energy[k] += sample[k] * sample[k];
        }
        colour.push(sample);
    }
    // Near-collinear bands (e.g. a solo acoustic player) provide no
    // independent metrical evidence. Keep the single-source tracker.
    let cross = colour.iter().map(|v| v[0] * v[1]).sum::<f64>();
    let correlation = cross / (energy[0] * energy[1]).sqrt().max(1e-10);
    if correlation > 0.97 || energy[1] <= 0. {
        return None;
    }
    let mut best = 0.;
    let mut chosen = None;
    // Four slots per detected pulse. Test double, original, half and
    // quarter tempo (rapid sixteenths) with the same observations.
    for q in [2, 4, 8, 16] {
        let bpm = 240. * rate / (q as f64 * period);
        if !(40.0..=240.).contains(&bpm) {
            continue;
        }
        for (n, d) in [
            (4, 4),
            (3, 4),
            (2, 4),
            (5, 4),
            (6, 8),
            (7, 8),
            (9, 8),
            (12, 8),
        ] {
            let unit = 4 * q / d;
            let width = n * unit;
            if slots < width * 5 {
                continue;
            }
            let mut fold = vec![[0.; 2]; width];
            for (i, e) in colour.iter().enumerate() {
                for k in 0..2 {
                    fold[i % width][k] += e[k];
                }
            }
            // Mean-centre the accent pattern, then normalize both bands
            // by the energy of all observations, not the folded mean.
            let mut model: Vec<_> = (0..width).map(|j| beat_weight(j, n, d, q)).collect();
            let mut norm = [0.; 2];
            for k in 0..2 {
                let mean = model.iter().map(|a| a[k]).sum::<f64>() / width as f64;
                for v in &mut model {
                    v[k] -= mean;
                    norm[k] += v[k] * v[k];
                }
                norm[k] = (norm[k] * energy[k] * slots as f64 / width as f64)
                    .sqrt()
                    .max(1e-6);
            }
            for phase in (0..width).step_by(unit) {
                let mut value = [0.; 2];
                for j in 0..width {
                    for k in 0..2 {
                        value[k] += model[j][k] * fold[(phase + j) % width][k];
                    }
                }
                // Strong secondary accents can contradict the proposed
                // bar. Never pick an octave solely from the fastest peaks.
                let down = fold[phase][0];
                let rival = (0..width)
                    .filter(|&i| i != phase)
                    .map(|i| fold[i][0])
                    .fold(0., f64::max);
                let lead = (down - rival) / (down + rival).max(1e-8);
                let prior = 0.05 * (q as f64 / 4.).log2().abs();
                let score = (2. * value[0] / norm[0] + value[1] / norm[1]) / 3.
                    + 0.12 * lead.min(0.15)
                    - prior
                    - if phase == 0 { 0. } else { 0.05 };

                if score > best {
                    best = score;
                    chosen = Some((n, d, unit, width, phase));
                }
            }
        }
    }
    let (n, d, unit, width, phase) = chosen?;
    if best < 0.6 {
        return None;
    }
    let bar = |at: usize, count: usize| Bar {
        numerator: n,
        denominator: d,
        beats: (0..=count)
            .map(|j| time_at(&beats, (at + j * unit) as f64 / 4.))
            .collect(),
    };
    let mut bars = vec![];
    if phase > 0 {
        bars.push(bar(0, phase / unit));
    }
    for at in (phase..slots).step_by(width) {
        bars.push(bar(at, n));
    }
    let seconds = bars.last()?.beats.last()? - bars.first()?.beats[0];
    let units = bars.iter().map(|bar| bar.beats.len() - 1).sum::<usize>();
    let tempo = 240. * units as f64 / (d as f64 * seconds);
    if !(30.0..=300.).contains(&tempo) {
        return None;
    }
    Some(Grid {
        tempo,
        bars,
        confidence: best.clamp(0., 1.),
    })
}

// Stable tempo need not mean a metronomic performance. Estimate the phase
// over many attacks and retain local timing, discounting isolated off-beats.
fn coherent_beats(x: &[f64], period: f64, rate: f64, duration: f64) -> Option<Vec<f64>> {
    let onset = x.iter().position(|&a| a >= 0.075)?;
    let mut bins = vec![0.0; period.round() as usize];
    let n = bins.len();
    for (i, &v) in x.iter().enumerate().skip(onset) {
        let phase = (((i - onset) as f64 / period).fract() * n as f64).round() as usize % n;
        bins[phase] += v;
    }
    let mut best = 0.0;
    let mut phase = 0.0;
    for i in 0..n {
        let mut power = 0.0;
        for (j, &value) in bins.iter().enumerate() {
            let distance = i.abs_diff(j).min(n - i.abs_diff(j));
            power += value * (-0.5 * (distance as f64 / 2.0).powi(2)).exp();
        }
        let offset = i as f64 / n as f64;
        // The first attack contributes one observation, not a multiplier on
        // every subsequent attack at that phase. A pickup must not outweigh
        // the pulse established by the rest of the performance.
        power += x[onset] * (-0.5 * (offset.min(1.0 - offset) / 0.10).powi(2)).exp();
        if power > best {
            best = power;
            phase = offset;
        }
    }
    let shift = phase - if phase > 0.5 { 1.0 } else { 0.0 };
    // An edit or a ringing tail can end anywhere within the pulse. File
    // duration must not reset an audio-supported phase to the first attack.
    let mut anchor = (onset as f64 - 0.5 + period * shift).max(0.0);
    let mut beats = vec![];
    while anchor < duration * rate - 0.08 * period {
        let radius = (0.13 * period).min(5.0);
        let mut delta = 0.0;
        let mut total = 0.15;
        for i in
            ((anchor - radius).max(0.0) as usize)..((anchor + radius) as usize + 1).min(x.len())
        {
            let d = i as f64 - anchor - 0.5;
            let w = x[i] * (-0.5 * (2.0 * d / radius).powi(2)).exp();
            delta += d * w;
            total += w;
        }
        beats.push(((anchor + delta / total) / rate).max(0.0));
        anchor += period;
    }
    if beats.len() < 5 {
        return None;
    }
    beats.push((anchor / rate).max(duration));
    Some(beats)
}

fn tempo_path(x: &[f64], rate: f64) -> Option<(Vec<f64>, f64)> {
    let min = (rate * 60.0 / 242.0).floor() as usize;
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
    // Resolve an ambiguous dotted pulse if repeating accents consistently
    // cross its boundaries. An odd subdivision cycle (e.g. 2+2+3) is
    // representable on the binary lattice, not on whole dotted beats.
    let mut triple = 0;
    for (acf, &p) in strengths.iter().zip(&periods) {
        let peak = |k: f64| {
            let center = (p * k).round() as usize;
            acf[center - 1..=center + 1]
                .iter()
                .copied()
                .fold(0.0, f64::max)
        };
        if p * 2.0 / 3.0 >= min as f64
            && peak(1.0 / 3.0) > 0.45
            && peak(2.0 / 3.0) > 0.45
            && peak(7.0 / 3.0) > peak(2.0).max(0.4) + 0.02
        {
            triple += 1;
        }
    }
    if triple * 2 > periods.len() {
        for p in &mut periods {
            *p *= 2.0 / 3.0;
        }
    }
    score /= periods.len() as f64;
    if score < 0.13 {
        return None;
    }
    Some((
        (0..x.len())
            .map(|i| periods[((i + stride / 2) / stride).min(periods.len() - 1)])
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
        scores[i] = best + x[i].min(1.35) * if i - onset <= 2 { 2.0 } else { 1.0 };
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
    if let Some(t) = beats.last_mut() {
        *t = t.max(duration);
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

const METERS: [Meter; 15] = [
    Meter::new(4, 4, 8),
    Meter::new(3, 4, 6),
    Meter::new(2, 4, 4),
    Meter::new(5, 4, 10),
    Meter::new(6, 8, 6),
    Meter::new(7, 8, 7),
    Meter::new(9, 8, 9),
    Meter::new(9, 8, 6),
    Meter::new(9, 8, 18),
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
fn measure_score(
    m: Meter,
    pos: usize,
    accents: &[f64],
    beat_seconds: f64,
    uncertainty: f64,
) -> f64 {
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
    let scale = 0.15 + 0.4 * uncertainty + mean;
    let first = (accents[start] - mean) / scale;
    let contrast = first / (m.n as f64 - 1.0).sqrt();
    let mut score = contrast;
    if m.d == 4 {
        // Favor common meter when the beat evidence is weak.
        score += match m.n {
            4 => 0.035 + 0.16 * uncertainty,
            3 => 0.012 + 0.01 * uncertainty,
            2 => 0.0,
            _ => -0.016,
        };
    } else {
        let pulse_bpm = 60.0 / beat_seconds;
        let quarter_bpm = pulse_bpm * m.n as f64 / m.span as f64;
        if !(35.0..=242.0).contains(&quarter_bpm) {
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
            let support = triplets / count.max(1) as f64 / (0.15 + 0.4 * uncertainty + group_mean);
            let downbeat = (accents[start] - group_mean) / (0.15 + 0.4 * uncertainty + group_mean);
            score = downbeat / (m.n as f64 / 3.0 - 1.0).sqrt() + 0.75 * support - 0.055;
        } else if step < 6 {
            let primary = accents[start..(start + 3 * m.span).min(accents.len())]
                .iter()
                .step_by(6)
                .copied();
            let (a, b) = primary.fold((0.0, 0), |(s, n), v| (s + v, n + 1));
            score -= 0.65 * (a / b as f64 - mean).max(0.0) / scale;
        }
        score -= if step == 6 {
            0.09 + 0.03 * uncertainty
        } else {
            0.055 + 0.025 * uncertainty
        };
    }
    score * 0.5 * m.span as f64
}

// Reward repeated accents at matching positions in neighboring measures.
// This can identify a waltz even if not every downbeat is louder.
fn repetition(m: Meter, pos: usize, accents: &[f64]) -> f64 {
    let stride = m.span * 3;
    let start = 3 * pos;
    let end = (start + stride).min(accents.len());
    if start < stride || end - start < stride {
        return 0.0;
    }
    let mut dot = 0.0;
    let mut energy = 0.0;
    let mut sum = 0.0;
    let mut prev = 0.0;
    for i in start..end {
        let a = accents[i];
        let b = accents[i - stride];
        dot += a * b;
        energy += a * a + b * b;
        sum += a;
        prev += b;
    }
    let mean = sum * prev / stride as f64;
    (dot - mean) / (energy - 2.0 * mean + stride as f64 * 0.03) * m.span as f64 * 0.24
}
fn bar_path(x: &[f64], beats: &[f64], rate: f64, uncertainty: f64) -> Vec<Bar> {
    let end = 2 * (beats.len() - 1);
    let accents: Vec<f64> = (0..end * 3)
        .map(|i| accent(x, time_at(beats, i as f64 / 6.0), rate))
        .collect();
    let peak = accents.iter().take(24).copied().fold(0.1, f64::max);
    let anchor = (accents[0] / peak).min(1.0);
    let mut best = vec![[f64::NEG_INFINITY; METERS.len()]; end + 1];
    let mut links = vec![[None; METERS.len()]; end + 1];
    for pos in 0..end {
        let seconds = time_at(beats, pos as f64 / 2.0 + 1.0) - time_at(beats, pos as f64 / 2.0);
        for (j, &m) in METERS.iter().enumerate() {
            // The first less-than-full bar is an anacrusis. A moderate
            // transition cost requires sustained evidence of a meter change.
            if pos < m.span && (pos * m.n) % m.span == 0 {
                best[pos][j] = if pos == 0 {
                    0.0
                } else {
                    // Periodicity uncertainty is not downbeat evidence.
                    // Bound the preference for the initial attack to a single
                    // accent, so repeated phrase evidence can establish a pickup.
                    -0.32 - 0.5 * anchor
                };
            }
            let (i, score) = (0..METERS.len())
                .map(|i| {
                    (
                        i,
                        best[pos][i]
                            - if i == j {
                                0.0
                            } else {
                                2.6 + uncertainty * (4.0 + 9.0 * anchor)
                            },
                    )
                })
                .max_by(|a, b| a.1.total_cmp(&b.1))
                .unwrap();
            // Soft phrase-closure prior. Never manufacture a bar by
            // dividing track duration: only resolve competing accent paths.
            let closure = if pos + m.span == end && end % m.span == 0 {
                uncertainty * anchor * 1.5
            } else if pos + m.span > end {
                -uncertainty * anchor * 1.5
            } else {
                0.0
            };
            let score = score
                + closure
                + measure_score(m, pos, &accents, seconds, uncertainty)
                + repetition(m, pos, &accents);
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

fn learned_peaks(logits: &[[f32; 2]]) -> Vec<f64> {
    let mut peaks = vec![];
    let mut mean = -10.0f64;
    let mut count = 0usize;
    for i in 0..logits.len() {
        if logits[i][0] <= 0.0
            || logits[i.saturating_sub(3)..(i + 4).min(logits.len())]
                .iter()
                .any(|v| v[0] > logits[i][0])
        {
            continue;
        }
        if i as f64 - mean <= 1.0 {
            count += 1;
            mean += (i as f64 - mean) / count as f64;
            *peaks.last_mut().unwrap() = mean / 50.0;
        } else {
            mean = i as f64;
            count = 1;
            peaks.push(mean / 50.0);
        }
    }
    peaks
}

fn beat_agreement(path: &[f64], peaks: &[f64]) -> f64 {
    let mut cursor = 0;
    let mut hits = 0;
    for &t in path {
        while cursor < peaks.len() && peaks[cursor] < t - 0.07 {
            cursor += 1;
        }
        if cursor < peaks.len() && peaks[cursor] <= t + 0.07 {
            hits += 1;
            cursor += 1;
        }
    }
    // F0.5: prioritize confirmed beats while still accounting for omitted
    // learned peaks. Each peak and proposed beat is consumed at most once.
    1.25 * hits as f64 / (path.len() as f64 + 0.25 * peaks.len() as f64).max(1.0)
}

/// A projected clock may cover recording noise before the music. Remove only
/// unobserved leading measures that contain no detected notes. Real percussion
/// beats preserve an instrumental introduction even before the guitar enters;
/// a quiet acoustic pickup also prevents trimming its measure.
pub(crate) fn trim_unobserved_prefix(
    grid: &mut Grid,
    logits: &[[f32; 2]],
    first_note: Option<f64>,
) {
    let peaks = learned_peaks(logits);
    let mut remove = 0;
    while remove + 1 < grid.bars.len() {
        let bar = &grid.bars[remove];
        if first_note.is_some_and(|t| grid.bars[remove + 1].beats[0] > t + 0.035) {
            break;
        }
        let observed = bar.beats[..bar.beats.len() - 1]
            .iter()
            .filter(|&&t| {
                let i = peaks.partition_point(|&p| p < t - 0.07);
                peaks.get(i).is_some_and(|&p| p <= t + 0.07)
            })
            .count();
        if observed >= ((bar.beats.len() - 1).div_ceil(2)).max(1) {
            break;
        }
        remove += 1;
    }
    grid.bars.drain(..remove);
}

// Use the same downbeat evidence for each metrical hypothesis. An eighth
// pulse is useful as a subdivision diagnostic, not a supported written meter.
fn learned_hierarchy(
    path: &[f64],
    sample: &impl Fn(f64, usize) -> f64,
    largest_cycle: usize,
) -> Option<(usize, usize, f64)> {
    let mut accents: Vec<_> = path
        .iter()
        .map(|&t| {
            let x = sample(t, 1);
            x.max(0.0) + (-x.abs()).exp().ln_1p()
        })
        .collect();
    // Local standardization gives a quiet verse an equal vote. A chorus
    // changing level cannot erase the alternating strong/weak hierarchy.
    for window in accents.chunks_mut(32) {
        let mean = window.iter().sum::<f64>() / window.len() as f64;
        let sd = (window.iter().map(|v| (v - mean).powi(2)).sum::<f64>() / window.len() as f64)
            .sqrt()
            .max(0.5);
        for v in window {
            *v = (*v - mean) / sd;
        }
    }
    let mut meters = vec![];
    for n in 2..=largest_cycle {
        if path.len() < 4 * n {
            continue;
        }
        let a = &accents[..accents.len() - n];
        let b = &accents[n..];
        let power =
            (a.iter().map(|v| v * v).sum::<f64>() * b.iter().map(|v| v * v).sum::<f64>()).sqrt();
        if power < 1e-8 {
            continue;
        }
        let correlation = a.iter().zip(b).map(|(a, b)| a * b).sum::<f64>() / power;
        // Prefer a primitive cycle to a redundant multiple of the same bar.
        meters.push((correlation - 0.02 * n as f64, n, correlation));
    }
    meters.sort_by(|a, b| b.0.total_cmp(&a.0));
    let &(_, n, correlation) = meters.first()?;
    if correlation < 0.55
        || meters
            .iter()
            .skip(1)
            .filter(|m| m.1 % n != 0)
            .any(|m| meters[0].0 - m.0 < 0.08)
    {
        return None;
    }
    let mut phases: Vec<_> = (0..n)
        .map(|phase| {
            let values: Vec<_> = accents.iter().skip(phase).step_by(n).collect();
            (
                values.iter().copied().sum::<f64>() / values.len() as f64,
                phase,
            )
        })
        .collect();
    phases.sort_by(|a, b| b.0.total_cmp(&a.0));
    if phases[0].0 - phases[1].0 < 0.3 {
        return None;
    }
    Some((n, phases[0].1, correlation))
}

// The beat head can mark subdivisions as well as musical beats. Do not
// discard an independently supported slower 4/4 clock merely because the
// densest path has the highest beat-peak agreement and an unsupported bar
// hierarchy. A primitive eight-pulse bar, stronger alternate beat heads,
// and the same measured downbeat phase at quarter density must all agree.
// Existing supported learned meters are never changed by this fallback.
fn learned_subdivision_fallback(
    path: &[f64],
    peaks: &[f64],
    sample: &impl Fn(f64, usize) -> f64,
    duration: f64,
) -> Option<(Vec<f64>, f64, usize, f64)> {
    let (cycle, phase, correlation) = learned_hierarchy(path, sample, 8)?;
    if cycle != 8 || correlation < 0.85 || phase % 2 != 0 {
        return None;
    }
    // Insist on six heard bar accents. An odd subdivision at the start
    // would lose a pickup when halved; leave such cases to the old tracker.
    if path.iter().skip(phase).step_by(8)
        .filter(|&&t| t < duration && sample(t, 1) > 0.0).count() < 6
    {
        return None;
    }
    let mut pairs = 0;
    let mut stronger = 0;
    for pair in path.chunks_exact(2) {
        if pair[1] >= duration {
            continue;
        }
        let quarter = sample(pair[0], 0);
        let subdivision = sample(pair[1], 0);
        if quarter > 0.0 && subdivision > 0.0 {
            pairs += 1;
            if quarter - subdivision >= 1.0 {
                stronger += 1;
            }
        }
    }
    if pairs < 24 || stronger * 4 < pairs * 3 || pairs * 4 < (path.len() / 2) * 3 {
        return None;
    }
    // Every retained time was already present in the dense beat path. No
    // global tempo shift, invented attack, or score reference enters it.
    let half: Vec<_> = path.iter().step_by(2).copied().collect();
    let (meter, half_phase, half_correlation) = learned_hierarchy(&half, sample, 7)?;
    if meter != 4 || half_phase * 2 != phase || half_correlation < 0.85 {
        return None;
    }
    let support = half.iter().filter(|&&t| sample(t, 0) > 0.0).count() as f64
        / half.len() as f64;
    let mut gaps: Vec<_> = half.windows(2).map(|w| w[1] - w[0]).collect();
    gaps.sort_by(f64::total_cmp);
    let tempo = 60.0 / gaps[gaps.len() / 2];
    if support < 0.6 || beat_agreement(&half, peaks) < 0.55
        || !(30.0..=300.0).contains(&tempo)
    {
        return None;
    }
    Some((half, support, half_phase, half_correlation))
}

/// Learned beat and downbeat heads have different jobs. Compare octave
/// hypotheses by balanced peak agreement (a dense path must not win by count),
/// then infer the primitive repeating downbeat-strength pattern. In particular,
/// a weaker mid-bar accent is not automatically a second equally strong bar.
/// The existing detector remains the fallback for compound/ambiguous material.
pub(crate) fn learned_clock(
    logits: &[[f32; 2]],
    original: Option<&Grid>,
    duration: f64,
) -> Option<Grid> {
    if logits.len() < 400 || logits.iter().flatten().any(|x| !x.is_finite()) {
        return None;
    }
    if original.is_some_and(|g| g.bars.iter().any(|b| b.denominator != 4)) {
        return None;
    }
    let softplus = |v: f32| (v as f64).max(0.0) + (-(v as f64).abs()).exp().ln_1p();
    let mut beat: Vec<_> = logits.iter().map(|v| softplus(v[0])).collect();
    let mut sorted = beat.clone();
    sorted.sort_by(f64::total_cmp);
    let scale = sorted[sorted.len() * 95 / 100].max(0.1);
    for v in &mut beat {
        *v /= scale;
    }
    let (periods, clarity) = tempo_path(&beat, 50.0)?;
    if clarity < 0.2 {
        return None;
    }
    let peaks = learned_peaks(logits);
    if peaks.len() < 8 {
        return None;
    }
    let mut physical: Vec<_> = original
        .into_iter()
        .flat_map(|g| &g.bars)
        .flat_map(|b| &b.beats)
        .copied()
        .collect();
    physical.sort_by(f64::total_cmp);
    physical.dedup_by(|a, b| (*a - *b).abs() < 1e-6);
    let base = original.map(|g| 3000.0 / g.tempo).unwrap_or_else(|| {
        let mut p = periods.clone();
        p.sort_by(f64::total_cmp);
        p[p.len() / 2]
    });
    // Follow actual tempo changes in the original full-mix clock. Octave
    // selection changes the metrical interpretation, never acoustic seconds.
    let anchors: Vec<_> = (0..logits.len())
        .map(|i| {
            let t = i as f64 / 50.0;
            if physical.len() < 10 {
                return base;
            }
            let pos = physical.partition_point(|&v| v < t);
            let a = pos.saturating_sub(4).min(physical.len() - 2);
            let b = (pos + 4).min(physical.len() - 1);
            let mut gaps: Vec<_> = physical[a..=b]
                .windows(2)
                .map(|w| (w[1] - w[0]) * 50.0)
                .collect();
            gaps.sort_by(f64::total_cmp);
            gaps[gaps.len() / 2]
        })
        .collect();
    let sample = |at: f64, head: usize| {
        let i = ((at * 50.0).round() as usize).min(logits.len() - 1);
        logits[i.saturating_sub(2)..(i + 3).min(logits.len())]
            .iter()
            .map(|v| v[head] as f64)
            .fold(f64::NEG_INFINITY, f64::max)
    };
    let mut best: Option<(f64, Vec<f64>, f64)> = None;
    for octave in [0.5f64, 1.0, 2.0] {
        let bpm = 3000.0 / (base * octave);
        if !(30.0..=300.0).contains(&bpm) {
            continue;
        }
        let p: Vec<_> = periods
            .iter()
            .zip(&anchors)
            .map(|(&p, &a)| {
                let target = a * octave;
                let mut p = p;
                while p < target / 2f64.sqrt() {
                    p *= 2.0;
                }
                while p > target * 2f64.sqrt() {
                    p /= 2.0;
                }
                p
            })
            .collect();
        let Some(path) = beat_path(&beat, &p, 50.0, duration) else {
            continue;
        };
        let support =
            path.iter().filter(|&&t| sample(t, 0) > 0.0).count() as f64 / path.len() as f64;
        let log_support = path
            .iter()
            .map(|&t| {
                let x = sample(t, 0);
                -((-x).max(0.0) + (-x.abs()).exp().ln_1p())
            })
            .sum::<f64>()
            / path.len() as f64;
        let score = beat_agreement(&path, &peaks) + 0.01 * log_support - 0.02 * octave.log2().abs();
        if best.as_ref().is_none_or(|old| score > old.0) {
            best = Some((score, path, support));
        }
    }
    let (score, mut path, support) = best?;
    if score < 0.55 || support < 0.6 || path.len() < 16 {
        return None;
    }
    let hierarchy = learned_hierarchy(&path, &sample, 7)
        .filter(|&(n, _, _)| (2..=5).contains(&n));
    // Preserve every previously accepted learned meter. If the densest
    // beat path has no valid meter, try the narrow, corroborated 4/4
    // subdivision alternative before returning to the full-mix tracker.
    let (n, phase, correlation, support) = if let Some((n, phase, correlation)) = hierarchy {
        (n, phase, correlation, support)
    } else {
        let (slower, confidence, phase, correlation) =
            learned_subdivision_fallback(&path, &peaks, &sample, duration)?;
        path = slower;
        (4, phase, correlation, confidence)
    };
    // Keep sub-frame full-mix attack timing where the independent clocks
    // agree. This changes the score clock, never the retained note events.
    for i in 0..path.len() {
        let t = path[i];
        let pos = physical.partition_point(|&v| v < t);
        let close = physical
            .get(pos)
            .into_iter()
            .chain(pos.checked_sub(1).and_then(|p| physical.get(p)))
            .min_by(|a, b| (*a - t).abs().total_cmp(&(*b - t).abs()));
        if let Some(&close) = close {
            let interval = if i > 0 { t - path[i - 1] } else { base / 50.0 };
            if (close - t).abs() < 0.065f64.min(interval * 0.12) {
                path[i] = close;
            }
        }
    }
    if path.windows(2).any(|w| w[1] <= w[0]) {
        return None;
    }
    let mut gaps: Vec<_> = path.windows(2).map(|w| w[1] - w[0]).collect();
    gaps.sort_by(f64::total_cmp);
    let tempo = 60.0 / gaps[gaps.len() / 2];
    let tail = path
        .windows(2)
        .rev()
        .take(8)
        .map(|w| w[1] - w[0])
        .sum::<f64>()
        / 8.0;
    while (path.len() - 1) % n != phase || *path.last()? < duration {
        path.push(path.last()? + tail);
    }
    let mut bars = vec![];
    let mut start = 0;
    if phase > 0 {
        bars.push(Bar {
            numerator: n,
            denominator: 4,
            beats: path[..=phase].to_vec(),
        });
        start = phase;
    }
    while start + n < path.len() {
        bars.push(Bar {
            numerator: n,
            denominator: 4,
            beats: path[start..=start + n].to_vec(),
        });
        start += n;
    }
    Some(Grid {
        tempo,
        confidence: support.min(correlation),
        bars,
    })
}

#[cfg(test)]
mod learned_tests {
    use super::*;

    #[test]
    fn pulse_hypotheses_and_primitive_meter_are_selected_independently() {
        for (bpm, old_bpm, n, weak_upbeats) in [
            (80., 160., 4, false),
            (120., 60., 4, false),
            (90., 90., 3, false),
            (100., 100., 5, false),
            (120., 120., 4, true),
        ] {
            let duration = 40f64;
            let mut logits = vec![[-8f32; 2]; (duration * 50.) as usize];
            let mut at = 0.3f64;
            let mut index = 0;
            while at < duration {
                let center = (at * 50.).round() as isize;
                for d in -3isize..=3 {
                    let frame = center + d;
                    if frame < 0 || frame as usize >= logits.len() {
                        continue;
                    }
                    let level = 8. - 2. * (d * d) as f32;
                    logits[frame as usize][0] = (level
                        - if weak_upbeats && index % 2 == 1 {
                            6.5
                        } else {
                            0.
                        })
                    .max(-8.);
                    if index % n == 0 {
                        logits[frame as usize][1] = level.max(-8.);
                    } else if n == 4 && index % 4 == 2 {
                        logits[frame as usize][1] = (level - 5.).max(-8.);
                    }
                }
                at += 60. / bpm;
                index += 1;
            }
            let seconds = 60. / old_bpm;
            let bars = (0..((duration / seconds / 4.).ceil() as usize))
                .map(|bar| Bar {
                    numerator: 4,
                    denominator: 4,
                    beats: (0..=4)
                        .map(|b| 0.3 + (bar * 4 + b) as f64 * seconds)
                        .collect(),
                })
                .collect();
            let original = Grid {
                tempo: old_bpm,
                confidence: 0.9,
                bars,
            };
            let grid =
                learned_clock(&logits, Some(&original), duration).expect("clear learned hierarchy");
            assert!(
                (grid.tempo - bpm).abs() < 3.,
                "{bpm} from {old_bpm}: {}",
                grid.tempo
            );
            assert!(
                grid.bars
                    .iter()
                    .all(|b| b.numerator == n && b.denominator == 4),
                "{bpm} meter {n}"
            );
            assert!(*grid.bars.last().unwrap().beats.last().unwrap() >= duration);
        }
    }

    fn subdivision_fixture(bpm: f64, span: usize, weak: f32, mid: f32) -> (Grid, Vec<[f32; 2]>) {
        let duration = 40.0_f64;
        let mut logits = vec![[-8.0_f32; 2]; (duration * 50.0) as usize];
        let seconds = 60.0 / bpm;
        let mut at = 0.3_f64;
        let mut index = 0;
        while at < duration {
            let center = (at * 50.0).round() as isize;
            for d in -3isize..=3 {
                let frame = center + d;
                if frame < 0 || frame as usize >= logits.len() {
                    continue;
                }
                let level = 8.0 - 2.0 * (d * d) as f32;
                let beat_drop = if index % 2 == 0 { 0.0 } else { 8.0 - weak };
                logits[frame as usize][0] = (level - beat_drop).max(-8.0);
                if index % span == 0 {
                    logits[frame as usize][1] = level.max(-8.0);
                } else if index % span == span / 2 {
                    logits[frame as usize][1] = (level - (8.0 - mid)).max(-8.0);
                }
            }
            at += seconds;
            index += 1;
        }
        let bars = (0..((duration / seconds / 4.0).ceil() as usize))
            .map(|bar| Bar {
                numerator: 4,
                denominator: 4,
                beats: (0..=4).map(|b| 0.3 + (bar * 4 + b) as f64 * seconds).collect(),
            })
            .collect();
        (Grid { tempo: bpm, confidence: 0.9, bars }, logits)
    }

    #[test]
    fn independently_confirmed_eight_subdivisions_recover_four_quarters() {
        // The beat head positively fires at every eighth but favors every
        // other pulse. The independent downbeat head returns only every eight.
        let (original, logits) = subdivision_fixture(140.0, 8, 2.6, 1.8);
        let grid = learned_clock(&logits, Some(&original), 40.0)
            .expect("a supported four-quarter hierarchy remains after selecting subdivisions");
        assert!((grid.tempo - 70.0).abs() < 3.0, "{}", grid.tempo);
        assert!(grid.bars.iter().all(|b| b.numerator == 4 && b.denominator == 4));
        assert!((grid.bars[0].beats[0] - 0.3).abs() < 0.07);
        for (i, bar) in grid.bars.iter().enumerate() {
            assert!((bar.beats[0] - (0.3 + i as f64 * 8.0 * 60.0 / 140.0)).abs() < 0.07);
        }
        assert!(*grid.bars.last().unwrap().beats.last().unwrap() >= 40.0);
    }

    #[test]
    fn fast_quarters_and_equal_strength_unsupported_cycle_are_not_halved() {
        // A strong primitive 4/4 pattern at a genuinely fast quarter rate
        // must retain that rate, even with alternating beat head strengths.
        let (original, logits) = subdivision_fixture(160.0, 4, 2.6, 1.8);
        let grid = learned_clock(&logits, Some(&original), 40.0).unwrap();
        assert!((grid.tempo - 160.0).abs() < 3.0);
        assert!(grid.bars.iter().all(|b| b.numerator == 4 && b.denominator == 4));
        // The long bar is ambiguous when all eight beat heads are equally
        // strong. Do not reinterpret the unsupported meter by fiat.
        let (original, logits) = subdivision_fixture(140.0, 8, 8.0, 0.0);
        assert!(learned_clock(&logits, Some(&original), 40.0).is_none());
    }

    #[test]
    fn compound_meters_and_an_initial_odd_subdivision_are_not_reinterpreted() {
        for span in [6usize, 7] {
            let (_, logits) = subdivision_fixture(180.0, span, 2.6, 1.8);
            let eighth = 60.0 / 180.0;
            let original = Grid {
                tempo: 90.0,
                confidence: 0.9,
                bars: (0..24).map(|bar| Bar {
                    numerator: span,
                    denominator: 8,
                    beats: (0..=span).map(|b| 0.3 + (bar * span + b) as f64 * eighth).collect(),
                }).collect(),
            };
            // A real compound grid is still handled by the existing meter
            // tracker, not replaced by the quarter-only learned clock.
            assert!(learned_clock(&logits, Some(&original), 40.0).is_none());
            assert_eq!((original.tempo, original.confidence), (90.0, 0.9));
            assert_eq!(original.bars.len(), 24);
            assert!(original.bars.iter().all(|b| b.numerator == span && b.denominator == 8));

            // No forced 4/4 even when testing these periods without an
            // already recovered compound grid.
            let path: Vec<_> = (0..96).map(|i| i as f64 * eighth).collect();
            let sample = |t: f64, head: usize| {
                let index = (t / eighth).round() as usize;
                if head == 0 {
                    if index % 2 == 0 { 8.0 } else { 2.6 }
                } else if index % span == 0 { 8.0 } else { -8.0 }
            };
            assert!(learned_subdivision_fallback(&path, &path, &sample, 96.0 * eighth).is_none());
        }
        let step = 0.4;
        let path: Vec<_> = (0..96).map(|i| i as f64 * step).collect();
        let sample = |t: f64, head: usize| {
            let index = (t / step).round() as usize;
            if head == 0 {
                if index % 2 == 1 { 8.0 } else { 2.6 }
            } else if index % 8 == 1 { 8.0 } else { -8.0 }
        };
        let (cycle, phase, _) = learned_hierarchy(&path, &sample, 8).unwrap();
        assert_eq!((cycle, phase), (8, 1));
        // The first heard attack is a subdivision pickup. A simple
        // decimation would discard it, so keep the old clock instead.
        assert!(learned_subdivision_fallback(&path, &path, &sample, 96.0 * step).is_none());
    }

    #[test]
    fn short_paths_and_projected_unobserved_bars_cannot_supply_subdivision_evidence() {
        let step = 0.4;
        let sample = |t: f64, head: usize| {
            let index = (t / step).round() as usize;
            if head == 0 {
                if index % 2 == 0 { 8.0 } else { 2.6 }
            } else if index % 8 == 0 { 8.0 } else { -8.0 }
        };
        // Even a perfectly recurring synthetic hierarchy is not enough
        // until six independently heard bar accents have occurred.
        for count in [0, 1, 16, 31, 32, 40] {
            let path: Vec<_> = (0..count).map(|i| i as f64 * step).collect();
            assert!(learned_subdivision_fallback(&path, &path, &sample, count as f64 * step).is_none());
        }
        let projected: Vec<_> = (0..96).map(|i| i as f64 * step).collect();
        // Incomplete measured coverage followed by projected pulses must
        // not count as observed bar accents, nor panic on the short prefix.
        assert!(learned_subdivision_fallback(&projected, &projected, &sample, 40.0 * step).is_none());
    }

    #[test]
    fn stationary_or_nonfinite_heads_cannot_replace_a_clock() {
        assert!(learned_clock(&vec![[-8.; 2]; 2000], None, 40.).is_none());
        assert!(learned_clock(&vec![[f32::NAN; 2]; 2000], None, 40.).is_none());
    }

    #[test]
    fn a_learned_peak_cannot_confirm_two_proposed_beats() {
        assert!((beat_agreement(&[0.97, 1.01], &[1.0]) - 5.0 / 9.0).abs() < 1e-9);
    }

    #[test]
    fn recording_noise_is_not_an_intro_but_drums_and_quiet_pickups_are() {
        let original=Grid{tempo:120.,confidence:0.9,bars:(0..4).map(|b|Bar{
            numerator:4,denominator:4,beats:(0..=4).map(|q|(b*4+q) as f64*0.5).collect()
        }).collect()};
        let mut heads=vec![[-8.;2];401];
        for frame in (200..400).step_by(25) {heads[frame][0]=8.;}
        let mut grid=original.clone();
        trim_unobserved_prefix(&mut grid,&heads,Some(4.01));
        assert_eq!(grid.bars[0].beats[0],4.);
        let mut grid=original.clone();
        trim_unobserved_prefix(&mut grid,&heads,Some(0.2));
        assert_eq!(grid.bars[0].beats[0],0.);
        for frame in (0..200).step_by(25) {heads[frame][0]=8.;}
        let mut grid=original.clone();
        trim_unobserved_prefix(&mut grid,&heads,Some(4.01));
        assert_eq!(grid.bars[0].beats[0],0.);
    }
}

// A fast attack need not be a beat. For a locally regular sequence of
// attacks evaluate complete measures, jointly inferring subdivision, phase,
// quarter tempo and meter. With no reliable hierarchy prefer the general
// (irregular / missing-attack) tracker rather than guessing a downbeat.
#[derive(Clone, Copy)]
struct Pulse {
    at: f64,
    level: f64,
}

fn pulse_train(
    x: &[f64],
    body: &[f32],
    treble: &[f32],
    rate: f64,
    duration: f64,
) -> Option<Vec<Pulse>> {
    let mut pulses = Vec::new();
    let mut energy = 0.0;
    for i in 0..x.len() {
        if x[i] < 0.08 || (i > 0 && x[i] <= x[i - 1]) || (i + 1 < x.len() && x[i] < x[i + 1]) {
            continue;
        }
        let lo = i.saturating_sub(1);
        let hi = (i + 3).min(x.len());
        let peak = (lo..hi)
            .map(|t| body[t] as f64 + 1.6 * treble[t] as f64)
            .fold(0., f64::max);
        let d = x[i] - x[lo];
        let h = d + x[i] - x[(i + 1).min(x.len() - 1)];
        let offset = if h > 1e-8 && i > 0 {
            (d / h - 0.5).clamp(-0.5, 0.5)
        } else {
            0.0
        };
        pulses.push(Pulse {
            at: ((i as f64 + offset - 0.5) / rate).max(0.),
            level: peak,
        });
        energy += peak;
    }
    let n = pulses.len();
    if n < 8 || energy / (n as f64) < 0.001 {
        return None;
    }
    let mut gaps = pulses
        .windows(2)
        .map(|a| a[1].at - a[0].at)
        .collect::<Vec<_>>();
    let median = *gaps.select_nth_unstable_by((n - 1) / 2, f64::total_cmp).1;
    if !(0.05..=2.4).contains(&median) {
        return None;
    }
    // Beating partials can cause several small rises during one decay.
    // Collapse only declining peaks that fit *inside* a supported interval.
    // No pitch/attack event is removed from the note path.
    let rise = |p: Pulse| {
        let at = (p.at * rate).round() as usize;
        x[at.saturating_sub(1)..(at + 3).min(x.len())]
            .iter()
            .copied()
            .fold(0., f64::max)
    };
    let mut keep = 0;
    for i in 1..n {
        let dt = pulses[i].at - pulses[keep].at;
        if dt < (0.85 * median).min(0.30) && rise(pulses[i]) < 0.40 * rise(pulses[keep]) {
            let mut j = i + 1;
            while j < n && pulses[j].at - pulses[keep].at < 0.85 * median {
                j += 1;
            }
            if j < n
                && (pulses[j].at - pulses[keep].at - median).abs() < 0.12 * median
                && pulses[keep].level > pulses[i].level * 1.10
            {
                continue;
            }
        }
        keep += 1;
        pulses[keep] = pulses[i];
    }
    pulses.truncate(keep + 1);
    let n = pulses.len();
    if n < 8 {
        return None;
    }
    // Pre-screen locally, so a tempo change or a short syncopation does
    // not by itself imply a loss of pulse. Outliers are handled by the
    // irregular tracker. Never discard attacks to fit a hypothesis.
    let intervals = pulses
        .windows(2)
        .map(|a| a[1].at - a[0].at)
        .collect::<Vec<_>>();

    // Half-step displacements between otherwise regular pulses. Correct
    // the inferred grid only. Played notes retain the syncopation.
    for i in 2..n - 2 {
        let left = pulses[i - 1].at - pulses[i - 2].at;
        let right = pulses[i + 2].at - pulses[i + 1].at;
        let mean = (left + right) * 0.5;
        let mid = (pulses[i - 1].at + pulses[i + 1].at) * 0.5;
        if (left - right).abs() < 0.18 * mean
            && ((mid - pulses[i - 1].at) / mean - 1.0).abs() < 0.15
            && (((mid - pulses[i].at) / mean).abs() - 0.5).abs() < 0.18
        {
            pulses[i].at = mid;
        }
    }

    let smooth = pulses
        .windows(3)
        .filter(|w| {
            let gap = w[1].at - w[0].at;
            (w[2].at - w[1].at - gap).abs() <= 0.022_f64.max(0.1 * gap)
        })
        .count();
    if smooth * 2 < n - 2 {
        return None;
    }

    // Robust relative dynamic range. A single loud peak should not mask
    // quieter downbeats or level differences between regular subdivisions.
    let mut level = gaps;
    level.clear();
    for p in &pulses {
        level.push(p.level)
    }
    level.sort_by(f64::total_cmp);
    let bottom = level[n / 10];
    let top = level[n - 1 - n / 40];
    for p in &mut pulses {
        p.level = if top < bottom * 1.23 {
            0.0
        } else {
            ((p.level - bottom) / (0.75 * (top - bottom))).clamp(0., 1.)
        };
    }
    // Close the last subdivision from the recent *played* pulse, even
    // when the final note is muted. A file's right edge may be arbitrarily
    // far away. If the sound really sustains, let beat_path cover the tail.
    let mut recent = intervals[intervals.len().saturating_sub(5)..].to_vec();
    recent.sort_by(f64::total_cmp);
    let period = recent[recent.len() / 2];
    let predicted = pulses[n - 1].at + period;
    if duration > predicted + 0.6 * period {
        return None;
    }
    pulses.push(Pulse {
        at: if (predicted - duration).abs() < 1. / rate {
            duration
        } else {
            predicted
        },
        level: 0.,
    });
    Some(pulses)
}

// A compressed picked figure may have almost no dynamic contrast. Test for
// a recurring pattern of spectral brightness, using the first difference
// to full-band RMS ratio as a cheap centroid proxy. Accept a bar only if a
// darker initial note returns for at least four cycles on a regular lattice.
// Otherwise defer to the adaptive tracker; a fast attack rate alone is
// insufficient evidence for a short quarter.
fn repeating_figure(pulses: &[Pulse], body: &[f32], treble: &[f32], rate: f64) -> Option<Grid> {
    let count = pulses.len() - 1;
    let step = (pulses[count].at - pulses[0].at) / count as f64;
    if count < 12
        || pulses
            .windows(2)
            .any(|pair| (pair[1].at - pair[0].at - step).abs() > (step * 0.12).max(1.5 / rate))
    {
        return None;
    }
    let mut colour = Vec::with_capacity(count);
    for p in &pulses[..count] {
        let lo = (p.at * rate).round() as usize;
        let hi = (lo + (step.min(0.12) * rate).ceil() as usize).min(body.len());
        if lo >= hi {
            return None;
        }
        let energy = |a: &[f32]| a[lo..hi].iter().map(|&x| (x as f64).powi(2)).sum::<f64>();
        colour.push((energy(treble) / energy(body).max(1e-10)).sqrt());
    }
    let mean = colour.iter().sum::<f64>() / count as f64;
    let power = colour.iter().map(|v| (v - mean).powi(2)).sum::<f64>();
    if power < 0.01 * count as f64 * mean.powi(2) || mean < 0.01 {
        return None;
    }
    let mut best = None;
    let mut score = 0.0;
    for n in [4, 3, 5, 2] {
        for div in 1..=4 {
            let span = n * div;
            let tempo = 60.0 / (step * div as f64);
            // A recording can end inside an otherwise well-supported figure.
            // Its sample count supplies no evidence for a different meter or
            // tempo octave. Score the observed repetitions, including a tail.
            if count < 4 * span || !(40.0..=240.0).contains(&tempo) {
                continue;
            }
            // Test bar phase independently of pulse regularity. An initial
            // treble pickup is not evidence against a later recurring bass
            // accent. Each candidate phase needs four observed returns.
            let (phase, bass) = (0..span)
                .step_by(div)
                .map(|phase| {
                    let returns = (count - phase).div_ceil(span);
                    (
                        phase,
                        colour[phase..].iter().step_by(span).sum::<f64>() / returns as f64,
                    )
                })
                .min_by(|a, b| a.1.total_cmp(&b.1))?;
            if bass >= mean * 0.90 {
                continue;
            }
            let loss = colour
                .iter()
                .zip(&colour[span..])
                .map(|(a, b)| (a - b).powi(2))
                .sum::<f64>();
            let repeat = 1.0 - loss * count as f64 / (2. * power * (count - span) as f64);
            if repeat < 0.80 {
                continue;
            }
            let value = repeat
                - 0.08 * (tempo / 110.).log2().powi(2)
                - 0.005 * span as f64
                - if n == 4 { 0. } else { 0.04 };
            if value > score {
                score = value;
                best = Some((n, div, tempo, phase));
            }
        }
    }
    let (n, div, tempo, phase) = best?;
    let mut bars = Vec::new();
    if phase > 0 {
        bars.push(Bar {
            numerator: n,
            denominator: 4,
            beats: (0..=phase / div).map(|j| pulses[j * div].at).collect(),
        });
    }
    bars.extend((phase..count).step_by(n * div).map(|i| Bar {
        numerator: n,
        denominator: 4,
        // Only the final clock boundary may lie beyond observed attacks.
        // Continue the established period there; never stretch the last
        // beat to the file edge or manufacture a note/rest to fill it.
        beats: (0..=n)
            .map(|j| {
                let at = i + j * div;
                pulses.get(at).map_or_else(
                    || pulses[count].at + (at - count) as f64 * step,
                    |p| p.at,
                )
            })
            .collect(),
    }));
    Some(Grid {
        tempo,
        confidence: score * 0.8,
        bars,
    })
}

#[derive(Clone, Copy)]
struct Grouping {
    n: usize,
    d: usize,
    div: usize,
    span: usize,
}
impl Grouping {
    // A partial measure can contain a fractional final attack interval.
    fn units(self, count: usize) -> Option<usize> {
        let n = count * self.d / (4 * self.div);
        ((n * 4 * self.div).div_ceil(self.d) == count).then_some(n)
    }
    fn bar(self, pulses: &[Pulse], start: usize, units: usize) -> Bar {
        let step = (4 * self.div) as f64 / self.d as f64;
        let beats = (0..=units)
            .map(|j| {
                let t = j as f64 * step;
                let p = start + t.floor() as usize;
                if t.fract() == 0. {
                    pulses[p].at
                } else if j == units {
                    pulses[p + 1].at
                } else {
                    (pulses[p].at + pulses[p + 1].at) * 0.5
                }
            })
            .collect();
        Bar {
            numerator: self.n,
            denominator: self.d,
            beats,
        }
    }
    fn expected(self, slot: usize, variant: usize) -> f64 {
        if slot == 0 {
            return 1.0;
        }
        let beat = slot * self.d;
        if beat % (4 * self.div) != 0 {
            return 0.;
        }
        let unit = beat / (4 * self.div);
        if self.d == 4 {
            return if self.div == 1 { 0.0 } else { 0.48 };
        }
        let group = if self.n == 7 {
            [[2, 4], [3, 5], [2, 5], [3, 6]][variant].contains(&unit)
        } else {
            unit % 3 == 0
        };
        if group {
            0.48
        } else if self.div > 2 {
            0.13
        } else {
            0.0
        }
    }
}
fn train_grid(pulses: &[Pulse], rate: f64) -> Option<Grid> {
    const METERS: [(usize, usize); 8] = [
        (2, 4),
        (3, 4),
        (4, 4),
        (5, 4),
        (6, 8),
        (7, 8),
        (9, 8),
        (12, 8),
    ];
    let mut choices = vec![];
    for (n, d) in METERS {
        for div in [1, 2, 3, 4, 6, 8] {
            // The tick lattice can have a beat between attacks, including
            // an odd grouping that ends halfway through a subdivision.
            if d == 8 && div == 1 && n == 6 {
                // Three equally spaced quarter attacks have no evidence
                // of the two dotted-quarter groups. Prefer simple triple.
                continue;
            }
            choices.push(Grouping {
                n,
                d,
                div,
                span: (n * 4 * div).div_ceil(d),
            });
        }
    }
    let count = pulses.len() - 1;
    let states = choices.len();
    // Most subdivision targets are zero. Cache their common squared
    // residual in a prefix sum, and score only nonzero template accents.
    let mut energy = Vec::with_capacity(count + 1);
    energy.push(0.);
    for (i, p) in pulses[..count].iter().enumerate() {
        energy.push(energy[i] + p.level.powi(2));
    }
    let templates: Vec<Vec<Vec<(usize, f64)>>> = choices
        .iter()
        .map(|m| {
            (0..if m.n == 7 { 4 } else { 1 })
                .map(|variant| {
                    (1..m.span)
                        .filter_map(|slot| {
                            let target = m.expected(slot, variant);
                            (target != 0.).then_some((slot, target))
                        })
                        .collect()
                })
                .collect()
        })
        .collect();
    // Costs need only the maximal next bar. The compact predecessor
    // table keeps reconstruction memory linear in detected onsets.
    let ring = choices.iter().map(|m| m.span).max()? + 1;
    let mut best = vec![f64::INFINITY; ring * states];
    let mut links = vec![u8::MAX; (count + 1) * states];
    let mut global = vec![(f64::INFINITY, 0); count + 1];
    for start in 0..count {
        for (j, &m) in choices.iter().enumerate() {
            let end = start + m.span;
            if end > count {
                continue;
            }
            let gaps = &pulses[start..=end];
            let slots = (4 * m.n * m.div) as f64 / m.d as f64;
            let spacing = (pulses[end].at - pulses[start].at) / slots;
            let bpm = 60.0 / (spacing * m.div as f64);
            if !(29.0..=245.0).contains(&bpm) {
                continue;
            }
            let mut cost = best[(start % ring) * states + j];
            let mut prev = j;
            let (base, leader) = global[start];
            let change = if choices[leader].n == m.n && choices[leader].d == m.d {
                0.27
            } else {
                0.95
            };
            // Switching division is cheap when the player changes
            // picking speed over the same underlying quarter. Discourage
            // a spurious tempo octave at a meter or texture change.
            let transition = |old: Grouping| {
                let secs = pulses[start].at - pulses[start - old.span].at;
                let previous = 240. * old.n as f64 / (old.d as f64 * secs);
                let jump = (bpm / previous).log2().abs();
                (jump - 0.22).clamp(0., 1.) * 0.80
            };
            if cost.is_finite() {
                cost += transition(m);
            }
            if base + change < cost {
                let switched = base + change + transition(choices[leader]);
                if switched < cost {
                    prev = leader;
                    cost = switched;
                }
            }
            let first = start as f64 * 0.05 + if start == 0 { 0.0 } else { 0.28 };
            if start < m.span && m.units(start).is_some() && first < cost {
                cost = first;
                prev = usize::MAX;
            }
            if !cost.is_finite() {
                continue;
            }
            let jitter = (1.3 / rate).max(spacing * 0.09);
            let mut time_loss = 0.0;
            for (slot, pair) in gaps.windows(2).enumerate() {
                let expected = (slots - slot as f64).min(1.) * spacing;
                let diff = ((pair[1].at - pair[0].at - expected).abs() - jitter).max(0.0);
                time_loss += (diff / spacing).powi(2).min(1.0);
            }
            let common = energy[end] - energy[start + 1] + 1.5 * (gaps[0].level - 1.).powi(2);
            let mut pattern = f64::INFINITY;
            for template in &templates[j] {
                let mut loss = common;
                for &(slot, target) in template {
                    loss += target * (target - 2. * gaps[slot].level);
                }
                pattern = pattern.min(loss);
            }
            let prior = 0.008 * (bpm / 115.0).log2().powi(2)
                + if m.d == 8 && m.div % 2 != 0 {
                    0.009
                } else if m.d == 4 && m.div == 3 {
                    0.003
                } else if m.div > 4 {
                    0.02
                } else {
                    0.0
                };
            cost += pattern + time_loss * 1.5 + prior * m.span as f64;
            if cost < best[(end % ring) * states + j] {
                best[(end % ring) * states + j] = cost;
                links[end * states + j] = prev as u8;
                if cost < global[end].0 {
                    global[end] = (cost, j);
                }
            }
        }
        best[(start % ring) * states..(start % ring + 1) * states].fill(f64::INFINITY);
    }
    let (score, mut state) = global[count];
    let quality = score / count as f64;
    if quality > 0.08 {
        return None;
    }
    let mut bars = vec![];
    let mut end = count;
    let mut quarters = 0.0;
    while end > 0 {
        let m = choices[state];
        let link = links[end * states + state];
        let start = end - m.span;
        quarters += (4 * m.n) as f64 / m.d as f64;
        bars.push(m.bar(pulses, start, m.n));
        if link == u8::MAX {
            if start > 0 {
                let pickup = m.units(start)?;
                quarters += (4 * pickup) as f64 / m.d as f64;
                bars.push(m.bar(pulses, 0, pickup));
            }
            break;
        }
        state = link as usize;
        end = start;
    }
    if bars.len() < 3 {
        return None;
    }
    bars.reverse();
    Some(Grid {
        tempo: 60.0 * quarters / (pulses[count].at - pulses[0].at),
        confidence: (1.0 - quality * 6.0).clamp(0.1, 1.0),
        bars,
    })
}

// Estimate the floor from overlapping short, stationary regions. In a
// recording with long decays a global low percentile can be *below* the
// noise on an edit or an MP3 tail. Conversely the floor at one edge is
// not evidence against quiet notes elsewhere. Limit each estimate to
// its supporting frames, and never rewrite the input to the onset tracker.
fn musical_activity(body: &[f32], treble: &[f32], step: f64) -> Vec<bool> {
    let level = |i: usize| body[i].max(treble[i]);
    let mut active: Vec<_> = (0..body.len()).map(|i| level(i) > 1.0 / 32768.0).collect();
    let window = (0.19 / step).round().clamp(6., 32.) as usize;
    if body.len() < window {
        return active;
    }
    // Estimate a typical attack from local maxima. A clipped sample or
    // a long rest should not set the gate for the entire recording.
    let mut peaks: Vec<_> = body
        .chunks(window)
        .zip(treble.chunks(window))
        .map(|(b, t)| b.iter().chain(t).copied().fold(0., f32::max))
        .filter(|&p| p > 0.)
        .collect();
    if peaks.len() < 4 {
        return active;
    }
    let index = 19 * peaks.len() / 20;
    let ceiling = *peaks.select_nth_unstable_by(index, f32::total_cmp).1 / 16.;
    let mut values = [0f32; 32];
    let last = body.len() - window;
    for start in (0..last).step_by(window / 6).chain([last]) {
        for (i, value) in values[..window].iter_mut().enumerate() {
            *value = level(start + i);
        }
        let values = &mut values[..window];
        values.sort_unstable_by(f32::total_cmp);
        let floor = values[window / 2];
        if floor == 0. || floor > ceiling || values[window * 4 / 5] > 1.5 * values[window / 5] {
            continue;
        }
        // A weak low-frequency decay can be quieter than the adjacent
        // hiss. Check spectral colour too, including at shared edges.
        values.copy_from_slice(&treble[start..start + window]);
        let high = *values.select_nth_unstable_by(window / 2, f32::total_cmp).1;
        // A stationary, dark event may be a quiet low string, especially
        // in a pickup. Require broadband energy when both envelopes exist.
        if high > 0. && high < 0.5 * floor {
            continue;
        }
        for i in start..start + window {
            if level(i) <= floor * 1.7 && (treble[i] - high).abs() <= floor * 0.6 {
                active[i] = false;
            }
        }
    }
    active
}

#[cfg_attr(not(test), allow(dead_code))]
pub(crate) fn track(body: &[f32], treble: &[f32], step: f64, duration: f64) -> Option<Grid> {
    track_with_cues(body, treble, step, duration, &[])
}

pub(crate) fn track_with_cues(
    body: &[f32],
    treble: &[f32],
    step: f64,
    duration: f64,
    cues: &[(f64, f64)],
) -> Option<Grid> {
    if body.len() != treble.len()
        || !step.is_finite()
        || step <= 0.0
        || !duration.is_finite()
        || duration < 2.5
    {
        return None;
    }
    let activity = musical_activity(body, treble, step);
    let audible = |i: usize| activity[i];
    let start = (0..body.len()).find(|&i| audible(i))?;
    let end = (0..body.len()).rfind(|&i| audible(i))? + 1;
    let offset = start as f64 * step;
    let active = if end == body.len() {
        duration
    } else {
        end as f64 * step
    };
    let spans: Vec<_> = (start..=end)
        .filter(|&i| i == end || audible(i))
        .scan(start, |last, i| {
            let result = (*last, i);
            *last = i;
            Some(result)
        })
        .filter(|&(a, b)| ((b - a) as f64 * step) > 1.0)
        .collect();
    let mut grid = if spans.is_empty() {
        None
    } else {
        bridge_rests(&spans, start, end, |a, b| {
            if (b - a) as f64 * step < 3. {
                return None;
            }
            let right = if b == end { active } else { b as f64 * step };
            track_active(
                &body[a..b],
                &treble[a..b],
                step,
                right - a as f64 * step,
                cues,
                a as f64 * step,
            )
            .map(|g| (g, (a - start) as f64 * step))
        })
    }
    .or_else(|| {
        track_active(
            &body[start..end],
            &treble[start..end],
            step,
            active - offset,
            cues,
            offset,
        )
    })?;
    for bar in &mut grid.bars {
        for t in &mut bar.beats {
            *t += offset;
        }
    }
    // RMS hops quantize onset and release independently. Retain a known
    // recording edge within that uncertainty (also avoids overshooting an
    // exactly cut loop), never treat a long digital pad as a musical cue.
    let first = grid.bars.first()?.beats[0];
    let (last, before) = grid.bars.last_mut()?.beats.split_last_mut()?;
    if (*last - duration).abs() <= 2.0 * step && duration > *before.last()? {
        grid.tempo *= (*last - first) / (duration - first);
        *last = duration;
    }
    Some(grid)
}

// Across an actual break, require independently recovered meters, local
// tempi and phases to agree. Insert only complete measures of rest. If
// they disagree the continuous tracker is safer (e.g. a fermata).
fn bridge_rests(
    spans: &[(usize, usize)],
    mut from: usize,
    end: usize,
    analyze: impl Fn(usize, usize) -> Option<(Grid, f64)>,
) -> Option<Grid> {
    let mut bars: Vec<Bar> = Vec::new();
    let mut confidence: f64 = 1.;
    for (to, next) in spans.iter().map(|&(a, b)| (a + 1, b)).chain([(end, end)]) {
        let (mut part, offset) = analyze(from, to)?;
        from = next;
        if part.confidence < 0.5 {
            return None;
        }
        confidence = confidence.min(part.confidence);
        for bar in &mut part.bars {
            for beat in &mut bar.beats {
                *beat += offset;
            }
        }
        if let Some(left) = bars.last() {
            let right = part.bars.first()?;
            let n = left.numerator;
            let d = left.denominator;
            if n != right.numerator || d != right.denominator || right.beats.len() != n + 1 {
                return None;
            }
            let a = *left.beats.last()?;
            let b = right.beats[0];
            let width = a - left.beats[0];
            if width <= 0. || ((right.beats[n] - b) / width - 1.).abs() > 0.06 {
                return None;
            }
            let count = ((b - a) / width).round();
            if count < 1. || count > 128. || (b - a - count * width).abs() > 0.10 {
                return None;
            }
            let beat = (b - a) / (count * n as f64);
            for k in 0..count as usize {
                bars.push(Bar {
                    numerator: n,
                    denominator: d,
                    beats: (0..=n).map(|j| a + (k * n + j) as f64 * beat).collect(),
                });
            }
        }
        bars.extend(part.bars);
    }
    let quarters = bars
        .iter()
        .map(|bar| 4. * (bar.beats.len() - 1) as f64 / bar.denominator as f64)
        .sum::<f64>();
    let duration = bars.last()?.beats.last()? - bars.first()?.beats[0];
    Some(Grid {
        tempo: 60. * quarters / duration,
        confidence,
        bars,
    })
}

fn track_active(
    body: &[f32],
    treble: &[f32],
    step: f64,
    duration: f64,
    cues: &[(f64, f64)],
    offset: f64,
) -> Option<Grid> {
    if body.len() < 5 || duration <= 0. {
        return None;
    }
    let rate = step.recip();
    let x = onset_strength(body, treble, rate);
    if let Some(pulses) = pulse_train(&x, body, treble, rate, duration) {
        let accented = pulses.iter().any(|p| p.level > 0.);
        let grid = if accented {
            train_grid(&pulses, rate)
        } else {
            None
        };
        if grid.as_ref().is_none_or(|g| g.confidence < 0.90) {
            if let Some(colour) = repeating_figure(&pulses, body, treble, rate) {
                return Some(colour);
            }
        }
        if grid.is_some() {
            return grid;
        }
    }
    let local = tempo_path(&x, rate);
    let clarity = local.as_ref().map_or(0.0, |p| p.1);
    let stable = if clarity < 0.62 || treble.iter().any(|&v| v > 0.) {
        coherent_period(&x, rate)
    } else {
        None
    };
    // Bass, drum and chroma-change cues can support an existing attack
    // but cannot introduce a new beat on their own.
    let mut emphasis = x.clone();
    for &(time, vote) in cues {
        if time < offset || time >= offset + duration {
            continue;
        }
        let at = ((time - offset) * rate).round() as usize;
        for i in at.saturating_sub(2)..(at + 4).min(emphasis.len()) {
            emphasis[i] *= 1. + 0.30 * vote;
        }
    }
    if let Some(pulse) = stable {
        if let Some(grid) = phrase_meter(&emphasis, body, treble, pulse.frames, rate, duration) {
            return Some(grid);
        }
    }
    let stable = stable.filter(|p| p.unanimous && clarity < 0.62);
    let (beats, confidence) = if let Some(pulse) = stable {
        (
            coherent_beats(&x, pulse.frames, rate, duration)?,
            pulse.confidence,
        )
    } else {
        let (period, confidence) = local?;
        (beat_path(&x, &period, rate, duration)?, confidence)
    };
    let uncertainty = if stable.is_some() {
        // Periodicity alone is not evidence for a new meter. Require
        // coherent accent changes even in synchronous bass/percussion.
        ((0.70 - clarity) * 2.).clamp(0.65, 1.0)
    } else {
        ((0.70 - clarity) * 2.0).clamp(0.0, 0.35)
    };
    let bars = bar_path(&emphasis, &beats, rate, uncertainty);
    let quarters = bars
        .iter()
        .map(|bar| (bar.beats.len() - 1) as f64 * 4.0 / bar.denominator as f64)
        .sum::<f64>();
    let seconds = bars.last()?.beats.last()? - bars.first()?.beats.first()?;
    let tempo = 60.0 * quarters / seconds;
    if !(30.0..=300.0).contains(&tempo) {
        return None;
    }
    Some(Grid {
        tempo,
        confidence,
        bars,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const STEP: f64 = 256.0 / 16_000.0;

    fn analyze(env: &[f32], duration: f64) -> Grid {
        let grid = track(env, &vec![0.; env.len()], STEP, duration).expect("measurable pulse");
        assert!(grid.confidence > 0.0 && grid.confidence <= 1.0);
        let mut last = grid.bars[0].beats[0];
        for (i, bar) in grid.bars.iter().enumerate() {
            assert!(bar.beats.len() >= 2);
            if i > 0 {
                assert_eq!(bar.beats.len(), bar.numerator + 1);
            }
            assert!((last - bar.beats[0]).abs() < 1e-8);
            assert!(bar.beats.windows(2).all(|pair| pair[1] > pair[0]));
            last = *bar.beats.last().unwrap();
        }
        assert!(last + 1e-8 >= duration);
        grid
    }

    fn pulses(bpm: f64, n: usize, d: usize, bars: usize, delay: f64) -> Grid {
        let speed = bpm * d as f64 / 240.0;
        let duration = (n * bars) as f64 / speed + delay;
        let env: Vec<f32> = (0..(duration / STEP) as usize)
            .map(|i| {
                let phase = (i as f64 * STEP - delay) * speed;
                if phase < 0.0 {
                    return 0.0;
                }
                let index = phase as usize % n;
                let level = if index == 0 {
                    0.5
                } else if d == 8 {
                    if index % 3 == 0 {
                        0.32
                    } else {
                        0.14
                    }
                } else {
                    0.25
                };
                (level * (-phase.fract() * 12.0).exp()) as f32
            })
            .collect();
        analyze(&env, duration)
    }

    #[test]
    fn a_strong_pickup_does_not_force_the_first_attack_to_be_a_downbeat() {
        let rate = 100.0;
        for meter in [3, 4, 5] {
            let count = 1 + meter * 12;
            let beats: Vec<_> = (0..=count).map(|i| i as f64 * 0.5).collect();
            let mut x = vec![0.0; (count + 1) * 50];
            for beat in 0..count {
                x[beat * 50] = if beat == 0 {
                    1.0
                } else if (beat - 1) % meter == 0 {
                    0.8
                } else {
                    0.3
                };
            }
            let bars = bar_path(&x, &beats, rate, 0.8);
            assert_eq!(bars[0].beats.len(), 2, "missing pickup in {meter}/4");
            for (i, bar) in bars.iter().skip(1).enumerate() {
                assert_eq!((bar.numerator, bar.denominator), (meter, 4));
                assert!((bar.beats[0] - (1 + i * meter) as f64 * 0.5).abs() < 0.02);
            }
        }
    }

    #[test]
    fn a_pickup_does_not_outvote_the_repeated_pulse_phase() {
        let rate = 100.0;
        let period = 50.0;
        for lead in [10, 43, 137] {
            let mut x = vec![0.0; lead + 48 * 50];
            // A softer offbeat starts the recording. The subsequent stronger
            // attacks establish the other half of the pulse throughout it.
            for beat in 0..48 {
                x[lead + beat * 50] = 0.4;
                x[lead + beat * 50 + 25] = 0.7;
            }
            let duration = x.len() as f64 / rate;
            let beats = coherent_beats(&x, period, rate, duration).unwrap();
            for &time in beats.iter().skip(1).take(beats.len() - 2) {
                let position = (time * rate - lead as f64 - 25.0) / period;
                assert!(
                    (position - position.round()).abs() < 0.06,
                    "first attack biased the pulse: lead={lead}, beat={time}"
                );
            }
        }
    }

    #[test]
    fn absolute_downbeats_do_not_drift_on_long_fractional_or_delayed_recordings() {
        for (bpm, n, count, start) in [
            (120.0, 3, 8, 0.0),
            (119.6, 4, 90, 0.0),
            (120.0, 4, 8, 0.43),
            (145.2, 4, 24, 1.639),
        ] {
            let grid = pulses(bpm, n, 4, count, start);
            assert_eq!(grid.bars.len(), count);
            assert!((grid.tempo - bpm).abs() < 0.1);
            for (i, bar) in grid.bars.iter().enumerate() {
                assert_eq!((bar.numerator, bar.denominator), (n, 4));
                let position = start + (i * n) as f64 * 60.0 / bpm;
                assert!((bar.beats[0] - position).abs() < 0.04);
            }
        }
    }

    #[test]
    fn accented_quarter_and_eighth_groupings_preserve_their_unit() {
        for (n, d, bpm, bars) in [
            (2, 4, 133.0, 14),
            (3, 4, 120.0, 8),
            (4, 4, 98.0, 8),
            (5, 4, 115.0, 12),
            (6, 8, 115.0, 12),
            (7, 8, 115.0, 12),
            (9, 8, 115.0, 12),
            (12, 8, 115.0, 12),
            (6, 8, 92.0, 12),
            (7, 8, 92.0, 12),
            (12, 8, 92.0, 12),
        ] {
            let grid = pulses(bpm, n, d, bars, 0.0);
            assert_eq!(grid.bars.len(), bars, "{n}/{d} @ {bpm}");
            assert!((grid.tempo - bpm).abs() < 0.3);
            for bar in grid.bars {
                assert_eq!((bar.numerator, bar.denominator), (n, d), "{n}/{d} @ {bpm}");
                assert_eq!(bar.beats.len(), n + 1);
            }
        }
    }

    #[test]
    fn pickup_and_changing_tempo_and_meter_share_one_contiguous_grid() {
        for (m1, m2, bpm1, bpm2, pickup) in [
            (3, 3, 110.0, 110.0, 1),
            (4, 4, 110.0, 110.0, 2),
            (4, 3, 90.0, 135.0, 0),
            (3, 4, 135.0, 90.0, 0),
            (4, 4, 100.0, 130.0, 0),
            (4, 4, 120.0, 90.0, 0),
        ] {
            let mut t = 0.0;
            let mut attacks = vec![];
            let mut reference = vec![];
            for (n, bpm, bars) in [(pickup, bpm1, 1), (m1, bpm1, 8), (m2, bpm2, 8)] {
                if n == 0 {
                    continue;
                }
                for _ in 0..bars {
                    reference.push((n, t));
                    for i in 0..n {
                        attacks.push((t, if i == 0 && n > pickup { 0.7 } else { 0.2 }));
                        t += 60.0 / bpm;
                    }
                }
            }
            let mut env = vec![0.; (t / STEP) as usize];
            for (at, gain) in attacks {
                for k in 0..12 {
                    env[(at / STEP) as usize + k] = gain * (-(k as f32) / 4.0).exp();
                }
            }
            let grid = analyze(&env, t);
            assert_eq!(grid.bars.len(), reference.len(), "{bpm1} -> {bpm2}");
            for (bar, (n, at)) in grid.bars.iter().zip(reference) {
                assert_eq!(bar.beats.len(), n + 1);
                assert!(
                    (at - bar.beats[0]).abs() < 0.07,
                    "{at} vs {} @ {bpm1} -> {bpm2}",
                    bar.beats[0]
                );
            }
            let mut out = String::new();
            grid.append_json(&mut out);
            assert_eq!(out.contains("\"pickup\":true"), pickup > 0);
        }
    }

    #[test]
    fn repeating_brightness_resolves_compressed_arpeggios() {
        let gap = 20;
        for n in [3, 4, 5] {
            let size = n * 2 * gap * 10;
            let mut body = vec![0.; size];
            let mut treble = vec![0.; size];
            for t in (0..size).step_by(gap) {
                let phase = t / gap % (2 * n);
                body[t] = 0.5;
                treble[t] = if phase == 0 {
                    0.04
                } else if phase == n {
                    0.1
                } else {
                    0.07
                };
            }
            let grid = track(&body, &treble, STEP, size as f64 * STEP).unwrap();
            assert_eq!(grid.bars.len(), 10);
            assert!(grid.bars.iter().all(|b| b.numerator == n));
            assert!((grid.tempo - 30. / (gap as f64 * STEP)).abs() < 0.2);
        }
    }

    #[test]
    fn cutting_a_repeating_figure_between_barlines_keeps_its_pulse_and_meter() {
        let gap = 20;
        for n in [3, 4, 5] {
            let span = n * 2;
            for extra in 0..span {
                let count = 6 * span + extra;
                let size = count * gap;
                let mut body = vec![0.; size];
                let mut treble = vec![0.; size];
                let mut pulses = Vec::new();
                for j in 0..count {
                    let phase = j % span;
                    body[j * gap] = 0.5;
                    treble[j * gap] = if phase == 0 { 0.04 } else if phase == n { 0.1 } else { 0.07 };
                    pulses.push(Pulse { at: (j * gap) as f64 * STEP, level: 0. });
                }
                pulses.push(Pulse { at: size as f64 * STEP, level: 0. });
                let grid = repeating_figure(&pulses, &body, &treble, STEP.recip())
                    .expect("a partial last measure must not veto the observed figure");
                assert!((grid.tempo - 30. / (gap as f64 * STEP)).abs() < 0.2);
                assert_eq!(grid.bars.len(), count.div_ceil(span));
                for (i, bar) in grid.bars.iter().enumerate() {
                    assert_eq!((bar.numerator, bar.denominator), (n, 4));
                    for (j, &beat) in bar.beats.iter().enumerate() {
                        assert!((beat - (i * span + j * 2) as f64 * gap as f64 * STEP).abs() < 1e-8);
                    }
                }
            }
        }
    }

    #[test]
    fn repeating_colour_locates_downbeats_after_a_pickup() {
        let gap = 20;
        for n in [3, 4, 5] {
            let span = n * 2;
            for pickup in 1..n {
                let lead = pickup * 2;
                let count = 8 * span + lead;
                let size = count * gap;
                let mut body = vec![0.; size];
                let mut treble = vec![0.; size];
                let mut pulses = Vec::new();
                for j in 0..count {
                    let phase = (j + span - lead) % span;
                    body[j * gap] = 0.5;
                    treble[j * gap] = if phase == 0 { 0.04 } else if phase == n { 0.1 } else { 0.07 };
                    pulses.push(Pulse { at: (j * gap) as f64 * STEP, level: 0. });
                }
                pulses.push(Pulse { at: size as f64 * STEP, level: 0. });
                let grid = repeating_figure(&pulses, &body, &treble, STEP.recip())
                    .expect("repeated register accents support a phase independent of the first attack");
                assert!((grid.tempo - 30. / (gap as f64 * STEP)).abs() < 0.2);
                assert_eq!(grid.bars[0].beats.len(), pickup + 1);
                assert_eq!(grid.bars[0].numerator, n);
                for (i, bar) in grid.bars[1..].iter().enumerate() {
                    assert_eq!((bar.numerator, bar.denominator), (n, 4));
                    assert!((bar.beats[0] - ((lead + i * span) * gap) as f64 * STEP).abs() < 1e-8);
                }
            }
        }
    }

    #[test]
    fn eighth_units_can_fall_between_attacks() {
        let m = Grouping {
            n: 7,
            d: 8,
            div: 1,
            span: 4,
        };
        let events = [0., 0.5, 1., 1.5, 1.75].map(|at| Pulse { at, level: 0.5 });
        assert_eq!(
            m.bar(&events, 0, 7).beats,
            vec![0., 0.25, 0.5, 0.75, 1., 1.25, 1.5, 1.75]
        );
    }

    #[test]
    fn silent_measure_keeps_the_clock_and_later_beats() {
        let gap = 18;
        let mut body = vec![0.; 11 * gap * 8];
        for i in 0..11 * 8 {
            if i / 8 != 5 {
                body[i * gap] = if i % 8 == 0 {
                    1.
                } else if i % 2 == 0 {
                    0.55
                } else {
                    0.2
                };
            }
        }
        let grid = analyze(&body, body.len() as f64 * STEP);
        assert_eq!(grid.bars.len(), 11);
        assert!((grid.bars[6].beats[0] - 48. * gap as f64 * STEP).abs() < STEP);
    }
    #[test]
    fn digital_padding_leaves_music_on_its_original_clock() {
        let mut body = vec![0.; 1800];
        for i in 0..64 {
            let at = i * 24;
            body[at] = match i % 8 {
                0 => 1.0,
                2 | 4 | 6 => 0.6,
                _ => 0.2,
            };
        }
        let original = track(&body, &vec![0.; body.len()], STEP, body.len() as f64 * STEP).unwrap();
        assert_eq!(original.bars.len(), 8);
        for (leading, trailing) in [(0, 60), (85, 500), (600, 120)] {
            let mut padded = vec![0.; leading];
            padded.extend(&body[..1536]);
            padded.resize(padded.len() + trailing, 0.);
            let grid = track(
                &padded,
                &vec![0.; padded.len()],
                STEP,
                padded.len() as f64 * STEP,
            )
            .unwrap();
            assert!((grid.tempo - original.tempo).abs() < 1e-8);
            assert_eq!(grid.bars.len(), original.bars.len());
            for (a, b) in grid.bars.iter().zip(&original.bars) {
                assert_eq!((a.numerator, a.denominator), (4, 4));
                for (i, j) in a.beats.iter().zip(&b.beats) {
                    assert!((i - j - leading as f64 * STEP).abs() < 1e-8);
                }
            }
        }
    }

    #[test]
    fn edits_with_nonzero_background_preserve_the_music_clock_and_internal_rest() {
        let mut seed = 17_u32;
        let mut jitter = || {
            seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
            0.9 + 0.2 * (seed as f32 / u32::MAX as f32)
        };
        for (bpm, div) in [
            (56.4, 4),
            (73.8, 4),
            (80., 2),
            (90., 2),
            (125.3, 2),
            (178., 1),
        ] {
            let tick = 60. / (bpm * div as f64);
            let pre = 43;
            let width = div * 4;
            let end = pre + (11. * width as f64 * tick / STEP).round() as usize;
            let len = end + 101;
            let mut source = vec![0.; len];
            for j in 0..11 * width {
                if j / width == 5 {
                    continue;
                }
                let gain = if j % width == 0 {
                    0.8
                } else if j % div == 0 {
                    0.5
                } else {
                    0.16
                };
                let pos = pre + (j as f64 * tick / STEP).round() as usize;
                for k in 0..(0.8 * tick / STEP) as usize {
                    source[pos + k] = gain * (-10. * k as f64 * STEP / tick).exp() as f32;
                }
            }
            let duration = len as f64 * STEP;
            let clean = track(&source, &vec![0.; len], STEP, duration).unwrap();
            assert_eq!(clean.bars.len(), 11);
            assert!((clean.tempo / bpm - 1.).abs() < 0.01);
            for db in [-92., -87., -72., -54., -43.] {
                let mut body = source.clone();
                let mut high = vec![0.; len];
                let noise = 10_f32.powf(db / 20.);
                for i in 0..len {
                    let bar = (i as f64 - pre as f64) * STEP / (tick * width as f64);
                    if i < pre || i >= end || (5.0..5.99).contains(&bar) {
                        body[i] = noise * jitter();
                        high[i] = 1.4 * noise * jitter();
                    }
                }
                let result = track(&body, &high, STEP, duration).unwrap();
                assert_eq!(result.bars.len(), clean.bars.len(), "{bpm} at {db}");
                assert!((result.tempo / clean.tempo - 1.).abs() < 0.001);
                for (a, b) in result.bars.iter().zip(&clean.bars) {
                    assert_eq!((a.numerator, a.denominator), (4, 4));
                    assert!(a
                        .beats
                        .iter()
                        .zip(&b.beats)
                        .all(|(x, y)| (x - y).abs() < STEP));
                }
            }
        }
    }

    #[test]
    fn quiet_pickup_and_last_attack_above_local_floor_survive_loud_middle() {
        let mut env = vec![0.0001; 600];
        env[40] = 0.0007;
        for i in (110..485).step_by(17) {
            env[i] = 0.8;
        }
        for i in 0..36 {
            env[510 + i] = 0.001 * (-0.07 * i as f32).exp();
        }
        let active = musical_activity(&env, &vec![0.; env.len()], STEP);
        assert_eq!(active.iter().position(|&a| a), Some(40));
        assert!(active[510]);
        assert!(active[560..].iter().all(|&a| !a));
    }

    #[test]
    fn low_string_with_stationary_envelope_is_not_broadband_padding() {
        let mut body = vec![0.002; 400];
        let mut high = vec![0.0002; body.len()];
        for i in (38..370).step_by(15) {
            body[i] = 0.35;
            high[i] = 0.06;
        }
        let active = musical_activity(&body, &high, STEP);
        assert!(active[..38].iter().all(|&a| a));
        assert!(active[370..].iter().all(|&a| a));
    }

    #[test]
    fn whole_second_edges_and_multiple_rest_bars_survive_hop_rounding() {
        // Neither one second nor the pulse needs to be a multiple of the
        // RMS hop. Check absolute time and the full bar sequence.
        for bpm in [74., 103., 151.] {
            let eighth = 30. / bpm;
            for k in 1..=5 {
                for (start, tail, rest) in [
                    (k as f64, 0., 0),
                    (0., k as f64, 0),
                    (k as f64, k as f64, 0),
                    (0., 0., k),
                ] {
                    let duration = start + (10 + rest) as f64 * 8. * eighth + tail;
                    let mut body = vec![0.; (duration / STEP) as usize];
                    for i in 0..80 {
                        let t = start + (i + if i >= 40 { rest * 8 } else { 0 }) as f64 * eighth;
                        let pos = (t / STEP).round() as usize;
                        body[pos] = match i % 8 {
                            0 => 0.8,
                            2 | 4 | 6 => 0.47,
                            _ => 0.14,
                        };
                    }
                    let grid = track(&body, &vec![0.; body.len()], STEP, duration).unwrap();
                    assert_eq!(grid.bars.len(), 10 + rest, "{bpm} {start} {tail} {rest}");
                    assert!((grid.tempo / bpm - 1.).abs() < 0.01);
                    for (i, bar) in grid.bars.iter().enumerate() {
                        assert_eq!((bar.numerator, bar.denominator), (4, 4));
                        assert!((bar.beats[0] - start - i as f64 * 8. * eighth).abs() < 2. * STEP);
                    }
                }
            }
        }
    }

    #[test]
    fn isolated_impulse_and_silence_do_not_supply_a_tempo() {
        let mut body = vec![0.; 1200];
        let treble = body.clone();
        assert!(track(&body, &treble, STEP, 19.2).is_none());
        body[60] = 1.0;
        assert!(track(&body, &treble, STEP, 19.2).is_none());
    }
    #[test]
    fn subdivisions_do_not_double_the_periodic_beat_or_halve_fast_quarters() {
        for (bpm, n, d, div, bars) in [
            (80.0, 4, 4, 1, 12),
            (80.0, 4, 4, 2, 12),
            (90.0, 4, 4, 2, 12),
            (80.0, 6, 8, 2, 12),
            (90.0, 12, 8, 2, 12),
            (160.0, 4, 4, 1, 11),
            (180.0, 4, 4, 1, 11),
            (200.0, 4, 4, 1, 11),
            (240.0, 4, 4, 1, 11),
            (108.0, 4, 4, 4, 18),
            (137.0, 3, 4, 3, 10),
        ] {
            let span = n * 4 * div / d;
            let tick = 60.0 / bpm / div as f64;
            let duration = tick * (bars * span) as f64;
            let mut body = vec![0.; (duration / STEP) as usize];
            for j in 0..bars * span {
                let unit = (j % span) * n;
                let level = if unit == 0 {
                    1.0
                } else if unit % span != 0 {
                    0.2
                } else if d == 8 && (unit / span) % 3 != 0 {
                    0.24
                } else {
                    0.54
                };
                let pos = (j as f64 * tick / STEP).round() as usize;
                body[pos] = level;
            }
            let grid = analyze(&body, duration);
            assert!(
                (grid.tempo - bpm).abs() < 0.2,
                "{bpm} {n}/{d} division {div}: {}",
                grid.tempo
            );
            assert_eq!(grid.bars.len(), bars);
            for (i, bar) in grid.bars.iter().enumerate() {
                assert_eq!((bar.numerator, bar.denominator), (n, d));
                for (k, &time) in bar.beats.iter().enumerate() {
                    assert!((time - (i * n + k) as f64 * 240. / (bpm * d as f64)).abs() < 0.03);
                }
            }
        }
    }
}
