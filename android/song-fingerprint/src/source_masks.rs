//! Source evidence on the same clock as the full-mix transcription.  This is
//! an event mask, not an assumption that a pitch range identifies a source.
//! The percussive and harmonic views share the existing STFT. No PCM copies,
//! extra FFT or additional model pass are needed.
use super::{Feature, HOP, SAMPLE_RATE, WINDOW};
use crate::note_events::NoteEvent;
use num_complex::Complex32;
use std::fmt::Write;
use std::sync::OnceLock;

const FIRST: usize = 28; // E1
const COUNT: usize = 85;
const STEP: f64 = HOP as f64 / SAMPLE_RATE as f64;
const HARMONICS: [usize; 4] = [0, 12, 19, 24];

// Compact log magnitude and peak displacement. 15 minutes at a 64 ms hop
// requires < 2.6 MiB in the analyzer, even in passages with many onsets.
#[derive(Clone)]
pub(super) struct Spectrum {
    level: [u8; COUNT],
    cents: [i8; COUNT],
    bands: [f32; 3],
}

fn bins() -> &'static [f32; COUNT] {
    static BINS: OnceLock<[f32; COUNT]> = OnceLock::new();
    BINS.get_or_init(|| {
        std::array::from_fn(|i| {
            440.0 * WINDOW as f32 / SAMPLE_RATE as f32
                * 2f32.powf(((FIRST + i) as f32 - 69.0) / 12.0)
        })
    })
}

pub(super) fn measure(spectrum: &[Complex32]) -> Spectrum {
    let mut out = Spectrum {
        level: [0; COUNT],
        cents: [0; COUNT],
        bands: [0.0; 3],
    };
    for (i, &center) in bins().iter().enumerate() {
        let radius = (center * 0.028).max(1.0);
        let lo = (center - radius).ceil() as usize;
        let hi = ((center + radius).floor() as usize).min(spectrum.len() - 2);
        let mut peak = lo;
        let mut energy = 0.0;
        for (j, bin) in spectrum[lo..=hi].iter().enumerate() {
            let power = bin.norm_sqr();
            energy += power;
            if power > spectrum[peak].norm_sqr() {
                peak = lo + j;
            }
        }
        let band = if i < 20 {
            0
        } else if i < 52 {
            1
        } else {
            2
        };
        out.bands[band] += energy;
        // 0.5 dB per step. The strongest Hann-windowed sine is ~66 dB.
        out.level[i] = (120.0 + 20.0 * energy.max(1e-6).log10()).clamp(0., 255.) as u8;
        let a = spectrum[peak - 1].norm_sqr();
        let b = spectrum[peak].norm_sqr();
        let c = spectrum[peak + 1].norm_sqr();
        let delta = (0.5 * (c - a) / (2.0 * b - a - c).max(1e-12)).clamp(-0.5, 0.5);
        out.cents[i] = (1731.23 * ((peak as f32 + delta) / center - 1.0)).clamp(-50., 50.) as i8;
    }
    out.bands.iter_mut().for_each(|v| *v = v.sqrt());
    out
}

// Spectral novelty is used for metrical accent votes, independently of
// successful chord decoding. Signed energy differences discount steady beds.
pub(super) fn rhythm_cues(frames: &[Feature]) -> Vec<(f64, f64)> {
    let mut result = Vec::new();
    let mut level = [0.0_f32; 3];
    for (i, frame) in frames.iter().enumerate() {
        let now = &frame.spectrum.bands;
        let prev = &frames[i.saturating_sub(2)];
        let mut rise = [0.0; 3];
        for k in 0..3 {
            level[k] = (level[k] * 0.94).max(now[k]);
            rise[k] = ((now[k] - prev.spectrum.bands[k]) / level[k].max(0.18)).max(0.0);
        }
        let chroma: f32 = frame
            .chroma
            .iter()
            .zip(prev.chroma)
            .map(|(a, b)| (a - b).max(0.0))
            .sum();
        let vote =
            (0.55 * rise[0] + 0.15 * rise[1] + 0.3 * rise[2] + 0.28 * chroma.min(1.0)).min(1.0);
        if vote > 0.12 && frame.rms > 0.0003 {
            result.push((i as f64 * STEP, f64::from(vote)));
        }
    }
    result
}

// A frequency median estimates the broadband component, a time median the
// persistent narrow-band component. Work in log magnitude to retain weak
// upper partials in a dense mix. Ignore boundary bins for the noise estimate.
fn harmonicity(frames: &[Feature], i: usize, pitch: usize) -> (f32, f32) {
    let row = &frames[i].spectrum.level;
    let mut temporal = std::array::from_fn::<_, 5, _>(|j| {
        frames[(i + j).saturating_sub(2).min(frames.len() - 1)]
            .spectrum
            .level[pitch]
    });
    temporal.sort_unstable();
    let mut frequency = [1usize, 2, 3, 4, 5].map(|distance| {
        row[pitch.saturating_sub(distance)].min(row[(pitch + distance).min(COUNT - 1)])
    });
    frequency.sort_unstable();
    let tone = (temporal[2].min(row[pitch]) as f32 - frequency[2] as f32) / 32.;
    let hit = (row[pitch].min(frequency[2]) as f32 - temporal[2] as f32) / 24.;
    (tone.clamp(0., 1.), hit.clamp(0., 1.))
}

