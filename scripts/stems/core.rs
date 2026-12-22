//! Shared portable stem renderer. No filesystem, device, GPU or Python dependency.
//! Input: contiguous float32 [6,2,343980], output: six interleaved stereo blocks.
mod guitars;
const N: usize = 343980;
const OVERLAP: usize = N / 4;
const STEP: usize = N - OVERLAP;
const RATE: usize = 44100;

/// Shared scheduling policy. The host reports resources only. Neither audio,
/// device identifiers nor platform names participate in these decisions.
/// Pressure: 0 = nominal, 1 = warm or unknown, 2 = hot or power saving.
#[no_mangle]
pub extern "C" fn stems_capacity(mode: i32, cores: i32, spare_mib: i32, pressure: i32) -> i32 {
    let limited = pressure >= 2;
    let parallel = !limited && cores >= 4;
    match mode {
        // Keep one core free for synthesis and the UI. Only use the
        // seventh inference thread under the normal CPU arena budget.
        0 if cores >= 8 && pressure == 0 && spare_mib >= 1792 => 7,
        0 => cores.clamp(1, if limited { 2 } else { 6 }),
        1 => (parallel && spare_mib >= 2304) as i32, // overlap decode or prefetch in RAM
        2 if parallel && cores >= 6 && spare_mib >= 1536 => 3,
        2 if parallel && spare_mib >= 1024 => 2,
        2 => 1, // serial cleanup
        // The bounded graph retains ~840 MiB. Leave room for mapped
        // outputs, the original mix and the rest of the import pipeline.
        3 => (spare_mib >= 1792) as i32,
        4 => (parallel && pressure == 0) as i32, // spin only during inference
        5 => (parallel && spare_mib >= 1024) as i32, // file-backed prefetch
        // Concurrent runs share one CPU pool but retain separate workspaces.
        // Budget for ~0.8 GiB per slot plus the rest of the import.
        6 if cores >= 6 && pressure == 0 && spare_mib >= 3584 => 3,
        6 if cores >= 6 && pressure == 0 && spare_mib >= 2816 => 2,
        6 => 1,
        // After allocation, check remaining headroom rather than reserving twice.
        7 => (cores >= 6 && pressure == 0 && spare_mib >= 768) as i32,
        _ => 0,
    }
}

/// Conservative fallback for untrimmed MPEG-1 Layer III PCM on Apple.
/// A granule is 576 samples. Look for digital zero, low-level filter
/// pre-ringing and a rise at the granule boundary. Silence alone, an
/// immediate attack or an ambiguous lead-in must leave sample zero alone.
/// # Safety
/// Input contains at least 1152 * channels contiguous f32 samples.
#[no_mangle]
pub unsafe extern "C" fn stems_mp3_preroll(input: *const f32, channels: usize) -> usize {
    if input.is_null() || !(1..=2).contains(&channels) {
        return 0;
    }
    let pcm = std::slice::from_raw_parts(input, 1152 * channels);
    let peak = |start, end| pcm[start * channels..end * channels]
        .iter().fold(0f32, |v, s| v.max(s.abs()));
    let floor = peak(256, 512);
    let rise = peak(512, 576);
    let signal = peak(576, 1152);
    if peak(0, 256) == 0. && floor > 0. && floor < 0.1 * signal
        && rise > 2. * floor && rise < 0.65 * signal && rise <= 0.001 {
        576
    } else {
        0
    }
}

/// 44.1 kHz stereo to 16 kHz. Keep the Python filter, phase rounding,
/// reflected edges and accumulation order used by both transcription models.
/// # Safety
/// Nonoverlapping buffers: frames stereo pairs, 1025 x 92 coefficients,
/// and count writable stereo pairs. All are contiguous and f32 aligned.
#[no_mangle]
pub unsafe extern "C" fn stems_resample_16k(
    input: *const [f32; 2], frames: usize, bank: *const [f32; 92],
    output: *mut [f32; 2], count: usize,
) -> usize {
    if input.is_null() || output.is_null() || bank.is_null()
        || !(92..=900 * RATE).contains(&frames) || count != ((frames as u64 * 160 + 440) / 441) as usize {
        return 0;
    }
    let samples = std::slice::from_raw_parts(input, frames);
    let filters = std::slice::from_raw_parts(bank, 1025);
    let out = std::slice::from_raw_parts_mut(output, count);
    let mut edge = [[0.; 2]; 92];
    for (i, pair) in out.iter_mut().enumerate() {
        let position = (i as u64) * 441;
        let center = (position / 160) as usize;
        let phase = ((position % 160 * 1024 + 80) / 160) as usize;
        let window = if center >= 45 && center + 46 < frames {
            &samples[center - 45..center + 47]
        } else {
            for (j, sample) in edge.iter_mut().enumerate() {
                let k = (center + j).abs_diff(45);
                *sample = samples[if k < frames { k } else { 2 * (frames - 1) - k }];
            }
            &edge[..]
        };
        let mut sum = [0.0f32; 2];
        for (s, w) in window.iter().zip(&filters[phase]) {
            sum[0] += s[0] * w;
            sum[1] += s[1] * w;
        }
        *pair = sum;
    }
    count
}

