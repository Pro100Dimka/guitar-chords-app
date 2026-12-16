#!/bin/bash
# Generate the same template symbol as control 4 in the on-device comparison.
set -euo pipefail
cd "$(dirname "$0")/../.."
tool="${RUNNER_TEMP:-$PWD/build/iphone}/SwiftDraw"
if [[ ! -d "$tool" ]]; then
  git clone --depth 1 --branch 0.28.0 https://github.com/swhitty/SwiftDraw.git "$tool"
fi
test "$(git -C "$tool" rev-parse HEAD)" = c30af35f753aa1f54872522d6530b485fdb43d14
swift build --package-path "$tool" --product swiftdrawcli
python3 scripts/control-probe/prepare.py "$tool/.build/debug/swiftdrawcli"
