//! Beat This! small0 (MIT): full-mix beat/downbeat observations, independent
//! of guitar note detection. No audio, reference score or network is retained.
use crate::chord_notes::BandlimitedResampler;
use chfft::RFft1D;
use std::sync::{Arc, OnceLock};
use tract_nnef::prelude::*;

const FFT: usize = 1024;
const HOP: usize = 441;
const MELS: usize = 128;
const FRAMES: usize = 1500;
const BORDER: usize = 6;
const STEP: usize = FRAMES - BORDER * 2;
const BYTES: &[u8] = include_bytes!("../models/beat-this/small0.nnef.tar");
static MODEL: OnceLock<Result<Arc<TypedSimplePlan>, String>> = OnceLock::new();

pub(crate) struct Analyzer {
    resampler: BandlimitedResampler,
    fft: RFft1D<f32>,
    window: Vec<f32>,
    bands: Vec<Vec<(usize, f32)>>,
    pcm: Vec<f32>,
    base: usize,
    received: usize,
    next: usize,
    features: Vec<f32>,
}

fn mel(hz: f64) -> f64 {
    if hz < 1000.0 {
        hz / (200.0 / 3.0)
    } else {
        15.0 + (hz / 1000.0).ln() / (6.4f64.ln() / 27.0)
    }
}

impl Analyzer {
    pub(crate) fn new() -> Self {
        let edges: Vec<_> = (0..MELS + 2)
            .map(|i| {
                let m = mel(30.0) + (mel(11000.0) - mel(30.0)) * i as f64 / (MELS + 1) as f64;
                if m < 15.0 {
                    m * (200.0 / 3.0)
                } else {
                    1000.0 * ((m - 15.0) * (6.4f64.ln() / 27.0)).exp()
                }
            })
            .collect();
        let bands = (0..MELS)
            .map(|m| {
                (0..=FFT / 2)
                    .filter_map(|bin| {
                        let hz = bin as f64 * 22050.0 / FFT as f64;
                        let weight = ((hz - edges[m]) / (edges[m + 1] - edges[m]))
                            .min((edges[m + 2] - hz) / (edges[m + 2] - edges[m + 1]));
                        (weight > 0.0).then_some((bin, weight as f32))
                    })
                    .collect()
            })
            .collect();
        Self {
            resampler: BandlimitedResampler::new(),
            fft: RFft1D::new(FFT),
            window: (0..FFT)
                .map(|i| (0.5 - 0.5 * (std::f64::consts::TAU * i as f64 / FFT as f64).cos()) as f32)
                .collect(),
            bands,
            pcm: vec![],
            base: 0,
            received: 0,
            next: 0,
            features: vec![],
        }
    }

    pub(crate) fn push(&mut self, pcm: &[i16]) {
        let samples = self.resampler.push(pcm);
        self.received += samples.len();
        self.pcm.extend(samples);
        self.extract(false);
    }

    fn extract(&mut self, flush: bool) {
        while self.next * HOP <= self.received {
            let center = self.next * HOP;
            if !flush && center + FFT / 2 >= self.received {
                break;
            }
            let frame: Vec<f32> = (0..FFT)
                .map(|i| {
                    let mut at = (center as isize + i as isize - (FFT / 2) as isize).unsigned_abs();
                    if at >= self.received {
                        at = 2 * self.received - 2 - at;
                    }
                    self.pcm[at - self.base] * self.window[i]
                })
                .collect();
            let magnitudes: Vec<_> = self
                .fft
                .forward(&frame)
                .iter()
                .map(|v| v.norm() / 32.0)
                .collect();
            for band in &self.bands {
                let value = band
                    .iter()
                    .map(|&(bin, weight)| magnitudes[bin] * weight)
                    .sum::<f32>();
                self.features.push((1000.0 * value).ln_1p());
            }
            self.next += 1;
        }
        let discard_to = (self.next * HOP).saturating_sub(FFT / 2).min(self.received);
        self.pcm.drain(..discard_to - self.base);
        self.base = discard_to;
    }

