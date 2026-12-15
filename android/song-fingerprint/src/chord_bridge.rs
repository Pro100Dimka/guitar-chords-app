//! Worker-owned streaming analyzer. Handles never cross the React Native bridge.
use crate::chords::ChordAnalyzer;
use crate::instrument_filter::Separator;
use crate::side_filter::SideFilter;
use std::ffi::{c_char, c_void, CString};
use std::panic::{catch_unwind, AssertUnwindSafe};

struct Analyzer {
    #[cfg(target_os = "android")]
    capture: Option<android::Capture>,
    chords: ChordAnalyzer,
    sources: Option<Box<Separator>>,
    original: Vec<i16>,
    route: usize,
    filter: Option<Box<SideFilter>>,
    beats: Option<crate::beat_model::Analyzer>,
}

fn new_analyzer(filtered: bool, route: usize) -> *mut c_void {
    catch_unwind(|| {
        Box::into_raw(Box::new(Analyzer {
            #[cfg(target_os = "android")]
            capture: None,
            chords: ChordAnalyzer::new(),
            sources: (route != 0).then(|| Box::new(Separator::new(route))),
            original: Vec::new(),
            route,
            filter: filtered.then(|| Box::new(SideFilter::new())),
            beats: (!filtered && route == 3).then(crate::beat_model::Analyzer::new),
        }))
        .cast()
    })
    .unwrap_or(std::ptr::null_mut())
}

#[no_mangle]
pub extern "C" fn freetune_chords_new() -> *mut c_void {
    new_analyzer(false, 0)
}

#[no_mangle]
pub extern "C" fn freetune_chords_new_filtered_side() -> *mut c_void {
    new_analyzer(true, 0)
}

/// A = 0 (unmodified), B = 1 (remove singing), C = 2 (guitar),
/// D = 3 (mix rhythm, source accents and confidence-weighted guitar analysis).
#[no_mangle]
pub extern "C" fn freetune_chords_new_route(route: i32) -> *mut c_void {
    if !(0..=3).contains(&route) {
        return std::ptr::null_mut();
    }
    new_analyzer(false, route as usize)
}

