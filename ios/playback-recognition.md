# iPhone song recognition

The iOS app target includes in-app song identification in Debug and Release. In the library, tap **+**, then **Recognize**. FreeTune starts listening after microphone permission and starts chord analysis when a full recording is available.

On iOS 18 and later, add **FreeTune → Recognize with microphone** in Control Center. The button identifies the song and opens FreeTune with the result. Once a song is identified, FreeTune checks for a matching unprotected recording stored in the phone’s Music library and runs **Recognize chords** on the full recording. Music access is requested once. If there is no match, the phone queries Internet Archive directly with artist and title. FreeTune considers only unambiguous public MP3 recordings marked CC0 1.0 or CC BY 4.0, checks size, duration and file checksum, then deletes the temporary audio after analysis. The editor retains the source and license. This lookup does not require Metro. Without a full recording the song stays visible and analysis can be retried. Microphone recognition never imports a published chart or opens a file picker.

On iOS 17 and later, `SHManagedSession` manages capture. A local `SHCustomCatalog` provides the captured query signature to the existing HTTPS recognizer. iOS 15.1 and 16 use `AVAudioEngine` with the shared fingerprint encoder. On-device analysis of a song selected from Music is available separately under **Recognize chords**.

The build verifies that the microphone bridge is packaged. For an on-device check, use a known recording, verify the artist and title, then cancel a second attempt during capture.

- [Managed sessions](https://developer.apple.com/documentation/shazamkit/shmanagedsession)
- [Apple's managed-session and headphone demonstration](https://developer.apple.com/videos/play/wwdc2023/10051/)
