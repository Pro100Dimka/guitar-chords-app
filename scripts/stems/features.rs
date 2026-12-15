//! Desktop adapter for the two embedded mobile models. Input is mono PCM16
//! at 16 kHz. No app source filtering, pitch decoder or score heuristics.
#[path = "../../android/song-fingerprint/src/beat_model.rs"]
mod beat_model;
#[allow(dead_code)]
#[path = "../../android/song-fingerprint/src/chord_notes.rs"]
mod chord_notes;
use std::io::{self, Read, Write};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut bytes = Vec::new();
    io::stdin().take(2 * chord_notes::MAX_INPUT_SAMPLES as u64 + 1).read_to_end(&mut bytes)?;
    if bytes.is_empty() || bytes.len() % 2 != 0 {
        return Err("Expected 16 kHz PCM16 up to 15 minutes".into());
    }
    let samples: Vec<_> = bytes.chunks_exact(2).map(|v| i16::from_le_bytes([v[0], v[1]])).collect();
    let mut out = io::BufWriter::new(io::stdout().lock());
    match std::env::args().nth(1).as_deref() {
        Some("beat") => {
            let mut analyzer = beat_model::Analyzer::new();
            for chunk in samples.chunks(16384) {
                analyzer.push(chunk);
            }
            for frame in analyzer.finish()? {
                for v in frame { out.write_all(&v.to_le_bytes())?; }
            }
        }
        Some("pitch") => {
            let mut analyzer = chord_notes::NoteAnalyzer::new();
            for chunk in samples.chunks(chord_notes::MAX_INPUT_CHUNK).chain([&[][..]]) {
                let frames = if chunk.is_empty() { analyzer.finish()? } else { analyzer.push16k(chunk)? };
                for frame in frames {
                    out.write_all(&(frame.time as f32).to_le_bytes())?;
                    for v in frame.notes.iter().chain(&frame.onsets) { out.write_all(&v.to_le_bytes())?; }
                }
            }
        }
        _ => return Err("Expected beat or pitch".into()),
    }
    out.flush()?;
    Ok(())
}