impl Analyzer {
    fn consume(&mut self, projection: &[i16]) -> Result<(), &'static str> {
        if self.route == 3 {
            #[cfg(target_os = "android")]
            if let Some(c) = &mut self.capture {
                c.samples(&self.original[..projection.len()], projection)?;
            }
            self.chords
                .push_sources(&self.original[..projection.len()], projection)?;
            self.original.drain(..projection.len());
            Ok(())
        } else {
            self.chords.push(projection)
        }
    }
    fn append(&mut self, mid: &[i16], side: Option<&[i16]>) -> Result<(), &'static str> {
        let result = if let Some(s) = &mut self.sources {
            let projection = s.push(mid, side)?;
            if self.route == 3 {
                self.original.extend_from_slice(mid);
            }
            self.consume(&projection)
        } else if let Some(filter) = &mut self.filter {
            let filtered = filter.push(mid)?;
            #[cfg(target_os = "android")]
            if let Some(c) = &mut self.capture {
                c.samples(&filtered, &filtered)?;
            }
            self.chords.push(&filtered)
        } else {
            self.chords.push(mid)
        };
        if result.is_ok() {
            if let Some(beats) = &mut self.beats { beats.push(mid); }
        }
        result
    }
    fn finish(&mut self) -> Result<String, &'static str> {
        if let Some(s) = &mut self.sources {
            let tail = s.finish();
            if self.route == 3 {
                self.chords.source_accents = Some(std::mem::take(&mut s.evidence.accents));
            }
            self.consume(&tail)?;
        }
        if let Some(filter) = &mut self.filter {
            let tail = filter.finish();
            #[cfg(target_os = "android")]
            if let Some(c) = &mut self.capture {
                c.samples(&tail, &tail)?;
            }
            if !tail.is_empty() {
                self.chords.push(&tail)?;
            }
        }
        let mut result = self.chords.finish()?;
        #[cfg(target_os = "android")]
        if self.beats.is_none() {
            if let Some(c) = self.capture.take() {
                c.finish(&self.chords, &[])?;
            }
        }
        let mut beat_status = "disabled";
        if let Some(beats) = self.beats.take() {
            match beats.finish() {
                Ok(logits) => {
                    #[cfg(target_os = "android")]
                    if let Some(c) = self.capture.take() {
                        c.finish(&self.chords, &logits)?;
                    }
                    beat_status = "insufficient-evidence";
                    if let Some(mut grid) = crate::rhythm::learned_clock(&logits, result.rhythm_grid.as_ref(), result.duration) {
                        crate::rhythm::trim_unobserved_prefix(&mut grid, &logits,
                            result.note_events.events.iter().map(|n|n.start).reduce(f64::min));
                        let start = grid.bars[0].beats[0];
                        if result.note_events.events.iter().all(|n| n.start >= start - 0.035) {
                            result.tempo = Some(grid.tempo);
                            result.rhythm_grid = Some(grid);
                            beat_status = "small0-hierarchy-v2";
                        } else {
                            beat_status = "small0-pickup-fallback";
                        }
                    }
                }
                Err(error) => beat_status = error,
            }
        }
        let mut out = result.json();
        out.pop();
        out.push_str(&format!(",\"rhythmEngine\":\"{beat_status}\"}}"));
        if let Some(s) = &self.sources {
            use std::fmt::Write;
            let e = &s.evidence;
            out.pop();
            let _ = write!(
                out,
                r#","separation":{{"version":1,"route":{},"mixWeight":{:.5},"events":["#,
                self.route,
                e.weighted / e.frames.max(1) as f64
            );
            for (i, n) in result.note_events.events.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                let mut row = [0i32; 7];
                let mut count = 0;
                if (34..=88).contains(&n.midi) {
                    let start = (n.start / 0.064).round() as usize;
                    let end = ((n.end / 0.064).ceil() as usize).clamp(start + 1, start + 9);
                    for f in e.pitches.iter().take(end).skip(start) {
                        count += 1;
                        for (v, &val) in row.iter_mut().zip(f[n.midi - 34].iter()) {
                            *v += val as i32;
                        }
                    }
                }
                let _ = write!(out, "{:?}", row.map(|n| n / count.max(1)));
            }
            out.push_str("],\"levels\":[");
            for (i, n) in result.note_events.events.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                let start = (n.start / 0.016).round() as usize;
                let level = e
                    .guitar_rms
                    .iter()
                    .skip(start.saturating_sub(1))
                    .take(5)
                    .copied()
                    .fold(0., f32::max);
                let _ = write!(out, "{}", level.round() as u32);
            }
            out.push_str("]}}");
        }
        #[cfg(feature = "offline-note-features")]
        self.chords.append_training_frame_heads_json(&mut out);
        Ok(out)
    }
}

/// Caller must own a live handle returned by new, exclusively on one worker.
/// Returns 0 on success, 1 for duration overflow, 2 for invalid state/arguments.
#[no_mangle]
pub unsafe extern "C" fn freetune_chords_push(
    handle: *mut c_void,
    samples: *const i16,
    count: usize,
) -> i32 {
    freetune_chords_push_stereo(handle, samples, std::ptr::null(), count)
}

/// Both channels must have count samples on the same 16 kHz clock. Side is
/// (left-right)/2. A null pointer means a mono recording.
#[no_mangle]
pub unsafe extern "C" fn freetune_chords_push_stereo(
    handle: *mut c_void,
    samples: *const i16,
    side: *const i16,
    count: usize,
) -> i32 {
    if handle.is_null() || samples.is_null() || count > 16_384 {
        return 2;
    }
    catch_unwind(AssertUnwindSafe(|| {
        let analyzer = &mut *handle.cast::<Analyzer>();
        let samples = std::slice::from_raw_parts(samples, count);
        let side = (!side.is_null()).then(|| std::slice::from_raw_parts(side, count));
        let result = analyzer.append(samples, side);
        match result {
            Ok(()) => 0,
            Err("AudioTooLong") => 1,
            Err(_) => 2,
        }
    }))
    .unwrap_or(2)
}

/// Finalizes once; caller still owns handle. Free JSON with fingerprint_free.
#[no_mangle]
pub unsafe extern "C" fn freetune_chords_finish(handle: *mut c_void) -> *mut c_char {
    if handle.is_null() {
        return std::ptr::null_mut();
    }
    catch_unwind(AssertUnwindSafe(|| {
        let analyzer = &mut *handle.cast::<Analyzer>();
        analyzer
            .finish()
            .ok()
            .and_then(|result| CString::new(result).ok())
            .map_or(std::ptr::null_mut(), CString::into_raw)
    }))
    .unwrap_or(std::ptr::null_mut())
}

