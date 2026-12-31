import copy
import os
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

import release
import check_access


class StoreTests(unittest.TestCase):
    def test_signing_environment_is_bound_to_release_jobs(self):
        workflow = (Path(__file__).resolve().parents[2] / ".github/workflows/store-release.yml").read_text()
        for name, following in (("check-apple", "plan"), ("sign-iphone", "android")):
            job = workflow.split(f"\n  {name}:\n", 1)[1].split(f"\n  {following}:\n", 1)[0]
            self.assertIn("    environment: app-store-signing\n", job)
            for key in ("APPSTORE_CERTIFICATE_BASE64", "APPSTORE_CERTIFICATE_PASSWORD",
                        "APPSTORE_APP_PROFILE_BASE64", "APPSTORE_EXTENSION_PROFILE_BASE64"):
                self.assertIn(key + ": ${{ secrets." + key + " }}", job)
        self.assertIn("run: bash scripts/stores/export-iphone.sh", job)

    def setUp(self):
        repo = "Pro100Dimka/guitar-chords-app"
        self.env = dict(GITHUB_REPOSITORY=repo, GITHUB_EVENT_NAME="push",
                        GITHUB_SHA="a"*40, GITHUB_REF="refs/heads/main", GITHUB_RUN_NUMBER="1")
        self.event = {"after": "a"*40, "ref": "refs/heads/main", "forced": False}
        self.args = release.validate(self.event, self.env)

    def test_only_labelled_merge(self):
        self.assertEqual(self.args[:2], ("1.0.8", "37"))
        sha = self.event["after"]
        pull = {"number": 1, "merged_at": "today", "base": {"ref": "main"},
                "head": {"repo": {"full_name": release.REPO}}, "merge_commit_sha": sha}
        label = {"event": "labeled", "label": {"name": "release"}}
        check = {"event": "labeled", "label": {"name": "check-store-access"}}
        merged = {"event": "merged", "commit_id": sha}

        def mode(events, pulls=None):
            return release.select_mode(sha, release.REPO, [pull] if pulls is None else pulls,
                                       lambda _: events)
        self.assertEqual(mode([label, merged]), "release")
        android = {"event": "labeled", "label": {"name": "release-android"}}
        ios = {"event": "labeled", "label": {"name": "release-ios"}}
        self.assertEqual(mode([ios, merged]), "ios")
        self.assertEqual(mode([ios, label, merged]), "skip")
        self.assertEqual(mode([ios, android, merged]), "skip")
        self.assertEqual(mode([ios, check, merged]), "check")
        self.assertEqual(mode([merged, ios]), "skip")
        self.assertEqual(mode([android, merged]), "android")
        self.assertEqual(mode([android, label, merged]), "skip")
        self.assertEqual(mode([android, check, merged]), "check")
        self.assertEqual(mode([merged, android]), "skip")
        self.assertEqual(mode([android, dict(android, event="unlabeled"), merged]), "skip")
        self.assertEqual(mode([label, check, merged]), "check")
        self.assertEqual(mode([merged, label]), "skip")
        self.assertEqual(mode([label, dict(label, event="unlabeled"), merged]), "skip")
        self.assertEqual(mode([merged]), "skip")
        self.assertEqual(mode([], []), "skip")
        for update in ({"merged_at": None}, {"base": {"ref": "dev"}},
                       {"merge_commit_sha": "b"*40}, {"head": {"repo": {"full_name": "fork/app"}}}):
            self.assertEqual(mode([label, merged], [dict(pull, **update)]), "skip")
        with self.assertRaises(ValueError):
            mode([label])
        for name in ("pull_request", "workflow_dispatch", "pull_request_target"):
            with self.assertRaises(ValueError):
                release.validate(self.event, dict(self.env, GITHUB_EVENT_NAME=name))
        with self.assertRaises(ValueError):
            release.validate(dict(self.event, forced=True), self.env)

    @patch.dict(os.environ, PLAY_TOKEN="test")
    @patch.object(check_access, "request")
    @patch.object(check_access, "apple")
    def test_access_checks_only_read(self, apple, request):
        apple.side_effect = [[{"id": "app", "attributes": {"bundleId": "com.freetune"}}], [], []]
        check_access.check_play()
        check_access.check_apple()
        self.assertEqual(request.call_count, 1)
        self.assertEqual(len(request.call_args.args), 2)
        self.assertTrue(request.call_args.args[0].endswith("/com.freetune/generatedApks/36"))
        self.assertEqual([c.args for c in apple.call_args_list], [
            ("apps",), ("apps/app/appStoreVersions?limit=1",), ("apps/app/reviewSubmissions?limit=1",)])

    @patch.dict(os.environ, PLAY_TOKEN="test")
    @patch.object(release, "request")
    def test_production(self, api):
        api.side_effect = [{"id": "test"}, {"versionCode": 37}, {}, {}, {}]
        release.play(*self.args, Mock())
        track = api.call_args_list[2].args
        self.assertTrue(track[0].endswith("/tracks/production"))
        self.assertEqual(track[3]["releases"][0]["versionCodes"], ["37"])
        self.assertEqual(len(track[3]["releases"][0]["releaseNotes"]), 3)
        self.assertIn(":validate", api.call_args_list[3].args[0])
        self.assertIn(":commit?changesNotSentForReview=false", api.call_args.args[0])

    @patch.dict(os.environ, PLAY_TOKEN="test")
    @patch.object(release, "request")
    def test_wrong_bundle_discards_edit(self, api):
        api.side_effect = [{"id": "edit"}, {"versionCode": 36}, {}]
        with self.assertRaises(ValueError):
            release.play(*self.args, Mock())
        self.assertEqual(api.call_args.args[2], "DELETE")

    @patch.object(release, "apple")
    def test_review_only_this_version(self, api):
        api.side_effect = [[{"id": "app"}],
                           [{"id": "binary", "attributes": {"processingState": "VALID"}}],
                           [], {"id": "version"}, [{"id": "loc", "attributes": {"locale": "uk"}}],
                           {}, {"id": "review"}, {}, {}]
        release.ios(*self.args)
        calls = api.call_args_list
        self.assertEqual(calls[1].kwargs["version"], "37")
        self.assertEqual(calls[1].kwargs["preReleaseVersion.version"], "1.0.8")
        self.assertEqual(calls[3].args[2]["attributes"]["releaseType"], "AFTER_APPROVAL")
        self.assertEqual(calls[5].args[2]["attributes"]["whatsNew"], self.args[2]["uk"])
        self.assertEqual(calls[7].args[2]["relationships"]["appStoreVersion"]["data"]["id"], "version")
        self.assertEqual(calls[8].args[:2], ("reviewSubmissions/review", "PATCH"))
        self.assertTrue(calls[8].args[2]["attributes"]["submitted"])

    @patch.object(release, "apple")
    def test_preserve_prepared_draft_notes_and_fill_only_missing_locales(self, api):
        api.side_effect = [[{"id": "app"}],
                           [{"id": "binary", "attributes": {"processingState": "VALID"}}],
                           [{"id": "draft", "attributes": {"appStoreState": "PREPARE_FOR_SUBMISSION"}}],
                           {}, [{"id": "ready", "attributes": {"locale": "en-US", "whatsNew": "Edited notes"}},
                                {"id": "empty", "attributes": {"locale": "uk", "whatsNew": None}}],
                           {}, {"id": "review"}, {"id": "unexpected"}, {}, {}]
        release.ios(*self.args)
        calls = api.call_args_list
        self.assertEqual(calls[3].args[:2], ("appStoreVersions/draft", "PATCH"))
        self.assertEqual(calls[5].args[0], "appStoreVersionLocalizations/empty")
        self.assertEqual(calls[5].args[2]["attributes"]["whatsNew"], self.args[2]["uk"])
        self.assertEqual(calls[7].args[2]["relationships"]["appStoreVersion"]["data"]["id"], "draft")

    @patch.object(release, "apple")
    def test_invalid_apple_build(self, api):
        api.side_effect = [[{"id": "app"}], [{"attributes": {"processingState": "INVALID"}}]]
        with self.assertRaises(ValueError):
            release.ios(*self.args)
        self.assertEqual(api.call_count, 2)


if __name__ == "__main__":
    unittest.main()
