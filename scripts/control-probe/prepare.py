"""Compare catalog rendering intent and SwiftDraw conversion in an isolated CI checkout."""

import json
import os
import re
from pathlib import Path
import subprocess
import xml.etree.ElementTree as ET


def prepare(root: Path, tool: Path, scratch: Path):
    folder = root / "RecognitionControl"
    source = folder / "RecognitionControl.swift"
    text = source.read_text()
    original = "RecognitionControl(); RecognitionActivity()"
    assert text.count(original) == 1
    catalog = folder / "ControlSymbols.xcassets"
    base = catalog / "RecognitionPick.symbolset"
    svg = (base / "RecognitionPick.svg").read_bytes()
    # Extract the original pick before SF Symbols template positioning.
    paths = ET.fromstring(svg).findall(".//{*}g[@id='Regular-M']/{*}path")
    assert len(paths) == 1
    plain = scratch / "pick.svg"
    plain.write_text(
        '<svg xmlns="http://www.w3.org/2000/svg" width="1240" height="1240" '
        'viewBox="0 0 1240 1240"><path fill="black" d="' + paths[0].attrib["d"] + '"/></svg>'
    )
    converted = scratch / "converted.svg"
    subprocess.run([str(tool), str(plain), "--format", "sfsymbol",
                    "--output", str(converted)], check=True)
    drawn = converted.read_bytes()
    # SwiftDraw 0.28.0 writes the small scale. Our input template uses medium.
    symbols = ET.fromstring(drawn).find(".//{*}g[@id='Symbols']")
    assert symbols is not None
    for weight in ("Ultralight", "Regular", "Black"):
        variant = symbols.find(f"{{*}}g[@id='{weight}-S']")
        assert variant is not None and any(
            path.get("d") for path in variant.iterfind(".//{*}path")
        ), f"Missing SwiftDraw geometry for {weight}-S"

    # Same API and fresh asset names for all four combinations.
    variants = [
        ("Original", svg, False),
        ("Template", svg, True),
        ("Draw", drawn, False),
        ("Streaks", drawn, True),
    ]
    controls = []
    entries = []
    for index, (name, data, template) in enumerate(variants, 1):
        asset = "Pick" + name
        symbol = catalog / (asset + ".symbolset")
        symbol.mkdir()
        (symbol / "pick.svg").write_bytes(data)
        config = json.loads((base / "Contents.json").read_text())
        config["symbols"][0]["filename"] = "pick.svg"
        if template:
            config["properties"] = {"symbol-rendering-intent": "template"}
        (symbol / "Contents.json").write_text(json.dumps(config))
        entries.append((name, f'Label("{index} {name}", image: "{asset}")'))
    entries.append(("Check", 'Label("5 Check", systemImage: SymbolStatus.icon)'))
    for index, (name, label) in enumerate(entries, 1):
        controls.append(f"""
struct Probe{name}: ControlWidget {{
  var body: some ControlWidgetConfiguration {{
    StaticControlConfiguration(kind: "com.freetune.matrix.{name}") {{
      ControlWidgetButton(action: RecognizeSongIntent()) {{
        {label}
      }}
    }}
    .displayName("{index} {name}")
  }}
}}
""")
    bundle = "; ".join(f"Probe{name}()" for name, _ in entries) + "; RecognitionActivity()"
    generated = text.replace(original, bundle) + """
private enum SymbolStatus {
  static var icon: String {
    guard let pick = UIImage(named: "PickStreaks", in: .main, compatibleWith: nil)
    else { return "exclamationmark.triangle" }
    return pick.isSymbolImage ? "checkmark.circle" : "xmark.circle"
  }
}
""" + "".join(controls)
    types = re.findall(r"\b(?:enum|struct|class)\s+(\w+)", generated)
    assert len(types) == len(set(types)), "Duplicate Swift type in probe"
    source.write_text(generated)


if __name__ == "__main__":
    if os.environ.get("GITHUB_ACTIONS") != "true":
        raise SystemExit("Use only in an isolated Actions checkout")
    temp = Path(os.environ["RUNNER_TEMP"])
    prepare(Path("ios"), temp / "swiftdrawcli", temp)
