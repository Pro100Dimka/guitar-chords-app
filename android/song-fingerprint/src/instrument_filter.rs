//! Streaming source estimates. The same masks feed synthesis, note detection
//! and independent rhythm cues. No access to decoded pitches or song metadata.
#[path = "spatial_filter.rs"]
mod spatial;
use chfft::RFft1D;
use num_complex::Complex32;
use std::collections::VecDeque;
use std::sync::OnceLock;

const SIZE: usize = 1024;
const BINS: usize = SIZE / 2 + 1;
const HOP: usize = 256;
const R: usize = 8;
const VOCAL: usize = 0;
const DRUMS: usize = 1;
const BASS: usize = 2;
const GUITAR: usize = 3;
const KEYS: usize = 4;
const OTHER: usize = 5;
const MODEL: &str = include_str!("../models/source-masks.txt");

// Row-major affine weights, bias occupies the final column in each row.
fn weights() -> &'static [f32] {
    static NET: OnceLock<Vec<f32>> = OnceLock::new();
    NET.get_or_init(|| {
        let net: Vec<f32> = MODEL
            .split_whitespace()
            .map(|n| n.parse().expect("embedded weight"))
            .collect();
        assert_eq!(net.len(), 24 * 25 + 12 * 25 + 6 * 13);
        net
    })
}
#[inline]
fn layer<const N: usize, const M: usize>(input: &[f32; N], w: &[f32], relu: bool) -> [f32; M] {
    std::array::from_fn(|j| {
        let row = &w[j * (N + 1)..][..N + 1];
        let mut sums = [0.; 4];
        for i in 0..N {
            sums[i % 4] += row[i] * input[i];
        }
        let a = (sums[0] + sums[1]) + (sums[2] + sums[3]) + row[N];
        if relu {
            a.max(0.)
        } else {
            a
        }
    })
}
fn mask(input: &[f32; 24], w: &[f32]) -> [f32; 6] {
    let first: [f32; 24] = layer(input, w, true);
    let hidden: [f32; 12] = layer(&first, &w[600..], true);
    let mut logits: [f32; 6] = layer(&hidden, &w[900..], false);
    let max = logits.iter().copied().fold(f32::NEG_INFINITY, f32::max);
    let mut sum = 0.;
    for l in &mut logits {
        *l = (*l - max).exp();
        sum += *l
    }
    logits.map(|x| x / sum)
}
#[derive(Clone)]
struct Frame {
    mid: Vec<Complex32>,
    side: Vec<Complex32>,
    magnitude: [f32; BINS],
    field: [f32; BINS],
    lateral: [f32; BINS],
}
/// Instantaneous frequency in FFT bins, unwrapping phase around the nearest
/// bin centre. Inter-frame phase resolves stretches smaller than a bin.
fn frequency(prev: &Frame, now: &Frame, bin: usize) -> f32 {
    let cross = now.mid[bin] * prev.mid[bin].conj();
    // The hop is one quarter of the window, so the expected advance is
    // an integer number of quarter turns. Avoid a trig pair per evaluation.
    let residual = match bin % 4 {
        0 => cross,
        1 => Complex32::new(cross.im, -cross.re),
        2 => -cross,
        _ => Complex32::new(-cross.im, cross.re),
    };
    bin as f32 + residual.arg() / std::f32::consts::FRAC_PI_2
}

/// Piano partials often follow f_h = h f_0 sqrt(1+B h²). Require the
/// second and third partials to agree on a substantial positive stiffness
/// over several frames. Neither high pitch nor a sharp attack suffices.
/// This is additional evidence, not a general piano/guitar discriminator.
fn stretched_partials(frames: &VecDeque<Frame>, fundamental: usize) -> Option<[usize; 3]> {
    let center = &frames[R];
    let f = frequency(&frames[R - 1], center, fundamental);
    let mut peaks = [fundamental; 3];
    for h in 2..=3 {
        let k = (f * h as f32).round() as usize;
        if k < 2 || k + 2 >= BINS {
            return None;
        }
        let mag = &center.magnitude;
        let bin = (k - 1..=k + 1).max_by(|&a, &b| mag[a].total_cmp(&mag[b]))?;
        if mag[bin] < mag[fundamental] * 0.025
            || mag[bin] <= mag[bin - 1]
            || mag[bin] <= mag[bin + 1]
        {
            return None;
        }
        peaks[h - 1] = bin;
    }
    let mut hits = 0;
    for j in R - 2..=R + 2 {
        let [base, second, third] = peaks.map(|k| frequency(&frames[j - 1], &frames[j], k));
        if (base - f).abs() > f * 0.001 {
            continue;
        }
        // First-order expansion of (f_h / (h f_1))² = (1+B h²)/(1+B).
        let b2 = (second / (2. * base) - 1.) * (2. / 3.);
        let b3 = (third / (3. * base) - 1.) * 0.25;
        if (0.00025..=0.004).contains(&b3) && (b2 - b3).abs() < 0.45 * b3 {
            hits += 1;
        }
    }
    (hits >= 3).then_some(peaks)
}

