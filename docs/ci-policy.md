# CI execution policy

The required `validation` job runs on pull requests targeting `main`.
It includes offline store submission and signing guard tests.

After changes land in `main`, GitHub starts native jobs for matching paths:

| Workflow | What triggers an automatic run |
| --- | --- |
| `native-song-recognition` | Android native inputs, shared dependencies or Android native checks |
| `ios-recognition-validation` | iOS files, shared Rust inputs or iOS test scripts |
| `ios-application` | iOS build inputs and shared native dependencies |

These workflows also retain manual dispatch. The full application audit,
live chord-corpus audit and support-page publication remain manual.
These push workflows do not publish an app.

Manual iOS distribution signing is available on main.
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

## Store releases

Only a merged, same-repository pull request into `main` with the exact label
`release` at merge time starts store deployment. Do not add the label to setup,
maintenance or test PRs. Direct pushes, manual export, tagging and closing an unmerged
PR cannot submit an app. Review scripts/stores/notes.json in the release PR
for Russian, Ukrainian and English release notes. Both platforms use the same
merged SHA, version 1.0.(7 + workflow run number) and build 36 + run number.
Skipped runs may leave gaps. Update the baselines before a manual version bump.

The production jobs require both verified packages. They submit independently.
Before retrying, check both consoles. Rerun only a failed job when the store
has not accepted the binary. For an accepted binary, finish the existing
submission in its console. Never resubmit a successful store to recover the other.

Restrict both environments to the main branch. In app-store-signing, keep
APPSTORE_RELEASE_KEY_BASE64, APPSTORE_RELEASE_KEY_ID and APPSTORE_API_ISSUER_ID.
App Store Connect needs App Manager permissions for FreeTune to submit for
review. The app needs existing store metadata, active agreements and accurate
privacy and rights declarations. The workflow does not edit those declarations.
Apple localizations inherit existing locales. Release after approval is automatic.

In google-play-signing, keep ANDROID_UPLOAD_P12_BASE64 and ANDROID_UPLOAD_PASSWORD.
Set repository variables PLAY_WIF_PROVIDER (full projects/NUMBER/locations/global/
workloadIdentityPools/POOL/providers/PROVIDER path) and PLAY_SERVICE_ACCOUNT
(service account email). Enable Android Publisher, STS and IAM Credentials APIs.
Grant this service account production release and read access only to FreeTune
in Play Console. Keep managed publishing off for automatic rollout after review.
Grant roles/iam.workloadIdentityUser only on that service account to the pool
principal for this repository ID. Restrict the OIDC provider to all of:

~~~text
assertion.repository_id == '1157769340' &&
assertion.ref == 'refs/heads/main' &&
assertion.event_name == 'push' &&
assertion.workflow_ref == 'Pro100Dimka/guitar-chords-app/.github/workflows/store-release.yml@refs/heads/main' &&
assertion.repository_owner_id == '91731413' &&
assertion.sub.endsWith(':environment:google-play-signing')
~~~

Use issuer https://token.actions.githubusercontent.com and map google.subject
to assertion.sub and attribute.repository_id to assertion.repository_id. No
service account private key is required. Missing Google configuration blocks
both deployments before the builds start.

The main push must match the exact merged PR SHA. Labels are reconstructed\nfrom issue events up to the merge, so later edits cannot enable publication.\nThe check-store-access label on a merged PR runs read-only checks against both
stores. It always suppresses publication, even if release is also present.
The release workflow checks access before building, using the existing Play
bundle 36 and the Apple listing and review endpoints. These checks cannot
test approval or write access. The original Developer key is retained under
the old APPSTORE_API_KEY_* secret names and is not used for submissions.
