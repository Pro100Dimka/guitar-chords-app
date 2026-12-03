# CI execution policy

Builds and automated checks run for ready pull requests targeting `main`, and
for `main` itself. Work in progress should remain in a draft pull request.

| Event | Jobs may run |
| --- | --- |
| Push to `main` | Yes, subject to each workflow's existing path filters |
| Push to another branch | No |
| Ready pull request to `main`: opened, updated, reopened, or marked ready | Yes |
| Draft pull request | No |
| Pull request targeting another branch | No |
| Manual workflow dispatch on `main` | Yes |
| Manual workflow dispatch on another branch or tag | No |

The three PR workflows also receive `converted_to_draft` events. Their existing
workflow concurrency groups can cancel an older run while the new draft run's
jobs are skipped. A skipped run can still appear in Actions; it does not start
the build/test jobs.

All existing build commands, check names, dependencies and path filters are
retained. The full application audit and live chord-corpus audit remain manual.
Support-page publication also remains manual and is restricted to `main`;
this policy does not add automatic deployment.

Job-level conditions enforce this policy independently of event filters. When
a job already has a condition (such as the audit summary's `always()`), the
policy is combined with it using AND.

Distribution signing runs only through `ios-distribution` dispatched on `main`.
It exports the archive from a successful manual `ios-application` run on `main`
without compiling again. The source run ID and archive manifest must agree.
The `app-store-signing` environment needs these secrets:

- `APPSTORE_CERTIFICATE_BASE64`: distribution certificate and private key as P12.
- `APPSTORE_CERTIFICATE_PASSWORD`: password for that P12.
- `APPSTORE_APP_PROFILE_BASE64`: App Store profile for `com.freetune`.
The first iOS release excludes recognition extensions and uses only the app
profile. The existing extension secret is retained for future releases.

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