/// Only after the worker stops using the handle; never concurrently with push.
#[no_mangle]
pub unsafe extern "C" fn freetune_chords_free(handle: *mut c_void) {
    if !handle.is_null() {
        drop(Box::from_raw(handle.cast::<Analyzer>()));
    }
}

#[cfg(target_os = "android")]
mod android {
    use super::*;
    use std::io::{BufWriter, Write};
    use std::fs::File;

    // Private temporary stream, read by mobile_score.py after the worker finishes.
    // Interleaved PCM16 mix/projection, model heads, beat logits, then counts.
    pub(super) struct Capture(BufWriter<File>);
    impl Capture {
        pub(super) fn samples(&mut self, mix: &[i16], guitar: &[i16]) -> Result<(), &'static str> {
            for (&a, &b) in mix.iter().zip(guitar) {
                let pair = (a as u16 as u32) | ((b as u16 as u32) << 16);
                self.0.write_all(&pair.to_le_bytes()).map_err(|_| "score pcm")?;
            }
            Ok(())
        }

        pub(super) fn finish(mut self, chords: &ChordAnalyzer, beats: &[[f32; 2]]) -> Result<(), &'static str> {
            let out = &mut self.0;
            chords.visit_note_frames(|frame| {
                out.write_all(&(frame.time as f32).to_le_bytes())?;
                for v in frame.notes.iter().chain(&frame.onsets) {
                    out.write_all(&v.to_le_bytes())?;
                }
                Ok::<_, std::io::Error>(true)
            }).map_err(|_| "score heads")?;
            for v in beats.iter().flatten() {
                out.write_all(&v.to_le_bytes()).map_err(|_| "score beats")?;
            }
            for n in [chords.retained_note_frame_count(), beats.len()] {
                out.write_all(&(n as u32).to_le_bytes()).map_err(|_| "score size")?;
            }
            out.flush().map_err(|_| "score flush")
        }
    }

    #[no_mangle]
    pub extern "system" fn Java_com_freetune_OfflineChordAnalyzer_capture(
        mut env: JNIEnv<'_>, _object: JObject<'_>, handle: jlong, path: jni::objects::JString<'_>,
    ) -> jint {
        let Some(worker) = (unsafe { (handle as *mut Analyzer).as_mut() }) else { return -1 };
        let Ok(name) = env.get_string(&path) else { return -1 };
        let Ok(file) = File::create(String::from(name)) else { return -1 };
        worker.capture = Some(Capture(BufWriter::new(file)));
        0
    }
    use jni::objects::{JObject, JShortArray};
    use jni::sys::{jint, jlong, jstring};
    use jni::JNIEnv;

    #[no_mangle]
    pub extern "system" fn Java_com_freetune_OfflineChordAnalyzer_createSources(
        _env: JNIEnv<'_>,
        _object: JObject<'_>,
    ) -> jlong {
        freetune_chords_new_route(3) as jlong
    }
    #[no_mangle]
    pub extern "system" fn Java_com_freetune_OfflineChordAnalyzer_pushStereo(
        env: JNIEnv<'_>,
        _object: JObject<'_>,
        handle: jlong,
        mid: JShortArray<'_>,
        side: JShortArray<'_>,
        count: jint,
    ) -> jint {
        if handle == 0 || !(0..=16384).contains(&count) {
            return 2;
        }
        let mut m = vec![0i16; count as usize];
        let mut s = vec![0i16; count as usize];
        for (input, buf) in [(&mid, &mut m), (&side, &mut s)] {
            if !matches!(env.get_array_length(input),Ok(length) if length>=count)
                || env.get_short_array_region(input, 0, buf).is_err()
            {
                return 2;
            }
        }
        unsafe {
            freetune_chords_push_stereo(handle as *mut c_void, m.as_ptr(), s.as_ptr(), m.len())
        }
    }

    #[no_mangle]
    pub extern "system" fn Java_com_freetune_OfflineChordAnalyzer_create(
        _env: JNIEnv<'_>,
        _object: JObject<'_>,
    ) -> jlong {
        freetune_chords_new() as jlong
    }

    #[no_mangle]
    pub extern "system" fn Java_com_freetune_OfflineChordAnalyzer_createFilteredSide(
        _env: JNIEnv<'_>,
        _object: JObject<'_>,
    ) -> jlong {
        freetune_chords_new_filtered_side() as jlong
    }

    #[no_mangle]
    pub extern "system" fn Java_com_freetune_OfflineChordAnalyzer_push(
        env: JNIEnv<'_>,
        _object: JObject<'_>,
        handle: jlong,
        input: JShortArray<'_>,
        count: jint,
    ) -> jint {
        if handle == 0 || !(0..=16_384).contains(&count) {
            return 2;
        }
        match env.get_array_length(&input) {
            Ok(length) if length >= count => {}
            _ => return 2,
        }
        let mut samples = vec![0i16; count as usize];
        if env.get_short_array_region(&input, 0, &mut samples).is_err() {
            return 2;
        }
        unsafe { freetune_chords_push(handle as *mut c_void, samples.as_ptr(), samples.len()) }
    }

    #[no_mangle]
    pub extern "system" fn Java_com_freetune_OfflineChordAnalyzer_finish(
        env: JNIEnv<'_>,
        _object: JObject<'_>,
        handle: jlong,
    ) -> jstring {
        unsafe {
            let json = freetune_chords_finish(handle as *mut c_void);
            if json.is_null() {
                return std::ptr::null_mut();
            }
            let owned = CString::from_raw(json);
            match owned
                .to_str()
                .ok()
                .and_then(|text| env.new_string(text).ok())
            {
                Some(value) => value.into_raw(),
                None => std::ptr::null_mut(),
            }
        }
    }

    #[no_mangle]
    pub extern "system" fn Java_com_freetune_OfflineChordAnalyzer_destroy(
        _env: JNIEnv<'_>,
        _object: JObject<'_>,
        handle: jlong,
    ) {
        unsafe {
            freetune_chords_free(handle as *mut c_void);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn all_routes_preserve_length_and_support_stereo() {
        unsafe {
            assert!(freetune_chords_new_route(4).is_null());
            let mid: Vec<_> = (0..16923)
                .map(|t| (6000. * (t as f32 * 0.08).sin()) as i16)
                .collect();
            for route in 0..4 {
                let h = freetune_chords_new_route(route);
                assert!(!h.is_null());
                for x in mid.chunks(997) {
                    assert_eq!(
                        freetune_chords_push_stereo(h, x.as_ptr(), x.as_ptr(), x.len()),
                        0
                    );
                }
                let result = freetune_chords_finish(h);
                assert!(!result.is_null());
                let s = std::ffi::CStr::from_ptr(result).to_str().unwrap();
                assert!(
                    s.contains(r#""duration":1.057688"#) || s.contains(r#""duration":1.057687"#)
                );
                assert_eq!(s.contains(r#""separation""#), route != 0);
                crate::freetune_fingerprint_free(result);
                freetune_chords_free(h);
            }
        }
    }
    #[test]
    fn c_bridge_streams_and_rejects_invalid_or_finished_input() {
        unsafe {
            assert_eq!(
                freetune_chords_push(std::ptr::null_mut(), std::ptr::null(), 0),
                2
            );
            assert!(freetune_chords_finish(std::ptr::null_mut()).is_null());
            freetune_chords_free(std::ptr::null_mut());
            let handle = freetune_chords_new();
            assert!(!handle.is_null());
            let samples = vec![0i16; 8000];
            assert_eq!(freetune_chords_push(handle, samples.as_ptr(), 16385), 2);
            assert_eq!(
                freetune_chords_push(handle, samples.as_ptr(), samples.len()),
                0
            );
            assert!(freetune_chords_finish(handle).is_null()); // too short; can continue
            assert_eq!(
                freetune_chords_push(handle, samples.as_ptr(), samples.len()),
                0
            );
            let result = freetune_chords_finish(handle);
            assert!(!result.is_null());
            assert!(std::ffi::CStr::from_ptr(result)
                .to_str()
                .unwrap()
                .contains("\"chord\":\"N\""));
            crate::freetune_fingerprint_free(result);
            assert_eq!(
                freetune_chords_push(handle, samples.as_ptr(), samples.len()),
                2
            );
            assert!(freetune_chords_finish(handle).is_null());
            freetune_chords_free(handle);
        }
    }
}