    pub(crate) fn finish(self) -> Result<Vec<[f32; 2]>, &'static str> {
        infer(&self.finish_mels()?)
    }

    pub(crate) fn finish_mels(mut self) -> Result<Vec<f32>, &'static str> {
        let tail = self.resampler.finish();
        self.received += tail.len();
        self.pcm.extend(tail);
        if self.received < 22050 {
            return Err("RhythmTooShort");
        }
        self.extract(true);
        Ok(self.features)
    }
}

fn model() -> Result<&'static Arc<TypedSimplePlan>, &'static str> {
    MODEL
        .get_or_init(|| {
            let graph = tract_nnef::nnef()
                .model_for_read(&mut std::io::Cursor::new(BYTES))
                .map_err(|e| e.to_string())?;
            if graph
                .input_fact(0)
                .map_err(|e| e.to_string())?
                .shape
                .as_concrete()
                != Some(&[1, FRAMES, MELS])
            {
                return Err("Expected beat model [1,1500,128]".to_owned());
            }
            graph
                .into_optimized()
                .and_then(|g| g.into_runnable())
                .map_err(|e| e.to_string())
        })
        .as_ref()
        .map_err(|_| "RhythmModelUnavailable")
}

fn infer(features: &[f32]) -> Result<Vec<[f32; 2]>, &'static str> {
    let count = features.len() / MELS;
    let model = model()?;
    let mut starts: Vec<_> = (0..count)
        .step_by(STEP)
        .map(|s| s as isize - BORDER as isize)
        .collect();
    if count > STEP {
        *starts.last_mut().unwrap() = count as isize - (FRAMES - BORDER) as isize;
    }
    let mut logits = vec![[f32::NEG_INFINITY; 2]; count];
    // Keep the first prediction in the final overlap, matching upstream.
    for start in starts.into_iter().rev() {
        let mut input = vec![0f32; FRAMES * MELS];
        let a = start.max(0) as usize;
        let b = (start + FRAMES as isize).min(count as isize) as usize;
        input[(a as isize - start) as usize * MELS..(b as isize - start) as usize * MELS]
            .copy_from_slice(&features[a * MELS..b * MELS]);
        let outputs = model
            .run(tvec!(Tensor::from_shape(&[1, FRAMES, MELS], &input)
                .map_err(|_| "RhythmModelInput")?
                .into()))
            .map_err(|_| "RhythmModelInference")?;
        if outputs.len() != 2 {
            return Err("RhythmModelOutputs");
        }
        for (head, output) in outputs.iter().enumerate() {
            let view = output
                .to_plain_array_view::<f32>()
                .map_err(|_| "RhythmModelOutput")?;
            if view.shape() != [1, FRAMES] {
                return Err("RhythmModelShape");
            }
            let a = (start + BORDER as isize).max(0) as usize;
            let b = (start + (FRAMES - BORDER) as isize).min(count as isize) as usize;
            for (i, row) in logits.iter_mut().enumerate().take(b).skip(a) {
                let value = view[[0, (i as isize - start) as usize]];
                if !value.is_finite() {
                    return Err("RhythmModelFinite");
                }
                row[head] = value;
            }
        }
    }
    Ok(logits)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn features_do_not_depend_on_input_chunks() {
        let pcm: Vec<_> = (0..32000)
            .map(|i| (10000.0 * (i as f32 * 0.12).sin()) as i16)
            .collect();
        let extract = |chunk| {
            let mut a = Analyzer::new();
            for input in pcm.chunks(chunk) {
                a.push(input);
            }
            let tail = a.resampler.finish();
            a.received += tail.len();
            a.pcm.extend(tail);
            a.extract(true);
            assert!(a.pcm.len() <= FFT);
            a.features
        };
        let features = extract(16384);
        assert_eq!(features, extract(137));
        assert_eq!(features.len(), 101 * MELS);
        assert!(features.iter().all(|v| v.is_finite() && *v >= 0.0));
    }
}
