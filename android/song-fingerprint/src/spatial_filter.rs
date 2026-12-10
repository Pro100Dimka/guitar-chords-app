//! Stereo STFT front end for the pitch estimator. There is one complex output
//! per bin; no summation of note lists from correlated channel projections.
use super::{layer, Frame, BASS, BINS, DRUMS, GUITAR, KEYS, OTHER, R, VOCAL};
use num_complex::Complex32;
use std::collections::VecDeque;
use std::sync::OnceLock;

fn weights() -> &'static [f32] {
    static NET: OnceLock<Vec<f32>> = OnceLock::new();
    NET.get_or_init(|| {
        let weights: Vec<f32> = include_str!("../models/spatial-masks.txt")
            .split_whitespace()
            .map(|x| x.parse().expect("embedded stereo model"))
            .collect();
        assert_eq!(weights.len(), 32 * 33 + 16 * 33 + 6 * 17);
        weights
    })
}

fn estimate(input: &[f32; 32]) -> [f32; 6] {
    let w = weights();
    let a: [f32; 32] = layer(input, w, true);
    let b: [f32; 16] = layer(&a, &w[1056..], true);
    let y: [f32; 6] = layer(&b, &w[1584..], false);
    let peak = y.iter().copied().fold(f32::NEG_INFINITY, f32::max);
    let p = y.map(|v| (v - peak).exp());
    let total = p.iter().sum::<f32>();
    p.map(|v| v / total)
}

type Matrix = [[f32; 6]; BINS];

pub(super) struct Spatial {
    // Forget old instrumentation over a phrase, not at PCM packet boundaries.
    competition: f32,
    width: f32,
    side_voice: f32,
    side_slope: f32,
    projected: [f32; BINS],
    retained: [f32; BINS],
}

impl Default for Spatial {
    fn default() -> Self {
        Self {
            competition: 0.,
            width: 0.,
            side_voice: 0.,
            side_slope: 0.,
            projected: [0.; BINS],
            retained: [1.; BINS],
        }
    }
}

fn follow(value: &mut f32, observation: f32, attack: f32, release: f32) {
    *value += (observation - *value)
        * if observation > *value {
            attack
        } else {
            release
        };
}

fn acceleration(prev: Complex32, now: Complex32, next: Complex32, floor: f32) -> f32 {
    let z = prev * next;
    let norm = z.norm();
    let scale = (norm + floor * floor) * (now.norm_sqr() + floor * floor);
    ((norm * now.norm_sqr() - (z * now.conj() * now.conj()).re) / scale).clamp(0., 2.)
}

// Classify the *actual* difference signal, independently of the six-source
// ensemble. A mono fold of a right-panned singer would otherwise look like
// spatial evidence for a guitar. Compare forward and backward spectral flux.
fn lateral_voice(frames: &VecDeque<Frame>) -> f32 {
    const EDGES: [usize; 17] = [
        1, 5, 7, 10, 14, 19, 25, 33, 44, 58, 77, 102, 136, 182, 240, 320, 513,
    ];
    static HEAD: OnceLock<Vec<f32>> = OnceLock::new();
    let params = HEAD.get_or_init(|| {
        let w: Vec<f32> = include_str!("../models/lateral-voice.txt")
            .split_whitespace()
            .map(|v| v.parse().expect("lateral weights"))
            .collect();
        assert_eq!(w.len(), 625);
        w
    });
    let a = &frames[R].lateral;
    let mut features = [0.; 24];
    for (j, edges) in EDGES.windows(2).enumerate() {
        features[j] = a[edges[0]..edges[1]].iter().copied().fold(0., f32::max);
    }
    let peak = features[..16].iter().copied().fold(0., f32::max).max(1e-10);
    for x in &mut features[..16] {
        *x = (*x / peak + 0.001).ln() / 3.;
    }
    for (j, t) in [16, 12, 9, 7, 4, 0].into_iter().enumerate() {
        let b = &frames[t].lateral;
        let mut flux = 0.;
        let mut sum = 1e-10;
        for k in 0..BINS {
            flux += (a[k] - b[k]).abs();
            sum += a[k] + b[k];
        }
        features[16 + j] = flux / sum;
    }
    for (j, band) in [&a[..60], &a[60..]].into_iter().enumerate() {
        features[22 + j] =
            band.iter().copied().fold(0., f32::max) / (band.iter().sum::<f32>() + 1e-10);
    }
    let h: [f32; 24] = layer(&features, params, true);
    let [v]: [f32; 1] = layer(&h, &params[600..], false);
    1. / (1. + (-v).exp())
}

