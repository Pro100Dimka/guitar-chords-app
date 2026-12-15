# iPhone song recognition

The iOS app target includes in-app song identification in Debug and Release. In the library, tap **+**, then **Recognize**. FreeTune starts listening after microphone permission and looks up available song content after a match.

On iOS 18 and later, add **FreeTune → Recognize with microphone** in Control Center. The button opens FreeTune and starts the same microphone flow. Once a song is identified, FreeTune checks for a matching unprotected recording stored in the phone’s Music library and runs **Recognize chords** on the full recording. Music access is requested once. When no local recording is available, FreeTune looks up published chords. A Dev build with online audio analysis enabled on Metro can also pass the matched online recording to the same analyzer.

On iOS 17 and later, `SHManagedSession` manages capture. A local `SHCustomCatalog` provides the captured query signature to the existing HTTPS recognizer. iOS 15.1 and 16 use `AVAudioEngine` with the shared fingerprint encoder. On-device analysis of a song selected from Music is available separately under **Recognize chords**.

The build verifies that the microphone bridge is packaged. For an on-device check, use a known recording, verify the artist and title, then cancel a second attempt during capture.

- [Managed sessions](https://developer.apple.com/documentation/shazamkit/shmanagedsession)
- [Apple's managed-session and headphone demonstration](https://developer.apple.com/videos/play/wwdc2023/10051/)
