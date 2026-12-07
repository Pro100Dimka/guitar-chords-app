//! Separation for guitar sources with stable stereo positions.
use crate::chords::{ChordAnalyzer, MAX_SAMPLES, SAMPLE_RATE};
use chfft::RFft1D;
use num_complex::Complex32;
use std::f32::consts::{FRAC_PI_2, TAU};
use std::ffi::{c_char, CString};
use std::panic::catch_unwind;

const FRAME: usize = 2048;
const HOP: usize = 256;
const ANGLES: usize = 180;
const MAX_PARTS: usize = 4;

fn frame(
    fft: &mut RFft1D<f32>,
    pcm: &[i16],
    center: usize,
    window: &[f32; FRAME],
) -> Vec<Complex32> {
    let input: [f32; FRAME] = std::array::from_fn(|i| {
        let sample = (center + i)
            .checked_sub(FRAME / 2)
            .and_then(|j| pcm.get(j))
            .copied()
            .unwrap_or_default();
        f32::from(sample) * window[i] / 32768.0
    });
    fft.forward(&input)
}

fn positions(
    fft: &mut RFft1D<f32>,
    left: &[i16],
    right: &[i16],
    window: &[f32; FRAME],
) -> Vec<f32> {
    let mut hist = [0.0f32; ANGLES];
    // Scan the full timeline at a lower rate than the synthesis pass.
    for t in (0..left.len()).step_by(FRAME) {
        let l = frame(fft, left, t, window);
        let r = frame(fft, right, t, window);
        let power = |i: usize| l[i].norm_sqr() + r[i].norm_sqr();
        let low = (85 * FRAME).div_ceil(SAMPLE_RATE);
        let high = 5000 * FRAME / SAMPLE_RATE;
        let floor = (low..=high).map(power).fold(0.0, f32::max) * 1e-5;
        for i in low..=high {
            if power(i) <= floor.max(1e-9) {
                continue;
            }
            let a = l[i].norm();
            let b = r[i].norm();
            if a.min(b) > 0.01 * a.max(b) && (l[i] * r[i].conj()).re < 0.85 * a * b {
                continue;
            }
            let index = ((b.atan2(a) / FRAC_PI_2 * ANGLES as f32) as usize).min(ANGLES - 1);
            hist[index] += power(i).powf(0.75);
        }
    }
    let smoothed: [f32; ANGLES] = std::array::from_fn(|i| {
        (-5i32..=5)
            .map(|d| {
                hist[(i as i32 + d).clamp(0, ANGLES as i32 - 1) as usize]
                    * (-0.5 * (d as f32 / 1.6).powi(2)).exp()
            })
            .sum()
    });
    let max = smoothed.iter().copied().fold(0.0, f32::max);
    let mut candidates: Vec<usize> = (0..ANGLES)
        .filter(|&i| {
            let value = smoothed[i];
            let left_min = smoothed[..i]
                .iter()
                .rev()
                .copied()
                .chain(std::iter::once(0.0))
                .take_while(|&height| height <= value)
                .fold(value, f32::min);
            let right_min = smoothed[i + 1..]
                .iter()
                .copied()
                .chain(std::iter::once(0.0))
                .take_while(|&height| height <= value)
                .fold(value, f32::min);
            value > max * 0.09
                && value - left_min.max(right_min) > max * 0.035
                && (i == 0 || value > smoothed[i - 1])
                && (i + 1 == ANGLES || value >= smoothed[i + 1])
        })
        .collect();
    candidates.sort_by(|&a, &b| smoothed[b].total_cmp(&smoothed[a]));
    let mut accepted: Vec<usize> = Vec::new();
    for i in candidates {
        if accepted.iter().all(|&previous| previous.abs_diff(i) >= 12) {
            accepted.push(i);
        }
    }
    if !(2..=MAX_PARTS).contains(&accepted.len()) {
        return Vec::new();
    }
    accepted.sort_unstable();
    accepted
        .into_iter()
        .map(|i| (i as f32 + 0.5) * FRAC_PI_2 / ANGLES as f32)
        .collect()
}

