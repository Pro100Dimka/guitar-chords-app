"""Rebuild FreeTune's bundled icon assets after adding icons (fonttools 4.66.1)."""
import io
import json
from pathlib import Path
import re

from fontTools import subset
from fontTools.ttLib import TTFont


ROOT = Path(__file__).resolve().parents[1]
PACKAGE = ROOT / "node_modules/react-native-vector-icons"
OUTPUT = ROOT / "assets/icon-fonts"


def generate(family, names):
    glyphs = json.loads((PACKAGE / f"glyphmaps/{family}.json").read_text("utf8"))
    used = {name: glyphs[name] for name in sorted(names & glyphs.keys())}
    if not used:
        raise ValueError(f"No icons found for {family}")
    original = PACKAGE / f"Fonts/{family}.ttf"
    # The supplied fonts use authored bounding boxes for their bearings.
    # Recalculating them shifts the raster even when outlines are identical.
    font = TTFont(original, recalcTimestamp=False, recalcBBoxes=False)
    builder = subset.Subsetter()
    builder.populate(unicodes=used.values())
    builder.subset(font)
    data = io.BytesIO()
    font.save(data)

    # Verify the serialized file, including the family used by RN and all
    # advance widths, bearings and vector outlines at the original codepoints.
    before = TTFont(original)
    after = TTFont(data)
    for name_id in (1, 2, 4, 6):
        assert before["name"].getDebugName(name_id) == after["name"].getDebugName(name_id)
    assert before["head"].unitsPerEm == after["head"].unitsPerEm
    old, new = before.getBestCmap(), after.getBestCmap()
    assert set(new) == set(used.values())
    for code in new:
        assert before["hmtx"][old[code]] == after["hmtx"][new[code]]
        for field in ("xMin", "xMax", "yMin", "yMax"):
            assert (getattr(before["glyf"][old[code]], field, None) ==
                    getattr(after["glyf"][new[code]], field, None))
        assert (before["glyf"][old[code]].getCoordinates(before["glyf"]) ==
                after["glyf"][new[code]].getCoordinates(after["glyf"]))
    OUTPUT.mkdir(exist_ok=True)
    (OUTPUT / f"{family}.ttf").write_bytes(data.getvalue())
    (OUTPUT / f"{family}.json").write_bytes((json.dumps(used, indent=2) + "\n").encode())
    print(f"{family}: {len(used)} names, {original.stat().st_size} -> {len(data.getvalue())} bytes")


if __name__ == "__main__":
    # Include both families for every literal, including menu data, conditional
    # names and strings passed via props. Do not infer names just from JSX tags.
    names = set()
    for path in (ROOT / "src").rglob("*"):
        if path.suffix in {".ts", ".tsx", ".js", ".jsx", ".json"}:
            names.update(re.findall(r"""["'`]([a-z0-9-]+)["'`]""", path.read_text("utf8")))
    for family in ("Ionicons", "MaterialCommunityIcons"):
        generate(family, names)