impl Spatial {
    pub(super) fn process(
        &mut self,
        frames: &VecDeque<Frame>,
        est: &mut Matrix,
        pan: &mut [f32; BINS],
        signal: &mut [Complex32],
        neural: bool,
    ) {
        let center = &frames[R];
        let a = &center.field;
        let peak = a.iter().copied().fold(0., f32::max).max(1.);
        let floor = peak * 1e-4;
        let width = center
            .side
            .iter()
            .map(|z| z.norm_sqr())
            .fold(0., f32::max)
            .sqrt()
            / peak;
        if width < 0.0001 {
            follow(&mut self.side_voice, 0., 0.1, 0.1);
            follow(&mut self.width, 0., 0.2, 0.12);
            follow(&mut self.competition, 0., 0.2, 0.12);
            return;
        }
        let bands = [(1, 5), (5, 16), (16, 60), (60, 150), (150, 512)]
            .map(|(lo, hi)| a[lo..hi].iter().copied().fold(0., f32::max));
        let mut voice_energy = 0.;
        let mut side_energy = 0.;
        let mut ms = 0.;
        let mut ss = 0.;
        let mut mass = [0f32; 6];
        let mut guitar_side = 0.;
        let mut total = 0.;
        let mut area = 0.;
        let mut spatial = [0.; BINS];
        let mut left_power = 0.;
        let mut right_power = 0.;
        for k in 1..BINS {
            if a[k] < 0.001 * peak {
                continue;
            }
            let mid = center.mid[k];
            let side = center.side[k];
            let inv = 1. / (a[k] + floor);
            let cross = mid * side.conj() * inv * inv;
            let w = side.norm() * inv;
            let ratio = |x: f32| ((x + floor) * inv).ln().clamp(-5., 5.) * 0.4;
            let space = |t: usize| frames[t].side[k].norm() / (frames[t].field[k] + floor);
            let mut p = est[k];
            if neural {
                let mut x = [0.; 32];
                x[0] = ((k + 1) as f32).log2() * 0.35;
                x[1] = k.min(12) as f32 / 6.;
                x[2] = k.min(50) as f32 / 25.;
                x[3] = ratio(peak);
                x[4] = w * 2.;
                x[5] = width * 2.;
                x[6] = cross.re.abs() * 4.;
                x[7] = cross.im.abs() * 4.;
                x[8] = space(R - 3) * 2.;
                x[9] = space(R + 3) * 2.;
                for (i, d) in [1, 2, 5, 12].into_iter().enumerate() {
                    x[10 + i] = ratio((a[k.saturating_sub(d)] + a[(k + d).min(BINS - 1)]) * 0.5)
                }
                for (i, t) in [0, 5, 7, 9, 11, 16].into_iter().enumerate() {
                    x[14 + i] = ratio(frames[t].field[k]);
                }
                for (i, b) in [k / 2, k / 3, 2 * k, 3 * k, 4 * k].into_iter().enumerate() {
                    x[20 + i] = ratio(
                        a[b.saturating_sub(1).min(BINS - 1)..=(b + 1).min(BINS - 1)]
                            .iter()
                            .copied()
                            .fold(0., f32::max),
                    );
                }
                for i in 0..5 {
                    x[25 + i] = ratio(bands[i]);
                }
                x[30] = acceleration(frames[R - 1].mid[k], mid, frames[R + 1].mid[k], floor);
                x[31] = acceleration(frames[R - 1].side[k], side, frames[R + 1].side[k], floor);
                p = estimate(&x);
                // Remove the stereo prior and re-evaluate the strongest lateral
                // partials as mono. A lateral singer reverses the usual mix.
                if (5..210).contains(&k) && w > 0.15 && side.norm() > peak * width * 0.08 {
                    x[4..10].fill(0.);
                    x[30] = x[31];
                    x[31] = 0.;
                    let independent = estimate(&x);
                    let energy = side.norm_sqr();
                    voice_energy += energy * (independent[VOCAL] + 0.35 * independent[OTHER]);
                    side_energy += energy;
                    let confidence = independent[VOCAL] + p[VOCAL] + 0.2 * independent[OTHER];
                    ms += confidence * (mid * side.conj()).re;
                    ss += confidence * energy;
                }
                // Preserve the original stiff-string evidence on central keys.
                if est[k][KEYS] > 0.7 && w < 0.08 {
                    let delta = p[GUITAR] * est[k][KEYS];
                    p[GUITAR] -= delta;
                    p[KEYS] += delta;
                }
                est[k] = p;
            }
            let l = (mid + side).norm_sqr();
            let r = (mid - side).norm_sqr();
            pan[k] = (l - r) / (l + r + floor * floor);
            // A stationary lateral harmonic should outvote a broadband side transient.
            let stable = (space(R - 3).min(space(R + 3)) * w).sqrt();
            let power = a[k].powf(1.4);
            spatial[k] = (stable * 0.6 + w * 0.4).clamp(0., 1.);
            if (5..260).contains(&k) {
                total += power;
                for i in 0..6 {
                    mass[i] += p[i] * power;
                }
                let g = if neural { p[GUITAR] } else { 1. };
                area += power * g;
                guitar_side += power * g * spatial[k];
                left_power += l * g;
                right_power += r * g;
            }
        }
        let sum = total.max(1.);
        let wide = guitar_side / area.max(1.);
        let conflict = if neural {
            (mass[VOCAL] + mass[KEYS] + mass[DRUMS] + mass[BASS] + 0.5 * mass[OTHER]) / sum
        } else {
            wide
        };
        follow(&mut self.competition, conflict, 0.14, 0.045);
        follow(&mut self.width, wide, 0.12, 0.055);
        let presence = ((self.width - 0.045) / 0.19).clamp(0., 1.);
        let density = ((self.competition - 0.09) / 0.38).clamp(0., 1.);
        let local = voice_energy / side_energy.max(1.);
        let lateral_voice = if neural && width > 0.04 {
            0.83 * lateral_voice(frames) + 0.17 * local
        } else {
            local
        };
        follow(&mut self.side_voice, lateral_voice, 0.08, 0.028);
        // Scalar least-squares prediction of the shared interference. Limit
        // the inverse for narrow images and never project a near-mono field.
        if ss > 0. {
            follow(&mut self.side_slope, (ms / ss).clamp(-3., 3.), 0.09, 0.09);
        }
        let reject = ((self.side_voice - 0.47) / 0.30).clamp(0., 1.)
            * ((self.side_slope.abs() - 0.45) / 0.4).clamp(0., 1.);
        let steering = (left_power - right_power) / (left_power + right_power + 1.);
        for k in 0..BINS {
            let p = est[k];
            let mid = center.mid[k];
            let side = center.side[k];
            let evidence = spatial[k];
            let spread = (evidence / (self.width + 0.025)).clamp(0., 1.);
            // Retain independently plucked central guitar even during singing.
            let competing = if neural { 1. - p[GUITAR] } else { 1. };
            let lateral = presence * (1. - (1. - density) * (1. - spread));
            let centered = (1. - spread) * competing;
            let side_weight = lateral * (spread + (1. - spread) * competing);
            let suppression = if neural {
                (density * competing * (0.65 + 0.35 * (1. - spread)) + presence * centered * 0.35)
                    .min(0.97)
            } else {
                presence * centered
            };
            follow(&mut self.projected[k], side_weight, 0.54, 0.32);
            follow(&mut self.retained[k], 1. - suppression, 0.6, 0.66);
            // Steer to the stronger channel for hard pans. With two wide
            // sources, fold each bin towards its own phase-compatible side.
            let direction = if pan[k].abs() > 0.04 {
                pan[k].signum()
            } else if steering < 0. {
                -1.
            } else {
                1.
            };
            let aligned = side * direction;
            let reference = mid * (1. - self.projected[k])
                + aligned * (self.projected[k] / self.width.max(0.36));
            let limit = a[k] * 1.6;
            let candidate = reference * (limit / reference.norm().max(limit).max(1e-8)).min(1.);
            let clean = mid - side * self.side_slope;
            let mask = self.retained[k].sqrt();
            let selected = candidate * mask * (1. - reject) + clean * reject;
            let active = if neural {
                density.max(presence).max(reject)
            } else {
                presence
            };
            signal[k] = signal[k] * (1. - active) + selected * active;
        }
    }
}
