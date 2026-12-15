//! Blind spatial separation of the guitar bus. Analyse the whole recording
//! before rendering so part indices do not swap between adjacent windows.
const B: usize = 2049;
const P: usize = 101;
#[derive(Default)]
struct Evidence {
    hist: Vec<f64>,
    frames: Vec<[f32; 4]>,
    last: Vec<[f32; 4]>,
    axes: Vec<f32>,
    power_hist: Vec<f64>,
    local: Vec<[f32; 2]>,
    activity: Vec<f32>,
    profiles: Vec<f32>,
    covariance: Vec<[f64; 4]>,
    tonal: usize,
}

#[no_mangle]
pub extern "C" fn guitars_new() -> *mut std::ffi::c_void {
    Box::into_raw(Box::new(Evidence {
        hist: vec![0.; P],
        power_hist: vec![0.; P],
        local: vec![[0.; 2]; B],
        covariance: vec![[0.; 4]; B],
        last: vec![[0.; 4]; B],
        ..Default::default()
    }))
    .cast()
}

fn features(z: &[f32]) -> (f32, f32, f32, f32) {
    let l = z[0] * z[0] + z[1] * z[1];
    let r = z[2] * z[2] + z[3] * z[3];
    let dot = z[0] * z[2] + z[1] * z[3];
    let power = l + r;
    let pan = (r.sqrt() - l.sqrt()) / (r.sqrt() + l.sqrt() + 1e-15);
    let coherence = dot / ((l * r).sqrt() + 1e-15);
    (
        power.sqrt(),
        pan,
        coherence,
        (0.5 - dot / (power + 1e-15)).clamp(0., 1.),
    )
}

// Each frame is [2049][left.real,left.imag,right.real,right.imag].
#[no_mangle]
pub unsafe extern "C" fn guitars_scan(ptr: *mut std::ffi::c_void, data: *const f32, frames: usize) {
    let s = &mut *ptr.cast::<Evidence>();
    for frame in std::slice::from_raw_parts(data, frames * B * 4).chunks_exact(B * 4) {
        let mut flux = [0.; 4];
        let mut power = 0f32;
        let mut peak = 0f32;
        for k in 7..650 {
            let z = &frame[4 * k..];
            let cov = &mut s.covariance[k];
            cov[0] += (z[0] * z[0] + z[1] * z[1]) as f64;
            cov[1] += (z[2] * z[2] + z[3] * z[3]) as f64;
            cov[2] += (z[0] * z[2] + z[1] * z[3]) as f64;
            cov[3] += (z[1] * z[2] - z[0] * z[3]) as f64;
            let (amp, p, c, d) = features(&frame[4 * k..]);
            power += amp * amp;
            peak = peak.max(amp * amp);
            if amp < 1e-7 {
                s.last[k] = [0.; 4];
                continue;
            }
            let bin = ((p + 1.) * 50.).round() as usize;
            // Relaxing phase selection near the edges creates artificial
            // peaks at the cutoff. Only a silent channel has no phase.
            if c > 0.94 || p.abs() == 1. {
                s.hist[bin.min(P - 1)] += amp as f64;
                s.power_hist[bin.min(P - 1)] += (amp * amp) as f64;
            }
            let center = direct(d);
            let values = [
                (-p).max(0.),
                p.max(0.),
                center * center,
                (1. - center).powi(2),
            ];
            for j in 0..4 {
                let v = amp * values[j];
                flux[j] += (v - s.last[k][j]).max(0.);
                s.last[k][j] = v;
            }
        }
        if peak > power * 0.035 {
            s.tonal += 1;
        }
        s.frames.push(flux);
    }
}

