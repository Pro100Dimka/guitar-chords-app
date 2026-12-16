//! Same two model inputs and output layout as scripts/stems/features.rs.
use crate::{beat_model, chord_notes};
use std::panic::catch_unwind;

/// # Safety
/// Python owns both contiguous buffers for this synchronous call. Capacity
/// counts float elements. Return zero on failure, otherwise floats written.
#[no_mangle]
pub unsafe extern "C" fn stem_features(
    pitch: i32, samples: *const i16, len: usize, output: *mut f32, capacity: usize,
) -> usize {
    if samples.is_null() || output.is_null() || len == 0 || len > chord_notes::MAX_INPUT_SAMPLES {
        return 0;
    }
    catch_unwind(|| -> Result<usize, &'static str> {
        let pcm = std::slice::from_raw_parts(samples, len);
        let out = std::slice::from_raw_parts_mut(output, capacity);
        let mut pos = 0;
        if pitch == 0 || pitch == 2 {
            let mut analyzer = beat_model::Analyzer::new();
            for chunk in pcm.chunks(16384) {
                analyzer.push(chunk);
            }
            if pitch == 2 {
                let mel = analyzer.finish_mels()?;
                out.get_mut(..mel.len()).ok_or("capacity")?.copy_from_slice(&mel);
                return Ok(mel.len());
            }
            for pair in analyzer.finish()? {
                out.get_mut(pos..pos + 2).ok_or("capacity")?.copy_from_slice(&pair);
                pos += 2;
            }
        } else {
            let mut analyzer = chord_notes::NoteAnalyzer::new();
            for chunk in pcm.chunks(chord_notes::MAX_INPUT_CHUNK).chain([&[][..]]) {
                let frames = if chunk.is_empty() {
                    analyzer.finish()?
                } else {
                    analyzer.push16k(chunk)?
                };
                for f in frames {
                    let row = out.get_mut(pos..pos + 177).ok_or("capacity")?;
                    row[0] = f.time as f32;
                    row[1..89].copy_from_slice(&f.notes);
                    row[89..].copy_from_slice(&f.onsets);
                    pos += 177;
                }
            }
        }
        Ok(pos)
    }).ok().and_then(Result::ok).unwrap_or(0)
}

#[cfg(target_os = "android")]
#[no_mangle]
pub extern "system" fn Java_com_freetune_AndroidStems_capacity(
    _env: jni::JNIEnv,
    _host: jni::objects::JObject,
    mode: i32,
    cores: i32,
    spare_mib: i32,
    pressure: i32,
) -> i32 {
    crate::stem_renderer::stems_capacity(mode, cores, spare_mib, pressure)
}

#[cfg(target_os = "android")]
#[no_mangle]
pub extern "system" fn Java_com_freetune_AndroidStems_address(
    env: jni::JNIEnv,
    _host: jni::objects::JObject,
    buffer: jni::objects::JByteBuffer,
) -> jni::sys::jlong {
    env.get_direct_buffer_address(&buffer).map_or(0, |ptr| ptr as jni::sys::jlong)
}
