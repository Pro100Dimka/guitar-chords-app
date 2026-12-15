"""Run with three different isolated guitar recordings, no score labels needed."""
from itertools import permutations
from pathlib import Path
import sys
import tempfile

import numpy as np
from guitar_parts import split
from separate import decode, library


def check(lib, channels, refs):
    x = np.ascontiguousarray(np.stack(channels, axis=1), dtype="f")
    with tempfile.TemporaryDirectory() as tmp:
        folder = Path(tmp)
        count = split(lib, x, folder)
        assert count == len(refs), (count, len(refs))
        if count == 1:
            assert not list(folder.glob("*.wav"))
            return
        parts = [decode(p) for p in sorted(folder.glob("*.wav"))]
        assert len(parts) == count
        assert np.max(abs(sum(parts)-x)) < 1e-6
        corr = np.corrcoef([p.mean(1) for p in parts] + refs)[:count, count:]
        # One-to-one permutation. Every reference needs its own output.
        score = max(min(corr[i, j] for i, j in enumerate(order))
                    for order in permutations(range(count)))
        print("Minimum matched correlation", round(score, 3))
        assert score > .8


if __name__ == "__main__":
    lib = library()
    a, b, c = [decode(Path(p))[:441000].mean(1) for p in sys.argv[1:]]
    for signal in (a, b, c):
        signal *= .18 / np.abs(signal).max()
    check(lib, [a, a], [a])
    check(lib, [a, np.roll(a, 2205)], [a])
    check(lib, [a, .6*a + .6*np.roll(a, 1361)], [a])
    check(lib, [a+.2*b, b+.2*a], [a, b])
    check(lib, [a+.2*b+.6*c, b+.2*a+.6*c], [a, b, c])
    check(lib, [a+.2*b, a+b], [a, b])