// Independent attacks must recur in both directions during overlapping
// phrases. Compare against a time-shifted copy over the full recording.
fn independent(frames: &[[f32; 4]], a: usize, b: usize) -> bool {
    if frames.len() < 86 {
        return false;
    }
    let mut energy = [0f64; 2];
    for f in frames {
        for (i, j) in [a, b].iter().enumerate() {
            energy[i] += (f[*j] as f64).powi(2);
        }
    }
    if energy[0].min(energy[1]) < energy[0].max(energy[1]) * 0.003
        || energy[0].min(energy[1]) < 1e-10
    {
        return false;
    }
    // Remove the local texture floor before comparing onset trains.
    let novelty: Vec<_> = frames
        .iter()
        .enumerate()
        .map(|(i, f)| {
            let local = &frames[i.saturating_sub(5)..(i + 6).min(frames.len())];
            let mut out = [0.; 4];
            for j in [a, b] {
                out[j] =
                    (f[j] - local.iter().map(|g| g[j]).sum::<f32>() / local.len() as f32).max(0.);
            }
            out
        })
        .collect();
    let frames = &novelty;
    energy = [a, b].map(|j| frames.iter().map(|f| (f[j] as f64).powi(2)).sum());
    let norm = (energy[0] * energy[1]).sqrt();
    if norm < 1e-10 {
        return false;
    }
    let mut corr = 0f64;
    for lag in -22isize..=22 {
        let mut sum = 0.;
        for (i, f) in frames.iter().enumerate() {
            if let Some(g) = frames.get(i.wrapping_add_signed(lag)) {
                sum += f[a] as f64 * g[b] as f64;
            }
        }
        corr = corr.max(sum / norm);
    }
    if corr > 0.88 {
        return false;
    }
    let mut counts = [0; 2];
    let mut both = 0;
    for group in frames.chunks(86) {
        let mut peaks = [false; 2];
        for f in group {
            let x = f[a] as f64 * (frames.len() as f64 / energy[0]).sqrt();
            let y = f[b] as f64 * (frames.len() as f64 / energy[1]).sqrt();
            peaks[0] |= x > 1.4 && x > 2. * y;
            peaks[1] |= y > 1.4 && y > 2. * x;
        }
        for i in 0..2 {
            counts[i] += peaks[i] as usize;
        }
        both += (peaks[0] && peaks[1]) as usize;
    }
    both >= 2 && both * 4 >= counts[0].min(counts[1])
}

fn direct(d: f32) -> f32 {
    let center = 0.065 * (1. - d).powi(2);
    center / (center + d * d)
}

#[no_mangle]
pub unsafe extern "C" fn guitars_count(ptr: *mut std::ffi::c_void) -> usize {
    let s = &mut *ptr.cast::<Evidence>();
    // A fixed stereo effect is predictable from the other channel. Compare
    // the energy in the smaller eigenvalue across frequency bands.
    let mut residual = 0.;
    let mut total = 0.;
    for &[l, r, re, im] in &s.covariance {
        total += l + r;
        residual += 0.5 * (l + r - ((l - r).powi(2) + 4. * (re * re + im * im)).sqrt());
    }
    if residual <= total * 0.015 || s.tonal * 10 < s.frames.len() {
        return 1;
    }
    s.axes.clear();
    s.profiles.clear();
    if independent(&s.frames, 0, 1) || independent(&s.frames, 2, 3) {
        // Amplitude retains quieter instruments. Power favours prominent
        // notes over a broad floor of reverberation and separation noise.
        let mut peaks = directions(&s.hist);
        if peaks.len() < 2 {
            peaks = directions(&s.power_hist);
        }
        if peaks.len() >= 2 {
            s.axes = peaks.iter().map(|i| *i as f32 / 50. - 1.).collect();
        }
    }
    s.activity = vec![0.; s.axes.len()];
    s.local.fill([0.; 2]);
    s.axes.len().max(1)
}

fn directions(weights: &[f64]) -> Vec<usize> {
    let mut hist = [0.; P];
    for (i, h) in hist.iter_mut().enumerate() {
        for j in i.saturating_sub(3)..=(i + 3).min(P - 1) {
            *h += weights[j] * (4 - i.abs_diff(j)) as f64;
        }
    }
    let peak = hist.iter().copied().fold(0f64, f64::max);
    let mut bins: Vec<_> = (0..P)
        .filter(|&i| {
            hist[i] > peak * 0.09
                && (i == 0 || hist[i] > hist[i - 1])
                && (i == P - 1 || hist[i] >= hist[i + 1])
        })
        .collect();
    bins.sort_by(|&a, &b| hist[b].total_cmp(&hist[a]));
    let mut peaks = Vec::<usize>::new();
    for i in bins {
        if peaks.iter().all(|&j| {
            i.abs_diff(j) >= 12 && hist[i.min(j)..i.max(j)].iter().any(|v| *v < hist[i] * 0.65)
        }) {
            peaks.push(i);
        }
    }
    peaks.sort();
    peaks
}

#[no_mangle]
pub unsafe extern "C" fn guitars_axes(ptr: *mut std::ffi::c_void, out: *mut f32) {
    let s = &*ptr.cast::<Evidence>();
    std::slice::from_raw_parts_mut(out, s.axes.len()).copy_from_slice(&s.axes);
}

