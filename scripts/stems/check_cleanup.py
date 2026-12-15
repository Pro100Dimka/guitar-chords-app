"""Paired guitar-bus evaluation. Only the evaluator reads note annotations."""
import json
from pathlib import Path
import sys
import tempfile
import numpy as np
from separate import library, decode, RATE
from guitar_parts import split
from cleanup import clean, flux
from polish import polish


def aligned_parts(lib, x, targets):
    with tempfile.TemporaryDirectory() as tmp:
        folder = Path(tmp)
        n = split(lib, x, folder)
        parts = [decode(p).mean(1) for p in sorted(folder.glob("*.wav"))] if n > 1 else [x.mean(1)]
    # Assign distinct outputs to references. Missing parts get silence.
    if n == 1:
        parts.append(np.zeros(len(x), dtype="f"))
    c = np.nan_to_num(np.corrcoef(parts+targets))[:len(parts), -2:]
    _, i, j = max((abs(c[i, 0])+abs(c[j, 1]), i, j)
                  for i in range(len(parts)) for j in range(len(parts)) if i != j)
    return n, [parts[i], parts[j]]


def measure(lib, audio, targets, attacks):
    n, parts = aligned_parts(lib, audio, targets)
    sdr = []
    hits = set()
    for k, (part, target) in enumerate(zip(parts, targets)):
        proj = target * (part @ target) / (target @ target)
        sdr.append(10*np.log10(max(1e-6, float(proj @ proj)) /
                                max(1e-6, float((part-proj) @ (part-proj)))))
        if not part.any():
            sdr[-1] = -60
            continue
        f = flux(part[:, None])
        # One-to-one peaks within 50 ms. This measures attack timing, not pitch.
        times = list((np.where((f[1:-1] > f[:-2]) & (f[1:-1] >= f[2:]) &
                               (f[1:-1] > np.median(f)*2))[0]+2)*1024/RATE)
        for i, t in enumerate(attacks[k]):
            while times and times[0] < t-.05:
                times.pop(0)
            if times and times[0] <= t+.05:
                hits.add((k, i))
                times.pop(0)
    return n, round(float(np.mean(sdr)), 2), hits, parts


def varying(dry, folders):
    # All comparisons use the same independent guitar sum, including
    # a negative control with each reference present only as side input.
    for label in ["Вокал", "Фортепиано", "Ударные", "Бас"]:
        path = next(folder/(label+".wav") for folder in folders
                    if (folder/(label+".wav")).exists())
        ref = decode(path)
        start = max(range(0, len(ref)-len(dry), len(dry)),
                    key=lambda i: np.sum(ref[i:i+len(dry)]**2))
        ref = ref[start:start+len(dry)]
        ref = ref*(.6/np.max(abs(ref)))
        t = np.arange(len(ref))/RATE
        bleed = (.13+.08*np.sin(t*5))[:, None].astype('f')*(ref+.4*np.roll(ref, 1, axis=0))
        y = clean(dry+bleed, [(label, ref)])
        error = np.linalg.norm(y-dry)/np.linalg.norm(bleed)
        control = clean(dry, [(label, ref)])
        print(label, "error change dB", round(float(20*np.log10(error)), 2),
              "control change", round(float(np.linalg.norm(control-dry)/np.linalg.norm(dry)), 6))


def release_check(dry, impulse):
    """Measure tails after muting while a second, dry string continues."""
    time = np.arange(len(dry))/RATE
    phase = time % 1
    muted = dry*np.clip((.68-phase)*150, 0, 1).astype("f")[:, None]
    n = len(dry)+len(impulse)
    room = np.fft.irfft(np.fft.rfft(muted.T, n)*np.fft.rfft(impulse.T, n), n).T
    wet = muted+room[:len(dry)].astype("f")
    tail = (phase > .72) & (phase < .89)
    sustained = np.sin(2*np.pi*391.995*time)
    for held in [False, True]:
        if held:
            muted[:, 0] += .018*sustained
            wet[:, 0] += .018*sustained
        y = polish(wet, {})
        ratio = np.linalg.norm((y-muted)[tail])/np.linalg.norm((wet-muted)[tail])
        print("Tail error change dB", round(float(20*np.log10(ratio)), 3))
        if held:
            tone = sustained[tail]
            print("Held amplitude ratio", round(float((tone@y[tail, 0])/(tone@wet[tail, 0])), 4))


def run(rows, voice, keys, folders=None):
    targets, attacks = [], []
    for row in rows:
        a = decode(Path(row["audio"]))[:RATE*12].mean(1)
        targets.append(a * (.22/abs(a).max()))
        notes = json.loads(Path(row["reference"]).read_text())["notes"]
        attacks.append(sorted(set(r[0] for r in notes if r[0] < len(a)/RATE)))
    a, b = targets
    dry = np.stack([a+.2*b, b+.2*a], 1)
    if folders:
        varying(dry, folders)
    lag = int(.14*RATE)
    echo = dry + .4*np.pad(dry[:-lag], ((lag, 0), (0, 0)))
    rng = np.random.default_rng(19)
    impulse = rng.normal(size=(18000, 2))*np.exp(-np.arange(18000)[:, None]/3500)
    impulse *= .45/np.linalg.norm(impulse, axis=0)
    release_check(dry, impulse)
    size = len(dry)+len(impulse)
    wet = dry + np.fft.irfft(np.fft.rfft(dry.T, size)*np.fft.rfft(impulse.T, size),
                             size).T[:len(dry)].astype("f")
    clip = np.tanh(dry*18)/6
    lib = library()
    print("Attacks", sum(map(len, attacks)))
    for name, x in [("dry", dry), ("echo", echo), ("room", wet), ("drive", clip),
                    ("voice", dry+.2*voice), ("keys", dry+.2*keys),
                    ("combined", echo+.2*voice)]:
        y = polish(clean(x, [("voice", voice), ("keys", keys)]), {})
        before = measure(lib, x, targets, attacks)
        after = measure(lib, y, targets, attacks) if y is not x else before
        if name == "dry":
            baseline = before
        # Also check the waveform against the clean split at each annotated
        # onset. Coincident vocal/echo peaks can match the timing test.
        damaged = 0
        for k, times in enumerate(attacks):
            for t in times:
                i = round(t*RATE)
                s = slice(i, i+round(.05*RATE))
                ref = baseline[3][k][s]
                level = float(ref @ ref)
                if level > 1e-8:
                    damaged += int(float(ref @ after[3][k][s]) < .8*level)
        print(name, before[:2], after[:2], len(before[2]), len(after[2]),
              "lost", len(before[2]-after[2]), "lost_clean_peaks",
              len(baseline[2]-after[2]), "attenuated", damaged, flush=True)


if __name__ == "__main__":
    rows = json.loads(Path(sys.argv[1]).read_text())
    folder = Path(sys.argv[2])
    voice = decode(folder/"Вокал.wav")[45*RATE:57*RATE]
    keys = decode(folder/"Фортепиано.wav")[170*RATE:182*RATE]
    run([rows[int(i)] for i in sys.argv[3:5]], voice, keys,
        [folder, Path(sys.argv[5])] if len(sys.argv) > 5 else None)
