// Desktop adapter for measuring the actual Rust projection before pitch detection.
// The front end accepts no labels, only equal-length mono mid and optional side.
#[path = "../../android/song-fingerprint/src/instrument_filter.rs"]
mod instrument_filter;

use instrument_filter::Separator;
use std::fs::File;
use std::io::{BufWriter, Read, Write};

const BLOCK: usize = 4096;

fn open_pcm(path: &str) -> Result<(File, u64), Box<dyn std::error::Error>> {
    let file = File::open(path)?;
    let bytes = file.metadata()?.len();
    if bytes == 0 || bytes % 2 != 0 {
        return Err("expected nonempty s16le PCM".into());
    }
    Ok((file, bytes / 2))
}

fn read_block(file: &mut File, samples: &mut [i16]) -> std::io::Result<()> {
    let mut bytes = [0; 2 * BLOCK];
    file.read_exact(&mut bytes[..2 * samples.len()])?;
    for (sample, pair) in samples.iter_mut().zip(bytes.chunks_exact(2)) {
        *sample = i16::from_le_bytes([pair[0], pair[1]]);
    }
    Ok(())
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
        "E" => 12,
        "F" => 3,
        n => n.parse::<usize>()?,
    };
    if route > 12 {
        return Err("unknown route".into());
    }
    let (mut mid, length) = open_pcm(&args[2])?;
    let mut side = args.get(4).map(|p| open_pcm(p)).transpose()?;
    if side.as_ref().is_some_and(|s| s.1 != length) {
        return Err("mismatched channel lengths".into());
    }
    let mut file = BufWriter::new(File::create_new(&args[3])?);
    let mut filter = Separator::new(route);
    let mut count = 0u64;
    let mut store = |samples: &[i16]| -> std::io::Result<()> {
        count += samples.len() as u64;
        for s in samples {
            file.write_all(&s.to_le_bytes())?;
        }
        Ok(())
    };
    let (mut m, mut s) = ([0; BLOCK], [0; BLOCK]);
    let mut left = length;
    while left > 0 {
        let n = left.min(BLOCK as u64) as usize;
        read_block(&mut mid, &mut m[..n])?;
        let stereo = if let Some((channel, _)) = &mut side {
            read_block(channel, &mut s[..n])?;
            Some(&s[..n])
        } else {
            None
        };
        if route == 0 {
            store(&m[..n])?;
        } else {
            store(&filter.push(&m[..n], stereo)?)?;
        }
        left -= n as u64;
    }
    if route != 0 {
        store(&filter.finish())?;
    }
    if count != length {
        return Err("incorrect output length".into());
    }
    file.flush()?;
    Ok(())
}
