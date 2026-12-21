# Android builds

For a signed local test APK matching the existing test certificate:

```powershell
.\scripts\build-android.ps1 -TestSigning
```

ARM64 is the default. Use `-Abi armeabi-v7a` for a 32-bit phone, or `-Abi both`
when both installers are required. Without `-TestSigning`, configure the existing
`RELEASE_STORE_FILE`, `RELEASE_STORE_PASSWORD`, `RELEASE_KEY_ALIAS` and
`RELEASE_KEY_PASSWORD` environment variables. Never commit signing credentials.

For the recovered Google Play upload key, run this from the repository root
in the PowerShell session used for signing. Gradle resolves relative paths
from `android/app`, so pass an absolute path.

```powershell
$env:RELEASE_STORE_FILE = (Resolve-Path -LiteralPath '.local-signing/freetune-upload.p12' -ErrorAction Stop).Path
$env:RELEASE_KEY_ALIAS = 'freetune-upload'
```

Keep both passwords private. The local recovery instructions are in
`.local-signing/README.md`. The Windows DPAPI backup requires the original
Windows user profile.

The command retains release lint, R8 and resource shrinking. It checks the
application ID, signature, 16 KB ZIP alignment and the 40,000,000-byte APK limit.
It does not replace the separate regression suite, native algorithm checks or
device testing required before release.

Java 17, Android SDK 36, NDK 27.1.12297006, Rust with Android targets and
`cargo-ndk` must be installed. Existing `CARGO_HOME`, `RUSTUP_HOME` and
`CARGO_TARGET_DIR` settings are respected. Cargo must be available on PATH when
the native library needs rebuilding. Rust uses `Cargo.lock` via `--locked`.

## Metro on the Android emulator

If Hermes reports syntax errors at changing locations in a large development
bundle, check the downloaded bytes before editing the reported source file.
On a Windows host with an API 36 emulator, transfers via `10.0.2.2` lost bytes
even with an independent HTTP server. The same files arrived intact via ADB.

Use the device serial from `adb devices` and the port of the running Metro
server. These commands use example values.

```powershell
$serial = 'emulator-5586'
$port = 8082
adb -s $serial reverse --no-rebind "tcp:$port" "tcp:$port"
adb -s $serial reverse --list
Invoke-RestMethod "http://127.0.0.1:$port/status"
```

In the emulator's React Native Dev Menu, open **Settings → Debug server host
& port for device** and save `127.0.0.1:8082` with the chosen port. Reload
and verify a cold start after saving any edits. **Change Bundle Location**
alone can revert on restart. The saved host persists across restarts, but
the ADB mapping can disappear after a disconnect. Check the list and recreate
the mapping if missing. Clear the saved host when returning to the default
network route.

## Cache reuse

Gradle configuration caching, task-output caching and parallel execution are
enabled. Rust declares its source, manifest, lockfile, ABI and NDK inputs, and
writes compiled libraries under the build directory instead of changing tracked
libraries in `android/app/src/main/jniLibs`.

The script uses a persistent `E:\CodexTemp\freetune-build` cache. Override it with
`-CacheDirectory` when necessary. It reuses an existing ignored
`android/.release-output` junction and its build directory. On a fresh checkout,
it creates that junction pointing to the cache's `app-build` directory. The
junction keeps React Native's Windows bundle paths on the repository drive while
the actual output remains on E:. An existing ordinary directory at that path
causes an error rather than being replaced.

TEMP, TMP and Node compile caches are scoped to the build process and restored
afterward. Metro receives the same temporary directory on subsequent runs.
Existing Gradle caches are reused. These directories are reusable build state,
not disposable per-run copies. Do not clear them or run `gradlew clean` routinely.

Changes to tests and build scripts no longer invalidate the production JS bundle.
Application JS/TS, assets, package manifests, Babel and Metro configurations remain
tracked inputs. Git revision invalidates Android's version-control metadata task.
AGP reported `NO_SUPPORTED_VCS_FOUND` for this nested Windows checkout, even
after that task reran. Release source provenance must therefore come from the
explicit commit and Hermes hash in the artifact verification report, not that
optional AGP field.

Do not bump `versionCode` just to time a rebuild. A real version change modifies
native application classes and can require R8 to run again. Increase it when
preparing the next distributable version. Dependency, ABI, native source and
toolchain changes can also require a longer build. After changing the installed
Rust compiler without changing sources, explicitly rebuild the native task with
`gradlew :app:buildSongFingerprintNative --rerun-tasks` using the same ABI and
build-directory properties as the normal command.

## Local measurements, 15 November 2026

On the existing 32 GB Windows workstation, with dependencies already installed:

| Scenario | Elapsed time |
| --- | ---: |
| Previous unchanged two-ABI Gradle invocation, before tuning | 8.6 s |
| First successful ARM64 pass after cache/output reconfiguration | 67.2 s |
| Warm ARM64 build, including package checks | 1.7 s |
| Warm two-ABI build, including package checks | 2.0 s |
| First pass after switching from one ABI to both | 147.6 s |
| JS entry-file invalidation with warm Metro, including package checks | 22.9 s |

The JS measurement appended a neutral comment to `index.js`, ran the real
Metro/Hermes pipeline, then restored the original bytes in a finally block.
Rust and R8 remained up to date. It measures JS invalidation, not every possible
feature change. The comparable warm two-ABI command fell from 8.6 s to 2.0 s, with the new
command also checking signature, alignment and size. Switching ABI sets still
rebuilds native dependency outputs, as the 147.6 s pass shows. Cold caches, version
bumps and dependency upgrades are not covered by the warm timings.

Gradle cache behavior: [official performance documentation](https://docs.gradle.org/9.0.0/userguide/performance.html).