#[derive(Default)]
pub struct Evidence {
    pub accents: Vec<(f64, f64)>,
    // Soft source probabilities and signed stereo position at each semitone.
    pub pitches: Vec<[[i8; 7]; 55]>,
    pub frames: usize,
    pub guitar_rms: Vec<f32>,
    pub weighted: f64,
}

pub struct Separator {
    route: usize,
    fft: RFft1D<f32>,
    window: [f32; SIZE],
    input: VecDeque<(f32, f32)>,
    spectra: VecDeque<Frame>,
    overlap: [f32; SIZE],
    norm: [f32; SIZE],
    skip: usize,
    total: usize,
    written: usize,
    smooth: [f32; BINS],
    levels: [f32; 6],
    mix: f32,
    spatial: Box<spatial::Spatial>,
    pub evidence: Evidence,
}
impl Separator {
    pub fn new(route: usize) -> Self {
        Self {
            route,
            fft: RFft1D::new(SIZE),
            window: std::array::from_fn(|i| {
                0.5 - 0.5 * (std::f32::consts::TAU * i as f32 / SIZE as f32).cos()
            }),
            input: VecDeque::from(vec![(0., 0.); SIZE / 2]),
            spectra: VecDeque::new(),
            overlap: [0.; SIZE],
            norm: [0.; SIZE],
            skip: SIZE / 2,
            total: 0,
            written: 0,
            smooth: [0.; BINS],
            levels: [0.; 6],
            mix: 0.,
            spatial: Box::default(),
            evidence: Evidence::default(),
        }
    }
    pub fn push(&mut self, mid: &[i16], side: Option<&[i16]>) -> Result<Vec<i16>, &'static str> {
        if mid.len() > 900 * 16000 - self.total {
            return Err("AudioTooLong");
        }
        if side.is_some_and(|x| x.len() != mid.len()) {
            return Err("StereoLength");
        }
        self.total += mid.len();
        self.input.extend(
            mid.iter()
                .enumerate()
                .map(|(i, &v)| (v as f32, side.map_or(0., |s| s[i] as f32))),
        );
        let mut out = Vec::with_capacity(mid.len());
        while self.input.len() >= SIZE {
            self.frame(&mut out);
        }
        Ok(out)
    }
    pub fn finish(&mut self) -> Vec<i16> {
        let mut out = Vec::new();
        while self.written < self.total {
            self.input.resize(SIZE, (0., 0.));
            self.frame(&mut out)
        }
        out
    }
    fn frame(&mut self, out: &mut Vec<i16>) {
        let mid: [f32; SIZE] = std::array::from_fn(|i| self.input[i].0 * self.window[i]);
        let side: [f32; SIZE] = std::array::from_fn(|i| self.input[i].1 * self.window[i]);
        let mid = self.fft.forward(&mid);
        let side = if side.iter().any(|v| *v != 0.) {
            self.fft.forward(&side)
        } else {
            vec![Complex32::default(); BINS]
        };
        self.input.drain(..HOP);
        let frame = Frame {
            lateral: std::array::from_fn(|i| side[i].norm()),
            field: std::array::from_fn(|i| (mid[i].norm_sqr() + side[i].norm_sqr()).sqrt()),
            magnitude: std::array::from_fn(|i| mid[i].norm()),
            mid,
            side,
        };
        if self.spectra.is_empty() {
            self.spectra.resize(R, frame.clone())
        }
        self.spectra.push_back(frame);
        if self.spectra.len() <= 2 * R {
            return;
        }
        let center = &self.spectra[R];
        let mag = &center.magnitude;
        let peak = mag.iter().copied().fold(0., f32::max).max(1.);
        let floor = peak * 1e-4;
        let side_peak = center
            .side
            .iter()
            .map(|x| x.norm_sqr())
            .fold(0., f32::max)
            .sqrt();
        let bands = [(1, 5), (5, 16), (16, 60), (60, 150), (150, 512)]
            .map(|(a, b)| mag[a..b].iter().copied().fold(0., f32::max));
        let mut est = [[0.; 6]; BINS];
        let mut pan = [0.; BINS];
        let w = weights();
        let mut energy = [0f32; 6];
        let mut sum = 0.;
        for k in 0..BINS {
            if mag[k] < floor * 6. {
                est[k][OTHER] = 1.;
                continue;
            }
            let inv = 1. / (mag[k] + floor);
            let ratio = |x: f32| ((x + floor) * inv).ln().clamp(-5., 5.) * 0.4;
            let mut input = [0.; 24];
            input[0] = ((k + 1) as f32).log2() * 0.35;
            input[1] = k.min(12) as f32 / 6.;
            input[2] = k.min(50) as f32 / 25.;
            input[3] = ratio(peak);
            input[4] = (center.side[k].norm() * inv).min(1.2) * 2.;
            input[5] = (side_peak / peak).min(1.2) * 2.;
            for (i, d) in [2, 5, 12].into_iter().enumerate() {
                input[6 + i] = ratio((mag[k.saturating_sub(d)] + mag[(k + d).min(BINS - 1)]) * 0.5)
            }
            for (i, j) in [0, 5, 7, 9, 11, 16].into_iter().enumerate() {
                input[9 + i] = ratio(self.spectra[j].magnitude[k])
            }
            for (i, b) in [k / 2, k / 3, k * 2, k * 3].into_iter().enumerate() {
                input[15 + i] = ratio(mag[b.min(BINS - 1)].max(mag[(b + 1).min(BINS - 1)]))
            }
            for i in 0..5 {
                input[19 + i] = ratio(bands[i])
            }
            est[k] = mask(&input, w);
            pan[k] = ((center.side[k] * center.mid[k].conj()).re * inv * inv).clamp(-1., 1.);
        }
        // Correct an attack-model ambiguity before measuring energy or
        // extracting event masks. Move probability mass, preserving the
        // six-source sum, and leave weak or unresolved fundamentals alone.
        for k in 5..BINS / 3 {
            if mag[k] < peak * 0.06
                || mag[k] <= mag[k - 1]
                || mag[k] <= mag[k + 1]
                || est[k][KEYS] < 0.05
            {
                continue;
            }
            if let Some(bins) = stretched_partials(&self.spectra, k) {
                for bin in bins {
                    for row in &mut est[bin - 1..=bin + 1] {
                        let share = 0.9 * row[GUITAR];
                        row[GUITAR] -= share;
                        row[KEYS] += share;
                    }
                }
            }
        }
        for k in 0..BINS {
            if mag[k] < floor * 6. {
                continue;
            }
            let power = mag[k] * mag[k];
            sum += power;
            for i in 0..6 {
                energy[i] += est[k][i] * power
            }
        }
        // Independent bass fundamentals below normal guitar E2, drum transients
        // and centre-panned singing raise the cost of trusting the complete mix.
        // A lone guitar or ambiguous mask retains its attacks and quiet releases.
        let mut rise = [0.; 6];
        for i in 0..6 {
            let v = energy[i].sqrt();
            rise[i] = ((v - self.levels[i]).max(0.) / v.max(2000.)).min(1.);
            self.levels[i] = (self.levels[i] * 0.92).max(v);
        }
        let bass = energy[BASS] / sum.max(1.);
        let drums = energy[DRUMS] / sum.max(1.);
        let vocal = energy[VOCAL] / sum.max(1.);
        let keys = energy[KEYS] / sum.max(1.);
        let sub = bands[0] / peak;
        let support = (sub * 1.6 - 0.48).clamp(0., 1.);
        // The model already observes stereo energy. A missing side channel
        // gives no reason to ignore a confidently classified voice. Discount
        // diffuse keyboard uncertainty on a clean plucked instrument.
        // Several uncertain classes share the same energy, so adding them
        // can accidentally gate a solo guitar. Let either cue stand alone.
        let rhythm = support * bass * 5. + drums * 1.5 + vocal * (side_peak / peak).min(1.);
        let harmonic = vocal + (keys - 0.2).max(0.);
        let concurrent = rhythm.max(harmonic).clamp(0., 1.);
        let weight = ((concurrent - 0.32) * 2.).clamp(0., 1.);
        self.mix += (weight - self.mix) * if weight > self.mix { 0.105 } else { 0.024 };
        let time = self.evidence.frames as f64 * HOP as f64 / 16000.;
        let strength = 0.55 * rise[DRUMS] + 0.25 * rise[BASS] + 0.2 * rise[GUITAR];
        if strength > 0.12 && self.mix > 0.18 {
            self.evidence
                .accents
                .push((time, (strength * self.mix) as f64));
        }
        // Relative attack energy, independent of note model confidence.
        self.evidence.guitar_rms.push(energy[GUITAR].sqrt());

        // A sustained competing source should approach the guitar stem.
        // Isolated transient spikes on a solo performance do not open the gate.
        let isolation = ((self.mix - 0.20) / 0.58).clamp(0., 1.);
        let isolation = isolation * isolation * (3. - 2. * isolation);
        self.evidence.weighted += isolation as f64;
        let mut filtered = center.mid.clone();
        for (k, s) in filtered.iter_mut().enumerate() {
            let p = est[k];
            let raw = match self.route {
                1 => 1. - p[VOCAL],
                2 => p[GUITAR],
                3 => {
                    // Smoothly crossfade between unmodified audio and the guitar
                    // estimate. Retain some fundamental and harmonic evidence
                    // for inversions instead of discarding contested bins.
                    let support = 0.18 * p[BASS] + 0.08 * p[KEYS] + 0.08 * p[OTHER];
                    1. - isolation * (1. - p[GUITAR] - support)
                }
                4..=9 => p[self.route - 4],
                10 => p[GUITAR] * (0.5 + pan[k] * 1.8).clamp(0., 1.),
                11 => p[GUITAR] * (0.5 - pan[k] * 1.8).clamp(0., 1.),
                _ => 1.,
            };
            let gain = if self.evidence.frames == 0 {
                raw
            } else {
                0.8 * raw + 0.2 * self.smooth[k]
            };
            self.smooth[k] = gain;
            *s *= gain;
        }
        let stereo = matches!(self.route, 3 | 12) && side_peak > 0.;
        if matches!(self.route, 3 | 12) {
            self.spatial.process(
                &self.spectra,
                &mut est,
                &mut pan,
                &mut filtered,
                self.route == 3,
            );
        }
        let mag = if stereo { &center.field } else { mag };
        if self.evidence.frames % 4 == 0 {
            self.evidence.pitches.push(std::array::from_fn(|i| {
                let f = 440. * 2f32.powf((i as f32 + 34. - 69.) / 12.) * SIZE as f32 / 16000.;
                let mut row = [0.; 7];
                let mut total = 0.;
                for h in 1..=5 {
                    let k = (f * h as f32).round() as usize;
                    if k + 1 >= BINS {
                        break;
                    }
                    let k = (k - 1..=k + 1)
                        .max_by(|a, b| mag[*a].total_cmp(&mag[*b]))
                        .unwrap();
                    let amp = mag[k] / h as f32;
                    for i in 0..6 {
                        row[i] += amp * est[k][i]
                    }
                    row[6] += amp * pan[k];
                    total += amp;
                }
                row.map(|v| (100. * v / total.max(1.)).round() as i8)
            }));
        }
        self.evidence.frames += 1;
        self.spectra.pop_front();
        for (i, s) in self.fft.backward(&filtered).into_iter().enumerate() {
            self.overlap[i] += s * self.window[i];
            self.norm[i] += self.window[i] * self.window[i];
        }
        for i in 0..HOP {
            if self.skip > 0 {
                self.skip -= 1
            } else if self.written < self.total {
                out.push(
                    (self.overlap[i] / self.norm[i].max(1e-6))
                        .round()
                        .clamp(-32768., 32767.) as i16,
                );
                self.written += 1
            }
        }
        self.overlap.copy_within(HOP.., 0);
        self.overlap[SIZE - HOP..].fill(0.);
        self.norm.copy_within(HOP.., 0);
        self.norm[SIZE - HOP..].fill(0.);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn separate(input: &[i16], route: usize, chunk: usize) -> Vec<i16> {
        let mut s = Separator::new(route);
        let mut out = vec![];
        for block in input.chunks(chunk) {
            out.extend(s.push(block, None).unwrap());
        }
        out.extend(s.finish());
        assert_eq!(input.len(), out.len());
        assert!(s.finish().is_empty());
        out
    }
    #[test]
    fn partial_stretch_distinguishes_harmonic_and_stiff_strings() {
        fn estimate(b: f32) -> Option<[usize; 3]> {
            let mut s = Separator::new(3);
            let signal: Vec<_> = (0..8000)
                .map(|i| {
                    (1..=4)
                        .map(|h| {
                            let h = h as f32;
                            let f = 387. * h * (1. + b * h * h).sqrt();
                            (std::f32::consts::TAU * f * i as f32 / 16000.).sin() * 8000. / h
                        })
                        .sum::<f32>() as i16
                })
                .collect();
            s.push(&signal, None).unwrap();
            stretched_partials(&s.spectra, 25)
        }
        assert!(estimate(0.).is_none());
        assert!(estimate(0.00005).is_none());
        assert!(estimate(0.001).is_some());
    }

    #[test]
    fn stems_reconstruct_each_sample_and_do_not_shift_at_chunk_boundaries() {
        let samples: Vec<i16> = (0..20173)
            .map(|i| {
                if i % 1901 == 0 {
                    12000
                } else {
                    (5000. * (i as f32 * 0.041).sin()) as i16
                }
            })
            .collect();
        let mut sum = vec![0i32; samples.len()];
        for role in 4..=9 {
            let stem = separate(&samples, role, 173);
            for (v, x) in sum.iter_mut().zip(stem) {
                *v += i32::from(x)
            }
        }
        assert!(sum
            .iter()
            .zip(&samples)
            .all(|(a, b)| (a - i32::from(*b)).abs() <= 4));
        assert_eq!(separate(&samples, 3, 4096), separate(&samples, 3, 373));
        assert_eq!(separate(&[0; 16000], 2, 128), [0; 16000]);
    }
}

