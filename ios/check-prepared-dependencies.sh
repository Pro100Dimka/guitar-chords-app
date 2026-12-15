#!/bin/bash
set -euo pipefail

cmp -s ios/Podfile.lock ios/Pods/Manifest.lock
test -s ios/Pods/Pods.xcodeproj/project.pbxproj
test -s 'ios/Pods/Target Support Files/Pods-freetune/Pods-freetune.release.xcconfig'
test -s ios/build/generated/ios/ReactCodegen/ReactCodegen.podspec
test -s ios/build/generated/ios/ReactAppDependencyProvider/ReactAppDependencyProvider.podspec
test -d node_modules/@shopify/react-native-skia/libs/ios

hermes_dir=$(dirname "$(node -p 'require.resolve("hermes-compiler")')")
test -x "$hermes_dir/hermesc/osx-bin/hermesc"
for pod in react-native-svg react-native-reanimated react-native-worklets; do
  for configuration in Debug Release; do
    frameworks=(node_modules/"$pod"/.rnrepo-cache/"$configuration"/*.xcframework)
    test "${#frameworks[@]}" -eq 1
    test -s "${frameworks[0]}/Info.plist"
  done
done