#[derive(Debug, Clone, Default)]
pub(super) struct Masks(Vec<[u8; 4]>);

impl Masks {
    pub(super) fn new(frames: &[Feature], notes: &[NoteEvent]) -> Self {
        let mut data = Vec::with_capacity(notes.len());
        for n in notes {
            if !(FIRST..=88).contains(&n.midi) || frames.is_empty() {
                data.push([0; 4]);
                continue;
            }
            let pitch = n.midi - FIRST;
            let start = ((n.start / STEP).round() as usize).min(frames.len() - 1);
            let end = ((n.end / STEP).ceil() as usize).clamp(start + 1, frames.len());
            let mut tone = 0f32;
            let mut peak = 0u8;
            let mut drift = 0.0;
            let mut count = 0;
            let mut noise = 0f32;
            let mut decay = 0f32;
            let mut weight = 0f32;
            for h in HARMONICS {
                let bin = pitch + h;
                if bin >= COUNT {
                    continue;
                }
                let mut early = 0;
                let mut low = 50;
                let mut high = -50;
                let mut sustained = 0;
                let mut support = 0.0;
                // Limit work on very long overlapping notes. The early timbre
                // and first decay already distinguish most plucks.
                for i in start..end.min(start + 20) {
                    let spec = &frames[i].spectrum;
                    let (h, p) = harmonicity(frames, i, bin);
                    noise = noise.max(p);
                    if i <= start + 2 {
                        early = early.max(spec.level[bin]);
                    }
                    if h > 0.42 && spec.level[bin] > 60 {
                        low = low.min(spec.cents[bin] as i32);
                        high = high.max(spec.cents[bin] as i32);
                        sustained += 1;
                    }
                    support += h;
                }
                peak = peak.max(early);
                let w = if h == 0 { 2.0 } else { 1.0 };
                weight += w;
                tone += w * support / (end - start).min(20) as f32;
                if sustained >= 4 {
                    drift += (high - low) as f32;
                    count += 1;
                }
                let tail = &frames[(start + 6).min(end - 1)].spectrum.level;
                let before = &frames[start.saturating_sub(3)].spectrum.level;
                let rise = (early as f32 - before[bin] as f32) / 30.;
                let fall = (early as f32 - tail[bin] as f32) / 20.;
                decay += w * rise.clamp(0., 1.) * (0.4 + 0.6 * fall.clamp(0., 1.));
            }
            let unit = |v: f32| (100. * v.clamp(0., 1.)).round() as u8;
            data.push(if peak < 45 {
                [0; 4]
            } else {
                [
                    unit(tone / weight),
                    unit(decay / weight),
                    unit(drift / (60. * count.max(1) as f32)),
                    unit(noise),
                ]
            });
        }
        Self(data)
    }
    pub(super) fn append(&self, out: &mut String) {
        if self.0.is_empty() {
            return;
        }
        out.push_str(",\"sourceEvidence\":{\"version\":1,\"masks\":[");
        for (i, [tone, pluck, drift, noise]) in self.0.iter().enumerate() {
            if i > 0 {
                out.push(',')
            }
            let _ = write!(out, "[{tone},{pluck},{drift},{noise}]");
        }
        out.push_str("]}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn spectral_features_keep_a_sustained_tone_and_reject_an_impulse() {
        let mut bins_data = vec![Complex32::default(); WINDOW / 2 + 1];
        let a = bins()[69 - FIRST].round() as usize;
        bins_data[a].re = 55.;
        let spec = measure(&bins_data);
        let mut frames = vec![
            Feature {
                chroma: [0.; 12],
                bass: [0.; 12],
                rms: 0.2,
                tonal: 1.,
                low_guitar: [(0., 0.); super::super::LOW_GUITAR_PITCHES],
                spectrum: spec
            };
            14
        ];
        assert_eq!(rhythm_cues(&frames).len(), 0);
        assert_eq!(harmonicity(&frames, 4, 69 - FIRST), (1., 0.));
        bins_data.fill(Complex32::new(12., 0.));
        frames[6].spectrum = measure(&bins_data);
        let (tone, hit) = harmonicity(&frames, 6, 76 - FIRST);
        assert_eq!(tone, 0.);
        assert!(hit > 0.75);
        assert!(!rhythm_cues(&frames).is_empty());
    }
}
