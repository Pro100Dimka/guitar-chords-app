#!/bin/bash
set -e

react_native_scripts="${REACT_NATIVE_PATH}/scripts"
bundle_dir="${FREETUNE_METRO_BUNDLE_DIR:-}"
bundle_pid="${FREETUNE_METRO_BUNDLE_PID:-}"

if [ "${1:-}" = "--prepare" ]; then
  test -n "$bundle_dir"
  # Use the same React Native script and Hermes compiler as the Xcode phase.
  export PROJECT_DIR="$PWD/ios" PODS_ROOT="$PWD/ios/Pods"
  export CONFIGURATION=Release PLATFORM_NAME=iphoneos USE_HERMES=true
  export CONFIGURATION_BUILD_DIR="$bundle_dir" UNLOCALIZED_RESOURCES_FOLDER_PATH=resources
  export EXTRA_PACKAGER_ARGS="--max-workers 2"
  pods_config="$PODS_ROOT/Target Support Files/Pods-freetune/Pods-freetune.release.xcconfig"
  if [ -z "${HERMES_CLI_PATH:-}" ]; then
    HERMES_CLI_PATH=$(sed -n 's/^HERMES_CLI_PATH = //p' "$pods_config")
  fi
  export HERMES_CLI_PATH="${HERMES_CLI_PATH:-$PODS_ROOT/hermes-engine/destroot/bin/hermesc}"
  mkdir -p "$bundle_dir/resources"
  test -x "$HERMES_CLI_PATH"
  /bin/bash "$react_native_scripts/xcode/with-environment.sh" "$react_native_scripts/react-native-xcode.sh"
  test -s "$bundle_dir/resources/main.jsbundle"
  touch "$bundle_dir/ready"
  exit 0
fi

if [ "${CONFIGURATION:-}" = Release ] && [ "${PLATFORM_NAME:-}" = iphoneos ] &&
   [ -z "${SOURCEMAP_FILE:-}${SKIP_BUNDLING:-}" ] && [ -n "$bundle_dir" ]; then
  while [ ! -f "$bundle_dir/ready" ] && [ ! -f "$bundle_dir/failed" ] &&
        [ -n "$bundle_pid" ] && kill -0 "$bundle_pid" 2>/dev/null; do
    sleep 1
  done
  if [ -f "$bundle_dir/ready" ] && [ -s "$bundle_dir/resources/main.jsbundle" ]; then
    destination="$CONFIGURATION_BUILD_DIR/$UNLOCALIZED_RESOURCES_FOLDER_PATH"
    mkdir -p "$destination"
    ditto "$bundle_dir/resources" "$destination"
    echo "Using the Release Metro/Hermes bundle prepared in parallel."
    exit 0
  fi
  if [ "${FREETUNE_REQUIRE_PARALLEL_METRO:-}" = 1 ]; then
    echo "error: Release Metro/Hermes preparation failed. See ios-metro-bundle.log." >&2
    exit 1
  fi
  echo "Parallel Metro/Hermes preparation failed. Using the standard Xcode bundle step."
fi

exec /bin/bash "$react_native_scripts/xcode/with-environment.sh" "$react_native_scripts/react-native-xcode.sh"
