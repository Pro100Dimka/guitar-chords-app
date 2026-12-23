"""Read-only checks for the production identities. Never log response data."""
import os
import sys

from release import GOOGLE, PACKAGE, apple, request


def check_play():
    # First production AAB. This endpoint reads metadata, never creates an edit.
    request(f"{GOOGLE}/androidpublisher/v3/applications/{PACKAGE}/generatedApks/36",
            os.environ["PLAY_TOKEN"])
    print("Google Play verified access to the published FreeTune bundle.")


def check_apple():
    app, = apple("apps", bundleId=PACKAGE)
    if app["attributes"]["bundleId"] != PACKAGE:
        raise ValueError("Unexpected Apple application")
    for path in ("appStoreVersions", "reviewSubmissions"):
        apple(f"apps/{app['id']}/{path}?limit=1", first_page=True)
    print("App Store Connect verified app, version and review access.")


if __name__ == "__main__":
    {"play": check_play, "apple": check_apple}[sys.argv[1]]()
