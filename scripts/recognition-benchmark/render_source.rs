// Desktop adapter for measuring the actual Rust projection before pitch detection.
// The front end accepts no labels, only equal-length mono mid and optional side.
#[path = "../../android/song-fingerprint/src/instrument_filter.rs"]
mod instrument_filter;

use instrument_filter::Separator;
use std::fs::{self, File};
use std::io::{BufWriter, Write};

fn pcm(path: &str) -> Result<Vec<i16>, Box<dyn std::error::Error>> {
    let bytes = fs::read(path)?;
    if bytes.is_empty() || bytes.len() % 2 != 0 {
        return Err("expected nonempty s16le PCM".into());
    }
    Ok(bytes
        .chunks_exact(2)
        .map(|p| i16::from_le_bytes([p[0], p[1]]))
        .collect())
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let args: Vec<_> = std::env::args().collect();
    if !(4..=5).contains(&args.len()) {
        return Err("usage: render-source ROUTE MID.pcm OUTPUT.pcm [SIDE.pcm]".into());
    }
    let route = match args[1].as_str() {
        "A" => 0,
        "B" => 1,
        "C" => 2,
        "D" => 3,
        n => n.parse::<usize>()?,
    };
    if route > 11 {
        return Err("unknown route".into());
    }
    let mid = pcm(&args[2])?;
    let side = args.get(4).map(|p| pcm(p)).transpose()?;
    if side.as_ref().is_some_and(|s| s.len() != mid.len()) {
        return Err("mismatched channel lengths".into());
    }
    let mut file = BufWriter::new(File::create_new(&args[3])?);
    let mut filter = Separator::new(route);
    let mut count = 0;
    let mut store = |samples: &[i16]| -> std::io::Result<()> {
        count += samples.len();
        for s in samples {
            file.write_all(&s.to_le_bytes())?;
        }
        Ok(())
    };
    for (i, block) in mid.chunks(4096).enumerate() {
        let offset = i * 4096;
        let stereo = side.as_ref().map(|s| &s[offset..offset + block.len()]);
        if route == 0 {
            store(block)?;
        } else {
            store(&filter.push(block, stereo)?)?;
        }
    }
    if route != 0 {
        store(&filter.finish())?;
    }
    if count != mid.len() {
        return Err("incorrect output length".into());
    }
    file.flush()?;
    Ok(())
}
