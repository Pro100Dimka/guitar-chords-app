#!/bin/bash
set -euo pipefail
export PATH="${HOME}/.cargo/bin:${PATH}"
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-${BUILD_DIR}/fingerprint}"
# Dev/simulator builds keep optimized DSP without slow whole-program linking.
# Release distribution retains Cargo's production LTO setting.
if [ "${CONFIGURATION:-Release}" = Debug ]; then
  export CARGO_PROFILE_RELEASE_LTO=false
fi
# Xcode links the static archive. The cdylib is used by Android's JNI build.
cargo_args=(rustc --locked --release --lib --crate-type staticlib --features offline-chords)
timings_directory="${FREETUNE_CARGO_TIMINGS_DIR:-}"
if [ -n "$timings_directory" ]; then
  mkdir -p "$timings_directory"
  cargo_args+=(--timings)
fi

libraries=()
for arch in ${ARCHS}; do
  case "${PLATFORM_NAME}:${arch}" in
    iphoneos:arm64) target=aarch64-apple-ios ;;
    iphonesimulator:arm64) target=aarch64-apple-ios-sim ;;
    iphonesimulator:x86_64) target=x86_64-apple-ios ;;
    *) echo "Unsupported fingerprint platform: ${PLATFORM_NAME}:${arch}" >&2; exit 1 ;;
  esac
  archive_cache=""
  if [ "$target" = aarch64-apple-ios ] && [ "${CONFIGURATION:-Release}" = Release ] &&
     [ -n "${FREETUNE_RUST_ARCHIVE_DIR:-}" ] && [ -n "${FREETUNE_RUST_MIN_IOS:-}" ] &&
     [ "$FREETUNE_RUST_MIN_IOS" = "${IPHONEOS_DEPLOYMENT_TARGET:-}" ]; then
    archive_cache="$FREETUNE_RUST_ARCHIVE_DIR/libfreetune_song_fingerprint.a"
  fi
  prebuild_dir="${FREETUNE_RUST_PREBUILD_DIR:-}"
  prebuild_pid="${FREETUNE_RUST_PREBUILD_PID:-}"
  if [ -n "$archive_cache" ] && [ ! -s "$archive_cache" ] && [ -n "$prebuild_dir" ] &&
     [ -n "$prebuild_pid" ]; then
    echo 'Waiting for the iPhone Release Rust build running alongside Xcode.'
    while [ ! -s "$prebuild_dir/result" ] && kill -0 "$prebuild_pid" 2>/dev/null; do
      sleep 1
    done
  fi
  if [ -n "$archive_cache" ] && [ -s "$archive_cache" ] &&
     xcrun lipo "$archive_cache" -verify_arch arm64; then
    echo 'Reusing the cached iPhone Release Rust static library.'
    if [ "${FREETUNE_RUST_PREBUILD_ONLY:-}" = 1 ]; then exit 0; fi
    libraries+=("$archive_cache")
    continue
  fi
  cargo "${cargo_args[@]}" --target "$target" --manifest-path "${PROJECT_DIR}/../android/song-fingerprint/Cargo.toml"
  if [ -n "$timings_directory" ]; then
    cp "$CARGO_TARGET_DIR/cargo-timings/cargo-timing.html" "$timings_directory/$target.html"
  fi
  library="${CARGO_TARGET_DIR}/${target}/release/libfreetune_song_fingerprint.a"
  if [ -n "$archive_cache" ]; then
    mkdir -p "$FREETUNE_RUST_ARCHIVE_DIR"
    cp "$library" "$archive_cache.tmp"
    mv "$archive_cache.tmp" "$archive_cache"
  fi
  if [ "${FREETUNE_RUST_PREBUILD_ONLY:-}" = 1 ]; then
    test -n "$archive_cache"
    xcrun lipo "$archive_cache" -verify_arch arm64
    exit
  fi
  libraries+=("$library")
done
fingerprint_directory="${FINGERPRINT_OUTPUT_DIR:-${BUILT_PRODUCTS_DIR}/fingerprint}"
mkdir -p "$fingerprint_directory"
fingerprint_output="${fingerprint_directory}/libfreetune_song_fingerprint.a"
fingerprint_temporary=$(mktemp "${fingerprint_directory}/.fingerprint.XXXXXX")
trap 'rm -f "$fingerprint_temporary"' EXIT
xcrun lipo -create "${libraries[@]}" -output "$fingerprint_temporary"
# Cargo still checks every source/dependency and target on every invocation.
# An unchanged archive must not make Xcode relink the entire app on a cache hit.
if ! cmp -s "$fingerprint_temporary" "$fingerprint_output"; then
  mv "$fingerprint_temporary" "$fingerprint_output"
fi
