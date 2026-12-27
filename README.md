This is a new [**React Native**](https://reactnative.dev) project, bootstrapped using [`@react-native-community/cli`](https://github.com/react-native-community/cli).

# Getting Started

For native build caching, CI timings and local incremental builds, see
[Build performance](docs/build-performance.md).

> **Note**: Make sure you have completed the [Set Up Your Environment](https://reactnative.dev/docs/set-up-your-environment) guide before proceeding.

## Step 1: Start Metro

First, you will need to run **Metro**, the JavaScript build tool for React Native.

To start the Metro dev server, run the following command from the root of your React Native project:

```sh
# Using npm
npm start

# OR using Yarn
yarn start
```

## Step 2: Build and run your app

With Metro running, open a new terminal window/pane from the root of your React Native project, and use one of the following commands to build and run your Android or iOS app:

### Android

```sh
# Using npm
npm run android

# OR using Yarn
yarn android
```

### iOS

Install Rust through rustup and add the mobile targets before opening Xcode:

```sh
rustup target add aarch64-apple-ios aarch64-apple-ios-sim x86_64-apple-ios
```

The Xcode fingerprint build phase uses the shared Rust implementation and places
its static library in DerivedData. Build the `ios/freetune.xcworkspace` workspace.

For iOS, remember to install CocoaPods dependencies (this only needs to be run on first clone or after updating native deps).

The first time you create a new project, run the Ruby bundler to install CocoaPods itself:

```sh
bundle install
```

Then, and every time you update your native dependencies, run:

```sh
bundle exec pod install
```

For more information, please visit [CocoaPods Getting Started guide](https://guides.cocoapods.org/using/getting-started.html).

```sh
# Using npm
npm run ios

# OR using Yarn
yarn ios
```

If everything is set up correctly, you should see your new app running in the Android Emulator, iOS Simulator, or your connected device.

This is one way to run your app — you can also build it directly from Android Studio or Xcode.

## Step 3: Modify your app

Now that you have successfully run the app, let's make changes!

Open `App.tsx` in your text editor of choice and make some changes. When you save, your app will automatically update and reflect these changes — this is powered by [Fast Refresh](https://reactnative.dev/docs/fast-refresh).

When you want to forcefully reload, for example to reset the state of your app, you can perform a full reload:

- **Android**: Press the <kbd>R</kbd> key twice or select **"Reload"** from the **Dev Menu**, accessed via <kbd>Ctrl</kbd> + <kbd>M</kbd> (Windows/Linux) or <kbd>Cmd ⌘</kbd> + <kbd>M</kbd> (macOS).
- **iOS**: Press <kbd>R</kbd> in iOS Simulator.

## Congratulations! :tada:

You've successfully run and modified your React Native App. :partying_face:

### Now what?

- If you want to add this new React Native code to an existing application, check out the [Integration guide](https://reactnative.dev/docs/integration-with-existing-apps).
- If you're curious to learn more about React Native, check out the [docs](https://reactnative.dev/docs/getting-started).

# Troubleshooting

## Release signing and database upgrades

### Store preparation

The current build is a release candidate, not an approved store release.
Developer contact: Андреев Дмитрий, pro100dimka.and@gmail.com.
Android and iOS use `com.freetune`. Register this identifier in both developer
accounts before the first submission, or change it in both native projects if
unavailable. Select your own Apple signing team in Xcode; no team is preselected.

Settings includes voluntary developer support through the native stores. Both
platforms query the six IDs in [SUPPORT_PRODUCTS](src/components/support.tsx).
Keep each ID configured as a consumable in App Store Connect and a one-time
product with an active, backwards-compatible purchase option in Google Play
Console. The app displays only offers with a localized price from the store.
Each purchase requests the selected ID alone. This is a one-time payment and
there is no subscription or digital entitlement. Without a configured product,
the app shows an unavailable message and never invents a price or payment link.
Transactions are consumed only after the store reports `purchased`. Pending
transactions are recovered at launch; duplicate callbacks are ignored. No server
entitlement is granted. Adding paid features later requires a separately designed
receipt verification and entitlement system.

On macOS, run `bundle exec pod install` from `ios` to integrate NitroIap, then
build/archive in Xcode and test StoreKit sandbox purchases, cancellation, pending
approval and relaunch recovery. Test the same paths through Google Play internal
testing and license testers. Unit tests use store mocks and do not prove real
payments. For a sideloaded Android debug build, verify the package is
`com.freetune` and sign in to Google Play with a
[license tester](https://developer.android.com/google/play/billing/test).

Publish `docs/privacy.html` to a permanent, public HTTPS address, add that address
to both store listings and expose the hosted link from Settings alongside the
offline policy. Keep the hosted and in-app texts synchronized. Complete store
privacy/data-safety forms for the final binary, including song recognition and
store billing, rather than selecting "no data" without reviewing third parties.

The tuner stickers use original musical illustrations. Review all final store
artwork and the documented third-party audio licenses before submission.

Build 6 has a signed Android App Bundle with the preserved upload key, verified
archive integrity and 16 KB ELF alignment for all 21 arm64 libraries. Remaining
release checks require Google Play processing, an iOS archive, physical Android/
iPhone microphone tests, audio interruptions, screen sizes, accessibility text
scaling, offline storage and real sandbox billing. Register the developer
accounts and complete any testing requirements shown by the store consoles.

Dependency overrides update the Node-only SQLite adapter, Metro image parsing,
and modern glob/minimatch consumers to patched versions. Legacy glob 7/8 consumers
retain their callback API. The Babel module resolver is pinned to 5.0.0 because
its default glob import is incompatible with newer glob exports. The remaining dependency audit warnings concern
deepmerge 4 in the React Native CLI and Jest configuration, not Formik's separate
deepmerge 2 dependency. Only build trusted project configurations; reassess the
overrides when upgrading these tools. A dependency audit is not a complete
security review or proof that the application has no vulnerabilities.

The Metro patch in `patches/metro+0.83.5.patch` reads image bytes before calling
image-size 2, which no longer accepts file paths. The existing `postinstall`
command applies this patch. Do not skip install scripts in release environments;
check both production bundles with a clean Metro cache when updating image tools.

Current source and binary verification is recorded in `docs/release-readiness.json`.
Previously delivered APKs do not include later source changes. Historical build
notes below describe their original artifacts, not the current checkout.

Historical release preparation (build 6): 71 JavaScript tests, SQLite integration and Android
native regression checks pass. Type checking, lint and signed bundle verification
are recorded with the release artifacts. Physical device testing, iOS native
compilation and real store billing remain unverified. Store copy and submission
notes are in `docs/store-listing.json` and `docs/release-readiness.json`.

The current Android pitch regression suite passes 270 synthetic accuracy cases
(maximum error 0.354 cents), 180 string transitions, 12 decay/drift sequences,
ten guitar recordings and 200 capture start/stop cycles. These are software
checks with deterministic device stubs, not physical microphone certification.
The matching subharmonic tracking correction is also applied to the Swift source;
the iOS native checks must still run on macOS.

### Sound bank

The acoustic engine loads `assets/guitar-bank.json`: the owner's 24 major/minor
chords, three actual downstrokes and three upstrokes per chord. Matching voicings
play these complete recordings with natural overlapping tails. Other positions,
extended chords and bass hits use the owner's six recorded open strings, retuned
to the selected frets. `assets/guitar-samples/` contains the measured-pitch PCM
references in independently decodable blocks for the live guitar and tuner. Samples are prepared before
audition and native playback uses cached PCM keys.

The original WAV masters remain outside the repository. See
`assets/recorded-guitar-source.json` for source paths and preparation settings.
The recordings are used at the owner's request; they are not asserted to be CC0.
The former Meta Steel Guitar source notices are retained for historical attribution.

Preferences tests cover save failures, reloads and backup preservation of covers,
performer names, lyrics and selected chord shapes.

Android release builds default to the Git-ignored `.local-signing/freetune-upload.p12`.
Set `RELEASE_STORE_PASSWORD`, `RELEASE_KEY_ALIAS`, and `RELEASE_KEY_PASSWORD` in the
build environment. Set `RELEASE_STORE_FILE` to an absolute path to override the default.
Never commit signing credentials.
Release builds use this signing configuration exclusively. Private RC APKs 4
and 5 were signed with the debug key for device evaluation; they are not store
artifacts. The store AAB uses the separate upload key. Preserve the release key for subsequent updates.

Database upgrades use SQLite `user_version` in `src/components/database/initTables.ts`.
Version 1 adopts existing tables without deleting their contents. Add future
migrations after the existing entries, using explicit SQL; do not rewrite applied
migrations. Schema changes and their version update run in one transaction. Test
upgrades against a populated previous-version database and verify rollback on
failure before shipping. An older app refuses a newer database version.

Run `npm test -- --runInBand`, `npm run lint -- --max-warnings 0`, and
`npx tsc --noEmit` for JavaScript checks. With Node 22.13 or newer,
`npm run test:sqlite` additionally checks CRUD, transaction failure, migration
rollback, and preservation of existing records against SQLite in memory.

On Windows, `./test-native.ps1 -KotlinLib <compiler-lib-directory>` compiles the
actual Android microphone module with deterministic device stubs. It checks
200 capture lifecycle cycles, silence events, and 270 synthetic cases covering
detuning, noise, dominant overtones, and 44.1/48 kHz input. It also checks quiet
tones, DC offset, tuning direction, settling, string transitions, and the dominant
register of ten guitar recordings. The sequence checks cover 180 string changes
at different levels and 12 decays with gradual detuning. They reject register
jumps after acquisition in the evaluated recording segments and verify that
tracking retains at least 80% of frames accepted by the pitch detector.
The directory must contain the Kotlin JVM compiler, standard library and
annotations JARs (for example, the `lib` directory of Gradle 8.14.3).
Use `-OutputDirectory` to choose the scratch directory. These checks do not replace
an Android device test or an iOS build and audio test in Xcode.

On macOS, run `python3 test-ios-pitch.py` to compile the actual Swift estimator and
smoothing methods with Accelerate and exercise the synthetic signal matrix,
transitions, decays, and the same ten WAV recordings.
The runner requires Swift, uses temporary files, and removes them afterward.
It does not test AVAudioSession or microphone hardware. The iOS check has not
been executed on the Windows development machine.

The recordings are not calibrated references: their dominant register is checked
within one semitone, and frame-level register consistency is printed separately.
Tracking checks current spectral support before following a sustained note
through an octave or subharmonic ambiguity. New notes require two consistent
frames. Uncertain frames produce no pitch; internal context expires after three
consecutive misses and resets on silence or capture shutdown. Loud background
noise is not counted as a reliably pitched signal simply because its RMS is high.
A passing file-based check does not establish flawless live tuning. Before
release, verify all six strings, deliberate detuning, decay, noise, rapid string
changes, and audio interruption/recovery on physical Android and iPhone devices.

If you're having issues getting the above steps to work, see the [Troubleshooting](https://reactnative.dev/docs/troubleshooting) page.

# Learn More

To learn more about React Native, take a look at the following resources:

- [React Native Website](https://reactnative.dev) - learn more about React Native.
- [Getting Started](https://reactnative.dev/docs/environment-setup) - an **overview** of React Native and how setup your environment.
- [Learn the Basics](https://reactnative.dev/docs/getting-started) - a **guided tour** of the React Native **basics**.
- [Blog](https://reactnative.dev/blog) - read the latest official React Native **Blog** posts.
- [`@facebook/react-native`](https://github.com/facebook/react-native) - the Open Source; GitHub **repository** for React Native.


## Song library and practice

- Library: create a song with only a title and lyrics, or open the original practice example from the empty library. Artist and video links are optional.
- Import: choose a UTF-8 TXT, PRO, CHO or ChordPro file through the system file picker. The title directive is extracted, bracketed chords are rendered, and other directives remain visible for review. Import does not silently change the capo or sounding key. Existing drafts require confirmation before replacement.
- Settings > Library backup: save a portable JSON copy or preview a copy before restoring. Songs and their favorites, fingerings, rhythm and reading settings are included. Restore is transactional: missing songs and distinct arrangements are added, while matching records receive the settings and artwork from the backup. Stable backup identities preserve separate arrangements and prevent duplicate records on repeat imports. Save a current backup first if you want to keep your current settings. Large libraries use numbered parts, each limited to 5 MiB and 2,000 songs; restore every part. New songs allow 200,000 content characters, while bounded legacy fields remain recoverable. Keep exported files somewhere safe; cloud storage, if selected in the system picker, is managed by its provider.
- Song > Reading > Play more easily: compare fingerings for capo positions 0 through 7 while preserving the sounding key and original text. Suggestions assume standard guitar tuning and use a fingering-complexity estimate. The previous position can be restored while the panel remains open.
- Song > Practice: play the entire chord sequence from the song, including repeated chords. Select a starting chord and tempo for a one-minute session, with one chord per bar. This is a timing guide, not microphone-based playing assessment. Backgrounding the app stops playback.
- Rhythm previews use the song's chords, selected fingerings and capo. The standalone catalog uses an example progression. Playback uses the owner-provided chord and string recordings, including alternate fingerings and directional strums. See assets/recorded-guitar-source.json.
- Fingerings include the curated shapes followed by generated alternatives across the neck, filtered for chord tones, bass and fretting reach. More shapes load on demand. Diagrams assume standard six-string tuning.
- Song > Record: record voice and guitar locally as AAC/M4A while reading the song, then listen, export or delete takes. After capture, local background processing reduces low rumble, gently compresses levels and adds a small room effect. On Android, effects are applied during capture and the temporary AAC file is published only after successful encoding. No separate original is retained. If Android microphone reading fails after capturing audio, the processed frames are finalized with a fading effect tail and saved as an interrupted take. Startup also recovers completed temporary AAC files. Empty takes and files that cannot be finalized are removed. A killed process may leave an unfinished AAC container that cannot be recovered. On iOS, post-processing replaces the captured take only on success; on failure that captured take remains available. Playback, export and deletion are disabled while that take is processing. Native encoding and microphone quality still require Android and iOS device checks. Recording stops on leaving the screen or backgrounding the app, and is limited to 30 minutes. Recordings are not included in the JSON library backup; export important takes separately. Uninstalling the app removes its local recordings.
- Guitar tuner: 33 preset tunings and editable six-string tuning. The note fills green after holding within 5 cents for 1.1 seconds, followed by an optional soft confirmation sound. The cue is excluded from pitch feedback briefly to avoid triggering itself. Very low tunings require suitable strings and instrument setup.

The file picker and file access modules require a native rebuild, including CocoaPods installation on macOS for iOS. Before release, manually verify file selection, cancellation, export and restore on physical Android and iPhone devices, along with the existing live tuner checklist.


Song preference storage uses bounded per-song SQLite rows. Existing aggregate preferences are read in bounded SQL substrings and migrated transactionally; a failed migration leaves the original data intact. New editor saves enforce shared song-field limits. Backup restore also accepts larger legacy fields within the file-size limit so older valid library data remains exportable.

Imported capo arrangements store sounding chord names in song content and retain the source capo in song preferences. Display and fingering selection subtract the capo; playback applies it back to the chosen shape. Source tuning metadata is preserved in song preferences and backups. Alternate source tunings do not change the application's standard-tuning chord-shape engine.

Recognition takes tempo from native metadata or a matching Shazam page, then checks SongBPM when those do not provide it. SongBPM results must match both performer and title and agree on a valid tempo; unrelated or conflicting results are ignored. Source arrangements without a specified strum or picking pattern leave that choice to the user. Practice requests a pattern instead of substituting steady downstrokes.

Play provides a virtual guitar using the tuner artwork and string animations. Tap a string or sweep across it in either direction; separate fingers and strings have independent voices. Choose fingerings from the existing shape diagrams, with the recorded positions used by default. Add up to twenty-four chord slots and set tempo and pattern length. Pattern cells assign chord changes to beats or eighth-note offbeats; empty cells sustain the previous chord. Custom patterns loop, while an unassigned pattern advances through the chord list once per cycle. Manual chord changes take effect immediately without resetting the pulse. The optional metronome loops a short native PCM beat on the audio clock. Its button also works independently; Play restarts an enabled metronome with the pattern, while Pause stops both and remembers that choice for the next start. Free play supports individual frets from zero to twenty-four. Guitar audio uses the user's recorded open strings with pitch adjustment, bounded native preparation caches and fading voice replacement. No microphone or network access is required. Leaving the screen or backgrounding the app stops its voices, metronome and chord timer.

Android cloud-audio recognition opens files with a per-request cancellation signal. Decode work is isolated from the recognition worker so cancelling does not wait for a stalled provider. Late results are discarded and file descriptors close when provider I/O returns; no more than two blocked decoder threads are retained, with a bounded queue of two pending tasks to accept requests while finished workers return to their pool. Cancelling a queued request removes it immediately. Excess requests report Busy. A queued decode must start within one second; decoding and provider access must finish within 30 seconds. Missed deadlines cancel the request and report Busy or a file-source timeout. Provider cancellation/close is also bounded and runs outside the bridge lock. Physical cloud-provider checks remain required before release.

On macOS, `python3 test-ios-capture.py` compiles the production microphone start/stop methods against deterministic route and engine fixtures. It checks unavailable inputs, invalid hardware/tap formats, cleanup and retry. This is a capture lifecycle unit check, not a full iOS app or physical microphone test.

Microphone recognition is available on Android and iOS; audio-file recognition
is currently Android-only. An audio match becomes editable only after an
identity-checked chart contains actual chords. Returning from the editor keeps
the recognized result and its arrangement choices, so another version can be
selected without recording again. Successful chart lookups and identical audio
fingerprints are cached for ten minutes, with bounded memory. Service rate
limits are respected; catalog coverage and external availability are not
guaranteed. Large chart pages and reference-audio warmup yield between chunks
so cancellation and navigation can proceed.

On macOS, `python3 test-ios-recognition.py` checks production capture conversion,
metadata, cancellation, cached recognition and HTTP cooldowns against audio and
network fixtures. Full native builds and physical microphone tests remain
separate checks.


### Tablature in Play

The collapsible tablature panel records the virtual guitar's string touches, selected frets and relative timing. Recording starts on the first note and retains the tablature's chosen tempo and meter. The standard six-string tuning is E2–A2–D3–G3–B3–E4, with frets 0–24. A part can contain up to 128 bars and 2,048 combined note/rest events; reaching a recording limit retains the completed take. This records virtual guitar actions, not microphone audio.

The full editor also works from an empty staff. Select a string and position, choose a fret and duration, then insert a note or an all-string rest. Durations range from whole to sixteenth notes, with dotted values and triplets. Straight and triplet grids control the insertion positions; automatic cursor advance can be switched off to enter a chord. Notes show their durations, and continuation markers identify sustained notes and rests crossing a bar boundary. Common meters include 2/4, 3/4, 4/4 and 6/8. Tempo always means quarter notes per minute, including in 6/8.

Insert, append, duplicate, delete, copy and paste individual bars. Bar operations crop sustained events at the cut boundary, as described in the editor. Changing meter preserves absolute musical positions and the previous piece length, rounding up to a complete bar. Deliberately empty ending bars are retained. Undo and redo keep the latest 50 edits within the current editing session; an entire replacement recording is one undo step. Loading a different part starts a fresh history.

Choose 50/75/100% practice speed and repeat the whole part or a selected range of bars. Playback highlights strings and fret numbers, releases each string at its note's end and lets the other strings continue independently. Changing practice speed keeps the current voices sounding. Pause/resume and range entry rearticulate still-sustaining notes for their remaining duration because the native sampler cannot seek inside a sample. Starting manual playing pauses the tab player. Playback and capture stop when Play loses focus or the application backgrounds. Audio preparation can be cancelled, and long parts use a bounded preparation window. Musical time is stored as 24 ticks per quarter note; playback uses the existing native string voices with a JavaScript scheduler.

The working draft is automatically saved on this device after a short pause in editing, with a checkpoint queued within two seconds during continuous changes. Backgrounding, leaving Play and unmounting also flush pending edits. The next session restores the document, its linked song and its saved baseline. Draft writes are ordered, chunked and atomic; failed saves leave the last complete draft intact and expose a retry action. An unreadable draft is retained until a successful retry or an explicit reset. Autosaving the working copy does not overwrite the saved library entry.

Save a riff as a new library entry or attach it to an existing song. Song text, artist, links and other preferences are retained. Standalone tabs include a text preview with rhythm values and rests. Songs with saved tablature show a TAB badge and an action to open them in Play. Notes, durations, rests, meter and ending bars are included in library backup and restore. Old version-1 tablatures migrate to version 2: missing durations use a quarter-note default, shortened at the next attack on that string or the original final bar boundary. Unsaved replacements require confirmation. Text/Guitar Pro import, alternate tunings, guitar techniques, multitrack arrangements and a synchronized recording metronome are not part of this editor yet.
