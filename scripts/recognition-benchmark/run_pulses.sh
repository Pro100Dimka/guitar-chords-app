#!/usr/bin/env bash
# bash run_pulses.sh /absolute/path/to/checkout result.csv [balanced|all|smoke]
# Use the *same* driver in both revisions. The selected checkout supplies
# both its tracker implementation and its actual tablature path.
set -euo pipefail
base=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "${1:?checkout}" && pwd)
out=${2:?output CSV}
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
case "${3:-balanced}" in
  smoke) masks=(0) ;;
  balanced) masks=(0 255 170 85 204 51 102 153 240 15 90 165 60 195 150 105 1 2 4 8 16 32 64 128) ;;
  all) mapfile -t masks < <(seq 0 255) ;;
  *) echo 'Expected balanced, all or smoke' >&2; exit 2 ;;
esac

# Use a temporary crate so the outgoing application and its Cargo.toml are
# unchanged, and keep Rust's module path relative for checkouts with spaces.
cp "$base/pulse_matrix.rs" "$tmp/driver.rs"
cp "$repo/android/song-fingerprint/src/rhythm.rs" "$tmp/rhythm.rs"
sed -i 's|../../android/song-fingerprint/src/rhythm.rs|rhythm.rs|' "$tmp/driver.rs"
cat >"$tmp/Cargo.toml" <<'TOML'
[package]
name="freetune-rhythm-matrix"
version="0.1.0"
edition="2021"

[[bin]]
name="pulse-matrix"
path="driver.rs"

[dependencies]
chfft="=0.3.4"
TOML
CARGO_TARGET_DIR="$tmp/target" cargo build --release --offline --manifest-path "$tmp/Cargo.toml"
"$tmp/target/release/pulse-matrix" "${masks[@]}" | node "$base/pulse_metrics.cjs" "$repo" >"$tmp/out.csv"
test "$(wc -l < "$tmp/out.csv")" -eq "$((924 * ${#masks[@]} + 1))"
mv "$tmp/out.csv" "$out"
