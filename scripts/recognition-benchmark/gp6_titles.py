"""Make optional ASCII-safe copies for legacy Guitar Pro imports."""

import xml.etree.ElementTree as ET
from pathlib import Path

from score_xml import HEADER, prepare_gp6_drums

CYRILLIC = dict(
    zip(
        "абвгдеёжзийклмнопрстуфхцчшщъыьэюяіїєґ",
        (
            "a",
            "b",
            "v",
            "g",
            "d",
            "e",
            "yo",
            "zh",
            "z",
            "i",
            "y",
            "k",
            "l",
            "m",
            "n",
            "o",
            "p",
            "r",
            "s",
            "t",
            "u",
            "f",
            "kh",
            "ts",
            "ch",
            "sh",
            "shch",
            "",
            "y",
            "",
            "e",
            "yu",
            "ya",
            "i",
            "yi",
            "ye",
            "g",
        ),
        strict=True,
    )
)
CYRILLIC.update({k.upper(): v.capitalize() for k, v in CYRILLIC.items()})
TRANSLIT = str.maketrans(CYRILLIC)


def prepare_gp6(root, *, latin=False):
    prepare_gp6_drums(root)
    # The GP6 importer maps this note attribute to its PalmMuted property.
    for note in root.iter("note"):
        if note.findtext("play/mute") == "palm":
            note.set("pizzicato", "yes")
    if latin:
        for node in root.iter():
            if node.tag not in ("movement-title", "part-name", "part-abbreviation"):
                continue
            node.text = (node.text or "").translate(TRANSLIT)


def copy_for_gp6(source, dest, *, latin=False):
    root = ET.parse(source).getroot()
    prepare_gp6(root, latin=latin)
    # Decimal references decode to the original Unicode text in an XML reader.
    payload = ET.tostring(root, encoding="us-ascii", xml_declaration=False)
    with dest.open("xb") as out:
        out.write(HEADER + payload)


if __name__ == "__main__":
    import argparse

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("dest", type=Path)
    parser.add_argument("--latin", action="store_true")
    copy_for_gp6(**vars(parser.parse_args()))
