//! Standalone rhythm stress test. Feed only two simulated RMS envelopes
//! at the production hop, without supplying accent cues or target events.
//! The CSV reports timing only.
#[allow(dead_code)]
#[path = "../../android/song-fingerprint/src/rhythm.rs"]
mod rhythm;
const STEP: f64 = 0.016;

fn fixture(meter: usize, bpm: f64, profile: usize, rnd: &mut impl FnMut() -> f64) {
    let q = 60. / bpm;
    let bar_len = meter as f64 * q;
    let pre = rnd() * 0.7;
    let bars = 20_usize;
    let duration = pre + bars as f64 * bar_len;
    let size = (duration / STEP) as usize;
    let mut body = vec![0f32; size];
    let mut hi = vec![0f32; size];
    let mut add = |time: f64, level: f64, colour: f64, tau: f64| {
        let j = (time / STEP).round() as usize;
        for i in j..size {
            let dt = (i - j) as f64 * STEP;
            if dt > tau * 6. {
                break;
            }
            let strength = (level * (-dt / tau).exp()) as f32;
            body[i] = body[i].hypot(strength);
            hi[i] = hi[i].hypot(strength * colour as f32);
        }
    };
    for bar in 0..bars {
        let start = pre + bar as f64 * bar_len;
        let dense = (5..17).contains(&bar);
        for j in 0..meter * 4 {
            // Fingerpicking has four attacks per quarter. Strums can skip offbeats.
            let beat = j % 4 == 0;
            let time = start + j as f64 * 0.25 * q;
            let weight = if j == 0 {
                1.
            } else if beat {
                0.57
            } else {
                0.33
            };
            let dark = if j == 0 {
                0.07
            } else if beat {
                0.14
            } else {
                0.24
            };
            let picking = match profile {
                0 => true,
                1 | 2 => !dense,
                3 => bar % 8 < 4,
                _ => false,
            };
            if picking
                || (profile == 4 && beat)
                || (profile != 4 && (beat || (j % 2 == 0 && rnd() < 0.65)))
            {
                let t = time + (rnd() - 0.5) * 0.016;
                let sc = weight * (0.8 + 0.4 * rnd()) * if picking { 1. } else { 1.2 };
                add(
                    t,
                    sc,
                    dark * (0.85 + rnd() * 0.3),
                    if picking { 0.19 } else { 0.31 },
                );
                if !picking {
                    add(t + 0.024, sc * 0.4, 0.53, 0.11);
                }
            }
            // Simulated kick, snare, bass and hi-hat attacks.
            if dense && profile >= 2 {
                if beat {
                    let sn = (j / 4) % 2 == 1;
                    add(
                        time,
                        if sn { 0.42 } else { 0.6 },
                        if sn { 1.1 } else { 0.04 },
                        0.08,
                    );
                    add(time, 0.6, 0.07, 0.36);
                }
                if j % 2 == 0 {
                    add(time, 0.25, 1.25, 0.035)
                }
            }
        }
        // Asynchronous bursts approximate competing attacks.
        if dense && profile >= 1 {
            for _ in 0..meter * 2 {
                add(start + rnd() * bar_len, 0.3 + rnd() * 0.35, 0.16, 0.21);
            }
        }
    }

    // Ground truth is consulted only after tracking. Count errors in every
    // case including no returned grid. Exclude pickups from downbeat scoring.
    let Some(grid) = rhythm::track(&body, &hi, STEP, duration) else {
        println!("{meter},{bpm},{profile},,0,0,0,0,0,0");
        return;
    };
    let tempo_ok = (grid.tempo - bpm).abs() <= 0.02 * bpm + 1e-10;
    let mut hits = 0;
    let mut seen = 0;
    let mut next = 0;
    let mut correct = 0.;
    for b in &grid.bars {
        let t = b.beats[0];
        if b.numerator == meter && b.denominator == 4 {
            correct += (b.beats.last().unwrap().min(duration) - t.max(pre)).max(0.);
        }
        if b.beats.len() <= b.numerator {
            continue;
        }
        seen += 1;
        while next < bars && pre + next as f64 * bar_len < t - 0.07 {
            next += 1;
        }
        if next < bars && (pre + next as f64 * bar_len - t).abs() <= 0.07 {
            hits += 1;
            next += 1;
        }
    }
    let f1 = 2. * hits as f64 / (seen + bars) as f64;
    let accuracy = correct / (duration - pre);
    println!(
        "{meter},{bpm},{profile},{},{},{seen},{},{accuracy},{hits},{f1}",
        grid.tempo,
        tempo_ok as u8,
        (seen == bars) as u8
    );
}

fn main() {
    let mut seed = std::env::args()
        .nth(1)
        .map_or(7127, |v| v.parse::<u32>().expect("integer seed"));
    let mut rnd = || {
        seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
        seed as f64 / u32::MAX as f64
    };
    println!("numerator,bpm,profile,detected_bpm,tempo_ok,bars,count_ok,meter_accuracy,downbeat_matches,downbeat_f1");
    for meter in [4, 3, 5] {
        for bpm in [
            46.3, 54.5, 62.3, 69.8, 77.56, 83.08, 94.5, 108.6, 125.2, 139.0, 158.3, 183.7, 204.1,
        ] {
            for profile in 0..5 {
                fixture(meter, bpm, profile, &mut rnd);
            }
        }
    }
}
