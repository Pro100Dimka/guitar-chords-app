"""Check app dictionaries and the iOS language declaration. Run with Python 3."""
import json
import plistlib
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
LOCALES = ROOT / "src/locales"
IOS_CODES = {"ua": "uk", "bh": "bho", "tl": "fil", "no": "nb", "zh": "zh-Hans"}


def flatten(value, prefix=""):
    if isinstance(value, list):
        for index, item in enumerate(value):
            yield from flatten(item, f"{prefix}[{index}]")
        return
    if isinstance(value, dict):
        for key, item in value.items():
            yield from flatten(item, prefix + "." + key)
    else:
        yield prefix, value


def strings(code):
    return dict(flatten(json.loads((LOCALES / (code + ".json")).read_text(encoding="utf8"))))


def variables(text):
    return sorted(re.findall(r"{{.*?}}", text))


def main():
    codes = {"en"}
    for name in ("extra.ts", "index.ts"):
        codes.update(re.findall(r'require\("\./([\w-]+)\.json"\)', (LOCALES / name).read_text()))
    expected = {IOS_CODES.get(code, code) for code in codes}
    ios = plistlib.loads((ROOT / "ios/freetune/Info.plist").read_bytes())["CFBundleLocalizations"]
    if set(ios) != expected or len(ios) != len(codes):
        raise ValueError(f"iOS language mismatch: {expected ^ set(ios)}")
    source = strings("en")
    total = 0
    for code in sorted(codes):
        entries = strings(code)
        for key, value in entries.items():
            if key not in source or not value.strip() or variables(value) != variables(source[key]):
                raise ValueError(f"{code}{key}: invalid key, empty string or placeholder mismatch")
        missing = source.keys() - entries.keys()
        if missing and code in {"de", "es", "fr", "it", "pl", "pt", "ua", "ru"}:
            raise ValueError(f"{code}: missing {sorted(missing)}")
        if missing:
            print(f"{code}: {len(missing)} English fallbacks")
        total += len(missing)
    print(f"{len(codes)} locales, {len(source)} source strings, {total} missing translations")


if __name__ == "__main__":
    main()
