"""Run with three different isolated guitar recordings, no score labels needed."""
from itertools import permutations
from pathlib import Path
import sys
import tempfile

import numpy as np
from cleanup import clean
from profiles import observe, spatial
from guitar_parts import split
from separate import decode, library


def check(lib, channels, refs, solo_samples=0):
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
        if solo_samples:
            # One instrument enters later. Do not turn the first one's
            # stereo reflections into a second performance during the intro.
            silent = np.argmax(corr[:, 1])
            leak = np.linalg.norm(parts[silent][:solo_samples]) / np.linalg.norm(x[:solo_samples])
            print("Intro leakage (dB)", round(20*np.log10(leak+1e-12), 1))
            assert leak < .1


if __name__ == "__main__":
    lib = library()
    a, b, c = [decode(Path(p))[:441000].mean(1) for p in sys.argv[1:]]
    for signal in (a, b, c):
        signal *= .18 / np.abs(signal).max()
    check(lib, [a, a], [a])
    check(lib, [a, np.roll(a, 2205)], [a])
    check(lib, [a, .6*a + .6*np.roll(a, 1361)], [a])
    # Several reflections of a single performance evade the one-delay veto.
    check(lib, [a + .32*np.roll(a, 2541) + .21*np.roll(a, 7600),
                a + .35*np.roll(a, 4010) + .24*np.roll(a, 8390)], [a])
    # One central solo before and after a wide duet. Check the duet
    # separately so the longer solo cannot inflate the matched score.
    solo = np.tile(a, 3)
    with tempfile.TemporaryDirectory() as tmp:
        folder = Path(tmp)
        x = np.stack([solo, np.r_[a, b, a]], axis=1)
        report = {}
        assert split(lib, x, folder, report=report) == 2
        assert report["wide_phrases_seconds"]
        parts = [decode(path) for path in sorted(folder.glob("*.wav"))]
        assert np.max(abs(sum(parts)-x)) < 1e-6
        duet = [part[len(a):2*len(a)].mean(1) for part in parts]
        corr = np.corrcoef(duet + [a, b])[:2, 2:]
        print("Local duet correlation", corr.round(3))
        assert np.min(corr.diagonal()) > .85
        assert max(abs(corr[0, 1]), abs(corr[1, 0])) < .25
        for section in (parts[1][:len(a)], parts[1][2*len(a):]):
            assert np.linalg.norm(section) < .03*np.linalg.norm(a)
    # Applying delay or moving the same performance during the middle
    # section must not qualify it as a second part.
    for effect in (np.roll(a, 5142), np.roll(a, 3100)+.5*np.roll(a, 1270),
                   a*(1+.7*np.sin(np.arange(len(a))*.0008))):
        check(lib, [solo, np.r_[a, effect, a]], [solo])
    check(lib, [a, b], [a, b])
    check(lib, [a+.2*b, b+.2*a], [a, b])
    check(lib, [a+.2*b+.6*c, b+.2*a+.6*c], [a, b, c])
    check(lib, [a+.2*b, a+b], [a, b])
    late = b.copy()
    late[:88200] = 0
    check(lib, [a + .2*late + .15*np.roll(a, 3400),
                .2*a + late + .12*np.roll(a, 5500)], [a, late], solo_samples=84000)
    # Original level and phase are retained, even for inverted channels.
    stereo = np.stack([a, -.5*a], axis=1)
    power, pan, phase = spatial(observe(stereo))
    strong = power > power.max()*.01
    assert np.allclose(pan[strong], -1/3) and np.allclose(phase.real[strong], -1)
    # A correlated residual must also be present in the original.
    refs = [("Прочие звуки", .15*stereo)]
    reduced = .85*stereo
    assert clean(reduced, refs, reduced) is reduced
    recovered = clean(reduced, refs, stereo)
    assert np.linalg.norm(recovered-stereo) < .25*np.linalg.norm(reduced-stereo)
