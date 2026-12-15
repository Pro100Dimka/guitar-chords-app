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
    diffuse: bool,
    covariance: Vec<[f64; 4]>,
    tonal: usize,
}

#[no_mangle]
pub extern "C" fn guitars_new() -> *mut std::ffi::c_void {
    Box::into_raw(Box::new(Evidence {
        hist: vec![0.; P],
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
            if c > 0.94 || p.abs() > 0.94 {
                s.hist[bin.min(P - 1)] += amp as f64;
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
    let mut hist = [0.; P];
    for (i, h) in hist.iter_mut().enumerate() {
        for j in i.saturating_sub(3)..=(i + 3).min(P - 1) {
            *h += s.hist[j] * (4 - i.abs_diff(j)) as f64;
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
    s.axes = peaks.iter().map(|i| *i as f32 / 50. - 1.).collect();
    let lr = independent(&s.frames, 0, 1);
    let ms = independent(&s.frames, 2, 3);
    s.diffuse = s.axes.len() < 2 && ms;
    if s.diffuse {
        s.axes = vec![0., 1.];
    } else if !lr && !ms {
        s.axes.clear();
    }
    s.axes.len().max(1)
}

#[no_mangle]
pub unsafe extern "C" fn guitars_masks(
    ptr: *mut std::ffi::c_void,
    data: *const f32,
    frames: usize,
    out: *mut f32,
) {
    let s = &*ptr.cast::<Evidence>();
    let n = s.axes.len();
    if n < 2 {
        return;
    }
    let masks = std::slice::from_raw_parts_mut(out, frames * B * n);
    for (z, row) in std::slice::from_raw_parts(data, frames * B * 4)
        .chunks_exact(4)
        .zip(masks.chunks_exact_mut(n))
    {
        let (_, p, _, d) = features(z);
        if s.diffuse {
            row[0] = direct(d);
            row[1] = 1. - row[0];
        } else {
            let mut sum = 0.;
            for (i, &a) in s.axes.iter().enumerate() {
                let weight = 1. / (0.004 + (p - a).powi(2)).powi(2);
                sum += weight;
                row[i] = weight;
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
