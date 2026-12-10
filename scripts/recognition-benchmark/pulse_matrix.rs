// Standalone input driver for rhythm.rs. Only the two measured envelopes,
// hop and duration are passed to the production tracker. The annotated events
// go to the notation stage separately; they never inform pulse selection.
#[path = "../../android/song-fingerprint/src/rhythm.rs"]
mod rhythm;
use std::fmt::Write;
const STEP: f64 = 0.016;
const METERS: [(usize, usize); 7] = [(2, 4), (3, 4), (4, 4), (5, 4), (6, 8), (7, 8), (12, 8)];
fn fixture(bpm: usize, meter: usize, div: usize, flags: usize) {
    let (n, d) = METERS[meter];
    let mut t = if flags & 4 != 0 { 0.467 } else { 0.0 };
    let mut notes = vec![];
    let mut bars = vec![];
    let mut beats = vec![];
    let mut quarters = 0.0;
    for i in 0..=12 {
        let pickup = i == 0;
        if pickup && flags & 8 == 0 {
            continue;
        }
        let (n, d) = if i > 6 && flags & 64 != 0 {
            METERS[(meter + 1) % METERS.len()]
        } else {
            (n, d)
        };
        let count = if pickup { 1 } else { n };
        let next = if flags & 32 != 0 && i > 6 { 0.84 } else { 1.0 };
        let glide = if flags & 16 != 0 {
            1.0 - 0.16 * (i as f64 / 12.0)
        } else {
            1.0
        };
        let q = 60.0 / (bpm as f64 * next * glide);
        let length = count as f64 * 4.0 / d as f64;
        let sub = if flags & 128 != 0 && !pickup && i % 3 == 0 {
            if div == 2 {
                4
            } else {
                2
            }
        } else {
            div
        };
        bars.push((n, d, t, pickup));
        for b in 0..count {
            beats.push(t + b as f64 * length * q / count as f64);
        }
        let slots = (length * sub as f64).ceil() as usize;
        for j in 0..slots {
            let unit = j as f64 / sub as f64;
            let rel = unit * d as f64 / 4.0;
            let aligned = rel.fract().abs() < 1e-8;
            let b = rel as usize;
            let level = if pickup {
                0.5
            } else if j == 0 {
                1.0
            } else if !aligned {
                0.23
            } else if d == 4 || (n == 7 && [2, 4].contains(&b)) || (n != 7 && b % 3 == 0) {
                0.58
            } else {
                0.31
            };
            let mut level = if flags & 1 == 0 {
                level
            } else {
                0.36 + level * 0.64
            };
            let sync = flags & 2 != 0
                && !pickup
                && j > 0
                && j + 1 < slots
                && j % sub == 0
                && (j / sub + i) % 3 == 0;
            let mut when = t + q * unit;
            let mut fraction = (length - unit).min(1.0 / sub as f64);
            if sync {
                when += q * fraction / 2.0;
                fraction *= 0.5;
                level *= 1.22;
            }
            let length = q * fraction;
            notes.push((when, level, length, fraction));
        }
        t += length * q;
        quarters += length;
    }
    let mut env = vec![0_f32; (t / STEP).floor() as usize];
    for &(onset, gain, length, _) in &notes {
        for i in (onset / STEP).round() as usize..env.len() {
            let delta = i as f64 * STEP - onset;
            if delta >= 0.9 * length {
                break;
            }
            env[i] += (gain * 0.65 * (-delta.max(0.0) / length.min(0.6) * 9.0).exp()) as f32;
        }
    }
    let r = rhythm::track(&env, &vec![0.; env.len()], STEP, t);
    let mut line = format!(r#"{{"params":[{bpm},{n},{d},{div},{flags}],"duration":{t},"bpm":{},"bars":{bars:?},"beats":{beats:?},"notes":{notes:?}"#,60.0*quarters/(t-bars[0].2)).replace('(',"[").replace(')',"]");
    if let Some(g) = r {
        let _ = write!(line, r#","tempo":{}"#, g.tempo);
        g.append_json(&mut line);
    }
    line.push('}');
    println!("{line}");
}
fn main() {
    let variants = std::env::args()
        .skip(1)
        .map(|s| s.parse::<usize>().expect("variant bit mask"))
        .collect::<Vec<_>>();
    for &flags in &variants {
        for bpm in (40..=200).step_by(5) {
            for meter in 0..METERS.len() {
                for div in [1, 2, 4, 3] {
                    fixture(bpm, meter, div, flags);
                }
            }
        }
    }
}
