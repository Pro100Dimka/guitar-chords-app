#!/usr/bin/env bash
# Usage: bash run_phrases.sh /absolute/path/to/checkout [seed] > timing.csv
# Use this same driver for both versions. Only rhythm.rs comes from checkout.
set -euo pipefail
base=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "${1:?checkout}" && pwd)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
sed 's|../../android/song-fingerprint/src/rhythm.rs|rhythm.rs|' "$base/phrase_matrix.rs" > "$tmp/main.rs"
cp "$repo/android/song-fingerprint/src/rhythm.rs" "$tmp/rhythm.rs"
cat > "$tmp/Cargo.toml" <<'TOML'
[package]
name="freetune-phrases"
version="0.1.0"
edition="2021"

[[bin]]
name="phrases"
path="main.rs"

[dependencies]
chfft="=0.3.4"
TOML
CARGO_TARGET_DIR="$tmp/target" cargo build --release --offline --manifest-path "$tmp/Cargo.toml"
"$tmp/target/release/phrases" "${2:-7127}"
