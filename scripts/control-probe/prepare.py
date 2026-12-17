"""Build the single PickStreaks template symbol shared by FreeTune and WidgetKit."""

import json
from pathlib import Path
import subprocess
import sys
import xml.etree.ElementTree as ET


def prepare(folder: Path, tool: Path):
    source = (folder / "RecognitionControl.swift").read_text(encoding="utf-8")
    button = source.partition("ControlWidgetToggle(")[2].partition(".displayName(")[0]
    if (source.count(": ControlWidget {") != 1 or source.count("ControlWidgetToggle(") != 1
            or "ControlWidgetButton(" in source or "isOn: listening" not in button
            or 'Image("PickStreaks")' not in button or 'action: RecognizeSongIntent()' not in button
            or "isActive: isActive" not in button):
        raise ValueError("Expected one recognition control using PickStreaks")
    symbol = folder / "ControlSymbols.xcassets" / "PickStreaks.symbolset"
    config = json.loads((symbol / "Contents.json").read_text())
    if config["properties"]["symbol-rendering-intent"] != "template":
        raise ValueError("The pick must use template rendering")
    output = symbol / config["symbols"][0]["filename"]
    subprocess.run([str(tool), str(folder / "pick.svg"), "--format", "sfsymbol",
                    "--output", str(output)], check=True)
    symbols = ET.parse(output).find(".//{*}g[@id='Symbols']")
    if symbols is None:
        raise ValueError("Missing SwiftDraw symbols")
    for weight in ("Ultralight", "Regular", "Black"):
        variant = symbols.find(f"{{*}}g[@id='{weight}-S']")
        if variant is None or not any(
            path.get("d") for path in variant.iterfind(".//{*}path")
        ):
            raise ValueError(f"Missing SwiftDraw geometry for {weight}-S")


if __name__ == "__main__":
    prepare(Path("ios/RecognitionControl"), Path(sys.argv[1]))
