#!/usr/bin/env bash
# Keep the application manifest unchanged. Build from the same source and embedded model.
set -euo pipefail
dir=$(cd "$(dirname "$0")" && pwd)
out=${1:?output executable path}
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
cat > "$tmp/Cargo.toml" <<'TOML'
[package]
name = "render-source"
edition = "2021"
version = "0.1.0"

[[bin]]
name = "render-source"
path = "scripts/recognition-benchmark/render_source.rs"

[dependencies]
chfft = "=0.3.4"
num-complex = "=0.4.6"
TOML
mkdir -p "$tmp/scripts/recognition-benchmark"
ln -s "$dir/../../android" "$tmp/android"
cp "$dir/render_source.rs" "$tmp/scripts/recognition-benchmark/"
CARGO_TARGET_DIR="$tmp/target" cargo build --manifest-path "$tmp/Cargo.toml" --offline --release -j 1
cp "$tmp/target/release/render-source" "$out"
