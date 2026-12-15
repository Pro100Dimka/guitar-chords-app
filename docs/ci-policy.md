# CI execution policy

Before merging into `main`, run `song-autofill-checks` manually in GitHub
Actions on the pull request's branch after the last commit. The `validation`
job checks that commit and is the only required status check on `main`.
Committing again requires validating the new head commit. Ordinary commits
and pull request updates do not start these workflows automatically.

After changes land in `main`, GitHub starts native jobs for matching paths:

| Workflow | What triggers an automatic run |
| --- | --- |
| `native-song-recognition` | Android native inputs, shared dependencies or Android native checks |
| `ios-recognition-validation` | iOS files, shared Rust inputs or iOS test scripts |
| `ios-application` | iOS build inputs and shared native dependencies |

These workflows also retain manual dispatch. The full application audit,
live chord-corpus audit and support-page publication remain manual.
The post-merge workflows do not publish an app.

Distribution signing runs only through `ios-distribution` dispatched on `main`.
It exports the archive from a successful manual `ios-application` run on `main`
without compiling again. The source run ID and archive manifest must agree.
The `app-store-signing` environment needs these secrets:

- `APPSTORE_CERTIFICATE_BASE64`: distribution certificate and private key as P12.
- `APPSTORE_CERTIFICATE_PASSWORD`: password for that P12.
- `APPSTORE_APP_PROFILE_BASE64`: App Store profile for `com.freetune`.
- `APPSTORE_EXTENSION_PROFILE_BASE64`: App Store profile for `com.freetune.RecognitionControl`.
- `PREVIEW_APP_PROFILE_BASE64` and `PREVIEW_EXTENSION_PROFILE_BASE64`: registered-device
  profiles for `com.freetune.dev` and `com.freetune.dev.RecognitionControl` when exporting a Dev IPA.

Restrict this environment to `main`. The workflow uses a temporary keychain,
checks the profiles' team, app identifiers, expiry and distribution type, and
removes signing material after export. Only the verified IPA and source manifests
are uploaded as artifacts.

The optional `upload_to_app_store` input validates the IPA with Apple's `altool`
and uploads it to App Store Connect. It needs `APPSTORE_API_KEY_BASE64`,
`APPSTORE_API_KEY_ID` and `APPSTORE_API_ISSUER_ID` in the same environment, using
an App Store Connect key with the Developer role. The temporary API key is
removed after upload. Upload does not submit the app for review or release it;
Apple processing and physical iPhone testing remain separate release gates.