fn analyze_parts(left: &[i16], right: &[i16]) -> Result<Vec<String>, &'static str> {
    let window = std::array::from_fn(|i| 0.5 - 0.5 * (TAU * i as f32 / FRAME as f32).cos());
    let mut fft = RFft1D::new(FRAME);
    let centers = positions(&mut fft, left, right, &window);
    if centers.is_empty() {
        return Ok(Vec::new());
    }
    let gain: Vec<_> = centers.iter().map(|a| (a.cos(), a.sin())).collect();
    let mut analyzers: Vec<_> = centers.iter().map(|_| ChordAnalyzer::new()).collect();
    let mut phase = [0.0f32; FRAME];
    let mut overlap = vec![[0.0f32; FRAME]; centers.len()];
    let mut frames = vec![Vec::with_capacity(4096); centers.len()];
    for t in (0..left.len() + FRAME / 2).step_by(HOP) {
        let l = frame(&mut fft, left, t, &window);
        let r = frame(&mut fft, right, t, &window);
        let mut output = vec![vec![Complex32::default(); l.len()]; centers.len()];
        for (i, (&l, &r)) in l.iter().zip(&r).enumerate() {
            let power = l.norm_sqr() + r.norm_sqr();
            if power < 1e-10 {
                continue;
            }
            let angle = r.norm().atan2(l.norm());
            let mut prior = [0.0; MAX_PARTS];
            for (j, center) in centers.iter().enumerate() {
                prior[j] = (-0.5 * ((angle - center) / 0.10).powi(2)).exp();
            }
            let norm = prior.iter().sum::<f32>().max(1e-10);
            for value in &mut prior {
                *value *= power / norm;
            }
            let noise = power * 0.006;
            let mut local_power = prior;
            for _ in 0..3 {
                let mut ll = noise;
                let mut rr = noise;
                let mut lr = 0.0;
                for (j, &(a, b)) in gain.iter().enumerate() {
                    ll += local_power[j] * a * a;
                    rr += local_power[j] * b * b;
                    lr += local_power[j] * a * b;
                }
                let det = (ll * rr - lr * lr).max(1e-24);
                let inverse_l = (rr * l - lr * r) / det;
                let inverse_r = (ll * r - lr * l) / det;
                for (j, &(a, b)) in gain.iter().enumerate() {
                    let estimate = local_power[j] * (a * inverse_l + b * inverse_r);
                    output[j][i] = estimate;
                    local_power[j] = 0.2 * prior[j] + 0.8 * estimate.norm_sqr();
                }
            }
        }
        for i in 0..FRAME {
            phase[i] += window[i] * window[i];
        }
        for (j, bins) in output.iter().enumerate() {
            for (i, value) in fft.backward(bins).into_iter().enumerate() {
                overlap[j][i] += value * window[i];
            }
            for i in 0..HOP {
                if (FRAME / 2..left.len() + FRAME / 2).contains(&(t + i)) {
                    let value = overlap[j][i] / phase[i].max(1e-6) * 32768.0;
                    frames[j].push(value.round().clamp(-32768.0, 32767.0) as i16);
                }
            }
            overlap[j].copy_within(HOP.., 0);
            overlap[j][FRAME - HOP..].fill(0.0);
            if frames[j].len() >= 4096 {
                analyzers[j].push(&frames[j])?;
                frames[j].clear();
            }
        }
        phase.copy_within(HOP.., 0);
        phase[FRAME - HOP..].fill(0.0);
    }
    let mut parts = Vec::new();
    for (mut analyzer, pcm) in analyzers.into_iter().zip(frames) {
        analyzer.push(&pcm)?;
        let analysis = analyzer.finish()?;
        let attacks: Vec<_> = analysis
            .note_events
            .events
            .iter()
            .filter(|n| (40..=88).contains(&n.midi) && n.onset_evidence >= 0.48)
            .collect();
        // Stable pan and pitch are also common in sung or keyboard tracks.
        // Require repeated broadband pluck/strum evidence in each candidate.
        let corroborated = attacks
            .iter()
            .filter(|n| {
                let index = analysis
                    .transients
                    .partition_point(|&t| t < n.start - 0.045);
                analysis
                    .transients
                    .get(index)
                    .is_some_and(|&t| t <= n.start + 0.045)
            })
            .count();
        if attacks.len() < 8 || corroborated * 100 < attacks.len() * 83 {
            continue;
        }
        let mut evidence: Vec<_> = attacks.iter().map(|n| n.note_evidence).collect();
        let middle = evidence.len() / 2;
        if *evidence.select_nth_unstable_by(middle, f32::total_cmp).1 >= 0.60 {
            parts.push(analysis.json());
        }
    }
    if parts.len() < 2 {
        parts.clear();
    }
    Ok(parts)
}

/// Both PCM arrays are valid for count 16 kHz samples for the lifetime of the call.
/// Free the returned JSON array with freetune_fingerprint_free.
#[no_mangle]
pub unsafe extern "C" fn freetune_chords_stereo_parts(
    left: *const i16,
    right: *const i16,
    count: usize,
) -> *mut c_char {
    if left.is_null() || right.is_null() || !(SAMPLE_RATE..=MAX_SAMPLES).contains(&count) {
        return std::ptr::null_mut();
    }
    catch_unwind(|| {
        let left = std::slice::from_raw_parts(left, count);
        let right = std::slice::from_raw_parts(right, count);
        analyze_parts(left, right)
            .ok()
            .and_then(|parts| CString::new(format!("[{}]", parts.join(","))).ok())
            .map_or(std::ptr::null_mut(), CString::into_raw)
    })
    .unwrap_or(std::ptr::null_mut())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_distinct_positions_and_ignores_identical_channels() {
        let window = std::array::from_fn(|i| 0.5 - 0.5 * (TAU * i as f32 / FRAME as f32).cos());
        let mut fft = RFft1D::new(FRAME);
        let mut left = Vec::new();
        let mut right = Vec::new();
        let sources = [(130.81, 0.25f32), (233.08, 0.78), (329.63, 1.32)];
        for i in 0..SAMPLE_RATE {
            let time = i as f32 / SAMPLE_RATE as f32;
            let mut l = 0.0;
            let mut r = 0.0;
            for (frequency, pan) in sources {
                let wave = 7000.0 * (TAU * frequency * time).sin();
                l += wave * pan.cos();
                r += wave * pan.sin();
            }
            left.push(l as i16);
            right.push(r as i16);
        }
        assert!(positions(&mut fft, &left, &left, &window).is_empty());
        let detected = positions(&mut fft, &left, &right, &window);
        assert_eq!(detected.len(), 3);
        for (observed, (_, expected)) in detected.into_iter().zip(sources) {
            assert!((observed - expected).abs() < 0.03);
        }
    }
}