#[cfg(test)]
mod spatial_tests {
    use super::*;
    fn project(mid: &[i16], side: Option<&[i16]>, chunk: usize) -> Vec<i16> {
        let mut s = Separator::new(3);
        let mut y = Vec::new();
        for (j, b) in mid.chunks(chunk).enumerate() {
            let start = j * chunk;
            y.extend(s.push(b, side.map(|x| &x[start..start + b.len()])).unwrap());
        }
        y.extend(s.finish());
        assert_eq!(mid.len(), y.len());
        y
    }
    #[test]
    fn center_is_preserved_and_side_can_restore_cancelled_partials() {
        let p: Vec<i16> = (0..32_317)
            .map(|i| {
                let t = i as f32 / 16000.;
                ((t * std::f32::consts::TAU * 246.94).sin() * 9000. * (-3. * (t % 0.4)).exp())
                    as i16
            })
            .collect();
        let z = vec![0; p.len()];
        assert_eq!(project(&p, Some(&z), 511), project(&p, None, 4096));
        let recovered = project(&z, Some(&p), 513);
        assert!(recovered.iter().filter(|n| n.abs() > 100).count() > p.len() / 4);
        assert_eq!(recovered, project(&z, Some(&p), 4096));
        assert_eq!(project(&z, Some(&z), 376), z);
    }
    #[test]
    fn swapping_the_channels_preserves_mask_levels_and_mirrors_pan() {
        let mid: Vec<_> = (0..16000)
            .map(|i| ((i as f32 * 0.117).sin() * 6000.) as i16)
            .collect();
        let side: Vec<_> = mid.iter().map(|x| x / 2).collect();
        let reverse: Vec<_> = side.iter().map(|x| -x).collect();
        assert_eq!(
            project(&mid, Some(&side), 2000),
            project(&mid, Some(&reverse), 2000)
        );
        let mut a = Separator::new(3);
        let mut b = Separator::new(3);
        a.push(&mid, Some(&side)).unwrap();
        b.push(&mid, Some(&reverse)).unwrap();
        for (x, y) in a.evidence.pitches.iter().zip(&b.evidence.pitches) {
            for (p, q) in x.iter().zip(y) {
                assert_eq!(&p[..6], &q[..6]);
                assert_eq!(p[6], -q[6]);
            }
        }
    }
}