// Per-direction spectral envelopes learned from isolated excerpts.
// Two sets of eight bands per part: sustained and attack.
#[no_mangle]
pub unsafe extern "C" fn guitars_profiles(ptr: *mut std::ffi::c_void, data: *const f32) {
    let s = &mut *ptr.cast::<Evidence>();
    s.profiles = std::slice::from_raw_parts(data, 16 * s.axes.len()).to_vec();
}

#[no_mangle]
pub unsafe extern "C" fn guitars_masks(
    ptr: *mut std::ffi::c_void,
    data: *const f32,
    frames: usize,
    out: *mut f32,
) {
    let s = &mut *ptr.cast::<Evidence>();
    let n = s.axes.len();
    if n < 2 {
        return;
    }
    let masks = std::slice::from_raw_parts_mut(out, frames * B * n);
    let mut support = vec![0.; n];
    let mut attack = vec![0.; n];
    for (frame, rows) in std::slice::from_raw_parts(data, frames * B * 4)
        .chunks_exact(4 * B)
        .zip(masks.chunks_exact_mut(B * n))
    {
        // Estimate each partial's direction over several hops. Keep this
        // history across calls, including at FFT adapter block boundaries.
        support.fill(0.);
        for (k, z) in frame.chunks_exact(4).enumerate() {
            let l = z[0] * z[0] + z[1] * z[1];
            let r = z[2] * z[2] + z[3] * z[3];
            let local = &mut s.local[k];
            local[0] = 0.6 * local[0] + l;
            local[1] = 0.6 * local[1] + r;
            if (7..650).contains(&k) {
                let (_, p, _, _) = features(z);
                for (v, axis) in support.iter_mut().zip(&s.axes) {
                    *v += (l + r) / (1. + ((p - axis) / 0.18).powi(2)).powi(2);
                }
            }
        }
        for ((prior, v), a) in s.activity.iter_mut().zip(&support).zip(&mut attack) {
            *a = ((*v - 0.28 * *prior) / (*v + 1e-20)).max(0.);
            *prior = 0.72 * *prior + *v;
        }
        let floor = 0.01 * s.activity.iter().sum::<f32>() + 1e-20;
        for (k, row) in rows.chunks_exact_mut(n).enumerate() {
            // The Hann main lobe spans adjacent bins. Avoid sending one
            // note's flanks to another instrument on an instantaneous pan flip.
            let mut power = s.local[k];
            for j in [k.saturating_sub(1), (k + 1).min(B - 1)] {
                for (v, side) in power.iter_mut().zip(s.local[j]) {
                    *v += 0.45 * side;
                }
            }
            let [l, r] = power.map(f32::sqrt);
            let mut pan = (r - l) / (r + l + 1e-15);
            // Respond promptly to a new attack at a known position,
            // even when another guitar is ringing in the same band.
            let (_, instant, phase, _) = features(&frame[4 * k..]);
            if phase > 0.96 || instant.abs() == 1. {
                let distance = s
                    .axes
                    .iter()
                    .map(|p| (p - instant).abs())
                    .fold(1., f32::min);
                pan += (instant - pan) * 0.85 / (1. + (distance / 0.09).powi(2));
            }
            let band = [15, 24, 38, 61, 98, 157, 251].partition_point(|&edge| k >= edge);
            let mut sum = 0.;
            for (i, &axis) in s.axes.iter().enumerate() {
                let mut weight = (s.activity[i] + floor) / (0.012 + (pan - axis).powi(2)).powi(2);
                if !s.profiles.is_empty() && (7..650).contains(&k) {
                    let j = 16 * i + band;
                    let tone = s.profiles[j];
                    let pick = s.profiles[j + 8];
                    // Bound the influence of timbre. The same instrument can
                    // change register or switch effects between phrases.
                    let ambiguity = ((pan - axis).abs() / 0.22).min(1.);
                    weight *= 1. + ambiguity * (tone + attack[i] * (pick - tone) - 1.);
                }
                row[i] = weight;
                sum += weight;
            }
            for weight in row {
                *weight /= sum;
            }
        }
    }
}
#[no_mangle]
pub unsafe extern "C" fn guitars_free(ptr: *mut std::ffi::c_void) {
    drop(Box::from_raw(ptr.cast::<Evidence>()));
}
