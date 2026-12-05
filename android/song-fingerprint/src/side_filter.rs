use chfft::RFft1D;
use num_complex::Complex32;
use std::collections::VecDeque;

const FRAME: usize = 1024;
const HOP: usize = 192;
const RADIUS: usize = 5;
const BINS: usize = FRAME / 2 + 1;

struct Spectrum {
    bins: Vec<Complex32>,
    magnitude: [f32; BINS],
}

/// Harmonic/percussive masking of the stereo difference at 16 kHz. Delay
/// output until the mask has its future frames, then discard the centered pad.
pub struct SideFilter {
    fft: RFft1D<f32>,
    window: [f32; FRAME],
    gain: [f32; BINS],
    pcm: VecDeque<f32>,
    spectra: VecDeque<Spectrum>,
    overlap: [f32; FRAME],
    weight: [f32; FRAME],
    skip: usize,
    input_len: usize,
    output_len: usize,
}

impl SideFilter {
    pub fn new() -> Self {
        Self {
            fft: RFft1D::new(FRAME),
            window: std::array::from_fn(|index| {
                0.5 - 0.5 * (std::f32::consts::TAU * index as f32 / FRAME as f32).cos()
            }),
            gain: std::array::from_fn(|bin| {
                let hz = bin as f32 * 16000.0 / FRAME as f32;
                ((hz - 75.0) / 120.0).clamp(0.0, 1.0)
                    * ((4200.0 - hz) / 1700.0).clamp(0.0, 1.0)
            }),
            pcm: VecDeque::from(vec![0.0; FRAME / 2]),
            spectra: VecDeque::with_capacity(2 * RADIUS + 1),
            overlap: [0.0; FRAME],
            weight: [0.0; FRAME],
            skip: FRAME / 2,
            input_len: 0,
            output_len: 0,
        }
    }

    pub fn push(&mut self, samples: &[i16]) -> Result<Vec<i16>, &'static str> {
        if self.input_len + samples.len() > 900 * 16000 {
            return Err("AudioTooLong");
        }
        self.input_len += samples.len();
        self.pcm.extend(samples.iter().map(|&sample| f32::from(sample)));
        let mut output = Vec::with_capacity(samples.len());
        while self.pcm.len() >= FRAME {
            self.process_frame(&mut output);
        }
        Ok(output)
    }

    pub fn finish(&mut self) -> Vec<i16> {
        let mut output = Vec::with_capacity(FRAME * 2);
        while self.output_len < self.input_len {
            self.pcm.resize(FRAME, 0.0);
            self.process_frame(&mut output);
        }
        output
    }

    fn process_frame(&mut self, output: &mut Vec<i16>) {
        let windowed: [f32; FRAME] =
            std::array::from_fn(|index| self.pcm[index] * self.window[index]);
        self.pcm.drain(..HOP);
        let bins = self.fft.forward(&windowed);
        let magnitude = std::array::from_fn(|bin| bins[bin].norm_sqr());
        if self.spectra.is_empty() {
            for _ in 0..RADIUS {
                self.spectra.push_back(Spectrum {
                    bins: Vec::new(),
                    magnitude,
                });
            }
        }
        self.spectra.push_back(Spectrum { bins, magnitude });
        if self.spectra.len() < 2 * RADIUS + 1 {
            return;
        }
        let mut filtered = self.spectra[RADIUS].bins.clone();
        let center = &self.spectra[RADIUS].magnitude;
        for (bin, value) in filtered.iter_mut().enumerate() {
            if self.gain[bin] == 0.0 {
                *value = Complex32::default();
                continue;
            }
            let mut time: [f32; 2 * RADIUS + 1] =
                std::array::from_fn(|frame| self.spectra[frame].magnitude[bin]);
            let mut frequency: [f32; 13] = std::array::from_fn(|offset| {
                center[(bin as isize + offset as isize - 6).clamp(0, BINS as isize - 1) as usize]
            });
            let harmonic = *time.select_nth_unstable_by(RADIUS, f32::total_cmp).1;
            let percussive = *frequency.select_nth_unstable_by(6, f32::total_cmp).1;
            *value *= self.gain[bin] * (0.2 + 0.8 * harmonic / (harmonic + percussive + 1e-5));
        }
        self.spectra.pop_front();
        for (index, sample) in self.fft.backward(&filtered).into_iter().enumerate() {
            self.overlap[index] += sample * self.window[index];
            self.weight[index] += self.window[index] * self.window[index];
        }
        for index in 0..HOP {
            if self.skip > 0 {
                self.skip -= 1;
            } else if self.output_len < self.input_len {
                let sample = self.overlap[index] / self.weight[index].max(1e-6);
                output.push(sample.round().clamp(-32768.0, 32767.0) as i16);
                self.output_len += 1;
            }
        }
        self.overlap.copy_within(HOP.., 0);
        self.weight.copy_within(HOP.., 0);
        self.overlap[FRAME - HOP..].fill(0.0);
        self.weight[FRAME - HOP..].fill(0.0);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_sample_count_and_timing_across_input_chunks() {
        let input: Vec<i16> = (0..16_037)
            .map(|index| {
                (9_000.0 * (std::f32::consts::TAU * 440.0 * index as f32 / 16_000.0).sin()
                    + 4_000.0) as i16
            })
            .collect();
        let run = |size| {
            let mut filter = SideFilter::new();
            let mut output = Vec::new();
            for chunk in input.chunks(size) {
                output.extend(filter.push(chunk).unwrap());
            }
            output.extend(filter.finish());
            output
        };
        let output = run(4096);
        assert_eq!(output.len(), input.len());
        assert_eq!(output, run(511));
        let middle = &output[4000..12000];
        let average = middle.iter().map(|&sample| i64::from(sample)).sum::<i64>()
            / middle.len() as i64;
        assert!(average.abs() < 20);
        assert!(middle.iter().any(|&sample| sample > 5000));
    }
}
