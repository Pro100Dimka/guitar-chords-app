"""Store operations. Execute only from a merged, explicitly marked release PR."""
import base64
import json
import os
from pathlib import Path
import re
import sys
import time
from urllib.parse import urlencode
from urllib.request import Request, urlopen
from urllib.error import HTTPError

PACKAGE = "com.freetune"
GOOGLE = "https://androidpublisher.googleapis.com"
PLAY = f"/androidpublisher/v3/applications/{PACKAGE}/edits"
APPLE = "https://api.appstoreconnect.apple.com/v1"
NOTES = Path(__file__).with_name("notes.json")


def validate(event, env):
    pr = event["pull_request"]
    repo = "Pro100Dimka/guitar-chords-app"
    if not (env["GITHUB_REPOSITORY"] == repo and env["GITHUB_EVENT_NAME"] == "pull_request"
            and event["action"] == "closed" and pr["merged"] is True
            and pr["base"]["ref"] == "main" and env["GITHUB_REF"] == "refs/heads/main"
            and pr["head"]["repo"]["full_name"] == repo
            and pr["merge_commit_sha"] == env["GITHUB_SHA"]
            and not any(label["name"].lower() == "check-store-access" for label in pr["labels"])
            and any(label["name"] == "release" for label in pr["labels"])):
        raise ValueError("Not a release merge")
    notes = json.loads(NOTES.read_text(encoding="utf-8"))
    if set(notes) != {"ru", "uk", "en"} or not all(
            isinstance(s, str) and 0 < len(s.strip()) <= 500 for s in notes.values()):
        raise ValueError("Expected release notes in ru, uk and en (1–500 characters)")
    # A rerun retains its run number, hence both stores get the same build.
    number = int(env["GITHUB_RUN_NUMBER"])
    return f"1.0.{7 + number}", str(36 + number), notes


def request(url, token, method="GET", body=None):
    headers = {"Authorization": "Bearer " + token}
    if isinstance(body, bytes):
        headers["Content-Type"] = "application/octet-stream"
    elif body is not None:
        headers["Content-Type"] = "application/json"
        body = json.dumps(body).encode()
    try:
        with urlopen(Request(url, body, headers, method=method), timeout=300) as response:
            return json.loads(response.read() or b"{}")
    except HTTPError as exc:
        # Do not print headers or raw responses from the stores.
        raise RuntimeError(f"{method} {url.split('?')[0]} returned {exc.code}") from None


def play(version, build, notes, aab):
    token = os.environ["PLAY_TOKEN"]
    edit = request(GOOGLE + PLAY, token, "POST", {})["id"]
    base = f"{PLAY}/{edit}"
    try:
        bundle = request(GOOGLE + "/upload" + base + "/bundles?uploadType=media",
                         token, "POST", aab.read_bytes())
        if str(bundle["versionCode"]) != build:
            raise ValueError("Unexpected AAB version")
        locales = {"ru": "ru-RU", "uk": "uk", "en": "en-US"}
        release = {"name": version, "versionCodes": [build], "status": "completed",
                   "releaseNotes": [{"language": locales[k], "text": v} for k, v in notes.items()]}
        request(GOOGLE + base + "/tracks/production", token, "PUT",
                {"track": "production", "releases": [release]})
        request(GOOGLE + base + ":validate", token, "POST")
    except Exception:
        request(GOOGLE + base, token, "DELETE")
        raise
    request(GOOGLE + base + ":commit?changesNotSentForReview=false", token, "POST")


def apple(path, method="GET", data=None, *, first_page=False, **filters):
    import jwt
    now = int(time.time())
    token = jwt.encode({"iss": os.environ["APPSTORE_API_ISSUER_ID"], "iat": now,
                        "exp": now + 600, "aud": "appstoreconnect-v1"},
                       base64.b64decode(os.environ["APPSTORE_API_KEY_BASE64"]),
                       algorithm="ES256", headers={"kid": os.environ["APPSTORE_API_KEY_ID"]})
    if filters:
        path += "?" + urlencode({f"filter[{k}]": v for k, v in filters.items()})
    response = request(APPLE + "/" + path, token, method, {"data": data} if data else None)
    if not first_page and response.get("links", {}).get("next"):
        raise ValueError("Ambiguous Apple response, review in App Store Connect")
    return response.get("data")


def resource(kind, identifier):
    return {"type": kind, "id": identifier}


def relationship(kind, identifier):
    return {"data": resource(kind, identifier)}


def ios(version, build, notes):
    app, = apple("apps", bundleId=PACKAGE)
    app_id = app["id"]
    for _ in range(90):
        builds = apple("builds", app=app_id, version=build,
                       **{"preReleaseVersion.version": version, "preReleaseVersion.platform": "IOS"})
        if builds:
            binary, = builds
            state = binary["attributes"]["processingState"]
            if state == "VALID":
                break
            if state != "PROCESSING":
                raise ValueError(f"Apple build state {state}")
        time.sleep(30)
    else:
        raise TimeoutError("Apple has not finished processing the build")
    existing = apple(f"apps/{app_id}/appStoreVersions", platform="IOS", versionString=version)
    attributes = {"releaseType": "AFTER_APPROVAL"}
    links = {"build": relationship("builds", binary["id"])}
    if existing:
        target, = existing
        if target["attributes"]["appStoreState"] != "PREPARE_FOR_SUBMISSION":
            raise ValueError("Apple version is not an editable draft")
        apple("appStoreVersions/" + target["id"], "PATCH",
              dict(resource("appStoreVersions", target["id"]), attributes=attributes, relationships=links))
    else:
        target = apple("appStoreVersions", "POST", {
            "type": "appStoreVersions",
            "attributes": dict(attributes, platform="IOS", versionString=version),
            "relationships": dict(links, app=relationship("apps", app_id))})
    vid = target["id"]
    localizations = apple(f"appStoreVersions/{vid}/appStoreVersionLocalizations")
    if not localizations:
        raise ValueError("No App Store localizations")
    for loc in localizations:
        language = loc["attributes"]["locale"].split("-")[0]
        apple("appStoreVersionLocalizations/" + loc["id"], "PATCH",
              dict(resource("appStoreVersionLocalizations", loc["id"]),
                   attributes={"whatsNew": notes.get(language, notes["en"])}))
    # Only submit a fresh review containing our version, never another editor's draft.
    review = apple("reviewSubmissions", "POST", {
        "type": "reviewSubmissions", "attributes": {"platform": "IOS"},
        "relationships": {"app": relationship("apps", app_id)}})
    rid = review["id"]
    apple("reviewSubmissionItems", "POST", {
        "type": "reviewSubmissionItems", "relationships": {
            "reviewSubmission": relationship("reviewSubmissions", rid),
            "appStoreVersion": relationship("appStoreVersions", vid)}})
    apple("reviewSubmissions/" + rid, "PATCH",
          dict(resource("reviewSubmissions", rid), attributes={"submitted": True}))


if __name__ == "__main__":
    version, build, notes = validate(json.loads(Path(os.environ["GITHUB_EVENT_PATH"]).read_text()), os.environ)
    command = sys.argv[1]
    if command == "plan":
        with open(os.environ["GITHUB_OUTPUT"], "a") as out:
            print(f"version={version}\nbuild={build}", file=out)
    elif command == "play":
        play(version, build, notes, Path(sys.argv[2]))
    elif command == "apple":
        ios(version, build, notes)
    else:
        raise ValueError("Unknown command")
    print(f"{command} succeeded for {version} ({build})")