/// Synthesize one 44.1 kHz channel of the frequency branch. The exported
/// model uses an orthonormal DFT and a periodic Hann with 75% overlap.
/// # Safety
/// Input is [2,2049,340] real/imaginary. Output is one disjoint writable
/// time-domain channel of N samples, initialized with the waveform branch.
#[no_mangle]
pub unsafe extern "C" fn stems_add_spectrum(input: *const f32, output: *mut f32) {
    const SIZE: usize = 4096;
    const FRAMES: usize = 340;
    const HALF: usize = SIZE / 2;
    const HOP: usize = SIZE / 4;
    const CROP: usize = HALF + 1536;
    let z = std::slice::from_raw_parts(input, 2 * (HALF + 1) * FRAMES);
    let out = std::slice::from_raw_parts_mut(output, N);
    let angle = std::f64::consts::TAU / SIZE as f64;
    let mut roots = Vec::with_capacity(SIZE);
    for stage in 0..12 {
        let step = HALF >> stage;
        for j in 0..(1 << stage) {
            let (s, c) = (angle * (j * step) as f64).sin_cos();
            roots.push([c as f32, s as f32]);
        }
    }
    let window: Vec<f32> = (0..SIZE)
        .map(|i| ((1. - (angle * i as f64).cos()) / (2. * 64. * 1.5)) as f32)
        .collect();
    // Process four adjacent frames together. Each lane follows the same
    // butterfly order, allowing SIMD on both ARM64 and x86 without changing
    // floating point precision or reassociating overlapping frame sums.
    const LANES: usize = 4;
    let mut x = vec![[[0f32; LANES]; 2]; SIZE];
    for frame in (0..FRAMES).step_by(LANES) {
        // In bit-reversed order the first pair is k and HALF+k. Both
        // come from the positive spectrum, with a conjugate for HALF+k
        // except at Nyquist. The first twiddle is exactly (1, 0).
        for (i, pair) in x.chunks_exact_mut(2).enumerate() {
            let bin = i.reverse_bits() >> (usize::BITS - 11);
            let a = bin * FRAMES + frame;
            let b = (HALF - bin) * FRAMES + frame;
            let imag = (HALF + 1) * FRAMES;
            for lane in 0..LANES {
                let ar = z[a + lane];
                let ai = z[imag + a + lane];
                let br = z[b + lane];
                let bi = z[imag + b + lane];
                let bi = if bin == 0 { bi } else { -bi };
                pair[0][0][lane] = ar + br;
                pair[0][1][lane] = ai + bi;
                pair[1][0][lane] = ar - br;
                pair[1][1][lane] = ai - bi;
            }
        }
        for stage in 1..12 {
            let half = 1 << stage;
            let factors = &roots[half - 1..2 * half - 1];
            for group in x.chunks_exact_mut(2 * half) {
                let (a, b) = group.split_at_mut(half);
                for ((u, v), &[c, s]) in a.iter_mut().zip(b).zip(factors) {
                    for lane in 0..LANES {
                        let (r, i) = (v[0][lane], v[1][lane]);
                        let (re, im) = (r * c - i * s, r * s + i * c);
                        v[0][lane] = u[0][lane] - re;
                        v[1][lane] = u[1][lane] - im;
                        u[0][lane] += re;
                        u[1][lane] += im;
                    }
                }
            }
        }
        for lane in 0..LANES {
            let start = (frame + lane) * HOP;
            let lo = start.max(CROP);
            let hi = (start + SIZE).min(CROP + N);
            for i in lo..hi {
                out[i - CROP] += x[i - start][0][lane] * window[i - start];
            }
        }
    }
}

#[derive(Default)]
struct Activity {
    energy: f64,
    peak: f64,
    block: f64,
    count: usize,
}
impl Activity {
    fn add(&mut self, l: f32, r: f32) {
        let power = (l as f64 * l as f64 + r as f64 * r as f64) * 0.5;
        self.energy += power;
        self.block += power;
        self.count += 1;
        if self.count == RATE {
            self.peak = self.peak.max(self.block);
            self.block = 0.;
            self.count = 0;
        }
    }
}

pub struct Renderer {
    tail: Vec<f32>,
    activity: [Activity; 7],
    started: bool,
    done: bool,
}

#[no_mangle]
pub extern "C" fn stems_new() -> *mut Renderer {
    Box::into_raw(Box::new(Renderer {
        tail: vec![0.; 12 * OVERLAP],
        activity: Default::default(),
        started: false,
        done: false,
    }))
}

#[no_mangle]
pub extern "C" fn stems_stride() -> usize {
    STEP
}

/// # Safety
/// State is exclusive and live. Input and output are disjoint. Mix contains
/// valid stereo frames. Prediction and output contain 12*N floats each.
/// The last call passes last=1 and the exact unpadded frame count.
#[no_mangle]
pub unsafe extern "C" fn stems_render(
    state: *mut Renderer,
    mix: *const f32,
    prediction: *const f32,
    valid: usize,
    last: u8,
    output: *mut f32,
) -> usize {
    if state.is_null()
        || mix.is_null()
        || prediction.is_null()
        || output.is_null()
        || valid == 0
        || valid > N
        || (last == 0 && valid != N)
    {
        return 0;
    }
    let s = &mut *state;
    if s.done || (s.started && valid <= OVERLAP) {
        return 0;
    }
    let x = std::slice::from_raw_parts(mix, 2 * valid);
    let y = std::slice::from_raw_parts(prediction, 12 * N);
    let out = std::slice::from_raw_parts_mut(output, 12 * N);
    let count = if last != 0 { valid } else { STEP };
    for i in 0..count {
        s.activity[6].add(x[2 * i], x[2 * i + 1]);
    }
    for j in 0..6 {
        let stereo = &mut out[2 * N * j..2 * N * (j + 1)];
        let src = &y[2 * j * N..2 * (j + 1) * N];
        let (left, right) = src.split_at(N);
        let tail = &mut s.tail[2 * j * OVERLAP..2 * (j + 1) * OVERLAP];
        let (lprev, rprev) = tail.split_at_mut(OVERLAP);
        // Finish the overlap first, then interleave the unaffected samples
        // in one contiguous pass with no per-sample edge checks.
        let blend = if s.started { OVERLAP } else { 0 };
        for i in 0..blend {
            let a = i as f32 / (OVERLAP - 1) as f32;
            stereo[2 * i] = lprev[i] + a * (left[i] - lprev[i]);
            stereo[2 * i + 1] = rprev[i] + a * (right[i] - rprev[i]);
        }
        for (pair, (&l, &r)) in stereo[2 * blend..2 * count]
            .chunks_exact_mut(2)
            .zip(left[blend..count].iter().zip(&right[blend..count]))
        {
            pair.copy_from_slice(&[l, r]);
        }
        if last == 0 {
            lprev.copy_from_slice(&left[STEP..]);
            rprev.copy_from_slice(&right[STEP..]);
        }
        for pair in stereo[..2 * count].chunks_exact(2) {
            s.activity[j].add(pair[0], pair[1]);
        }
    }
    s.started = true;
    s.done = last != 0;
    count
}

/// # Safety
/// State is live. Return a bit per active stem. Compare one-second peak
/// power as well as integrated power so short solos can survive.
#[no_mangle]
pub unsafe extern "C" fn stems_active(state: *const Renderer) -> u32 {
    let s = &*state;
    let mix = &s.activity[6];
    let mut bits = 0;
    for (j, a) in s.activity[..6].iter().enumerate() {
        if a.energy > 1e-10
            && (a.energy > mix.energy * 0.001
                || a.peak.max(a.block) > mix.peak.max(mix.block) * 0.01)
        {
            bits |= 1 << j;
        }
    }
    bits
}

/// # Safety
/// Pass the handle returned by stems_new exactly once.
#[no_mangle]
pub unsafe extern "C" fn stems_free(state: *mut Renderer) {
    if !state.is_null() {
        drop(Box::from_raw(state));
    }
}
