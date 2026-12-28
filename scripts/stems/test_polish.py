"""Stereo cleanup checks. No note recognition or score input."""
import numpy as np
from polish import HOP, _guard, polish, rattle_loss
from cleanup import _probes, clean, spectral_copy, flux, overlap_frames, inverse_fft, windowed_fft
from reflections import ringing

rate = 44100
rng = np.random.default_rng(34)


def check_overlap():
    random = np.random.default_rng(580)
    for dtype in ('f', 'd'):
        frames = random.normal(size=(11, 2, 32)).astype(dtype).transpose(0, 2, 1)
        for offset in (-24, 0, 16):
            for length in (1, 7, 8, 9, 79, 80, 87, 113, 144):
                for subtract in (False, True):
                    expected = random.normal(size=(length, 2)).astype('f')
                    result = expected.copy()
                    for i, frame in enumerate(frames):
                        start = offset+i*8
                        left, right = max(0, start), min(length, start+32)
                        if left < right:
                            part = frame[left-start:right-start]
                            if subtract:
                                expected[left:right] -= part
                            else:
                                expected[left:right] += part
                    overlap_frames(result, frames, offset, 8, subtract=subtract)
                    assert expected.tobytes() == result.tobytes()


check_overlap()


def check_cleanup_blocks():
    random = np.random.default_rng(108)
    source = random.uniform(-.4, .4, (33*22050+4096, 2)).astype('f')
    result = source + random.uniform(-.1, .1, source.shape).astype('f')
    result[128*HOP-1, 1] = -1
    result[128*HOP, 0] = 1
    expected = _probes(result-source)
    actual = _probes(result, source)
    for a, b in zip(actual, expected, strict=True):
        np.testing.assert_array_equal(a, b)
    for n in (128*HOP-1, 128*HOP, 128*HOP+1, 259*HOP+7):
        bursts = np.arange((n+HOP-1)//HOP) % 3 == 0
        gains, changes = _guard(result[:n], source[:n], bursts)
        def energy(x):
            return np.array([np.sum(x[i:min(i+HOP, n)]**2) for i in range(0, n, HOP)])

        limit = .0225*energy(source)
        limit[bursts] *= 9
        np.testing.assert_array_equal(changes, energy(result[:n]-source[:n]))
        expected = np.minimum(1, np.sqrt((limit+1e-14)/(changes+1e-14)))
        if n >= 128*HOP:
            expected[127:129] = 0
        np.testing.assert_array_equal(gains, expected)


check_cleanup_blocks()
# Evaluation downmixes separated WAVs to one channel. Mono must have
# exactly the same clock as stereo, including across internal blocks.
probe = np.zeros((260*1024+13, 1), dtype="f")
probe[[24*1024+512, 128*1024+512, 251*1024+512]] = .2
mono = flux(probe)
np.testing.assert_array_equal(mono, flux(np.repeat(probe, 2, axis=1)))
np.testing.assert_array_equal(np.flatnonzero(mono)+1, [24, 128, 251])
t = np.arange(rate*6)/rate
dry = np.zeros((len(t), 2), 'f')
for j in range(12):
    a = t[:rate//2]
    level = .12 if j % 2 else .003
    pluck = level*np.exp(-a*7)*np.sin(2*np.pi*(147+17*j)*a)
    dry[j*len(a):(j+1)*len(a)] = pluck[:, None]*np.array([1., .4])

dirty = dry.copy()
dirty[rate:rate+1] += .5
noise = rng.standard_normal(320).astype("f")*.05
dirty[rate//2:rate//2+len(noise)] += noise[:, None]
start = int(2.26*rate)
s = slice(start, start+2500)
a = t[:2500]
dirty[s] += (.025*np.sin(2*np.pi*(3000*a+31000*a*a))*np.hanning(len(a)))[:, None]
report = {}
out = polish(dirty, report)
assert out.shape == dry.shape
assert report["mechanical"]["clicks"] == 1
assert abs(out[rate, 0]-dry[rate, 0]) < .002
for section in [slice(rate//2, rate//2+len(noise)), s]:
    ratio = np.linalg.norm(out[section]-dry[section])/np.linalg.norm(dirty[section]-dry[section])
    print('Noise change dB', round(float(20*np.log10(ratio)), 2))
    assert ratio < 1
for j in range(0, 12, 2):
    s = slice(j*rate//2, j*rate//2+2205)
    projection = np.sum(out[s]*dry[s])/np.sum(dry[s]**2)
    assert .95 < projection < 1.05, projection
assert np.max(abs(out[-rate:, 1]-.4*out[-rate:, 0])) < 1e-6
# A short copied passage surrounded by an otherwise unrelated reference.
ref = rng.normal(0, .08, dry.shape).astype("f")
dirty = dry.copy()
dirty[rate:3*rate] += .16*ref[rate:3*rate]
for label in ["Вокал", "Бас", "Ударные", "Фортепиано"]:
    report = {}
    fixed = clean(dirty, [(label, ref)], report=report)
    assert report[label]["local_removed"]
    assert np.linalg.norm(fixed-dry) < .6*np.linalg.norm(dirty-dry)
    assert np.array_equal(fixed[3*rate:], dry[3*rate:])

# A spectrally colored, time-varying copy will not have a single
# subtraction coefficient. Check both the positive and negative control.
bands = np.fft.rfft(ref, axis=0)
bands[np.fft.rfftfreq(len(ref), 1/rate) > 8000] = 0
ref = np.fft.irfft(bands, axis=0)
modulated = (.13+.08*np.sin(t*5))[:, None].astype("f")*(ref+.4*np.roll(ref, 1, axis=0))
report = {}
fixed = clean(dry+modulated, [("Ударные", ref)], report=report)
assert report["Ударные"]["spectral_removed"]
assert np.linalg.norm(fixed-dry) < .65*np.linalg.norm(modulated)
assert np.array_equal(clean(dry, [("Ударные", ref)]), dry)

# A single sustained tone appearing in both channels must not trigger
# the multi-band reference suppressor on its own.
tone = np.repeat(np.sin(2*np.pi*440*t)[:, None], 2, axis=1).astype("f")
shared = .2*tone
assert spectral_copy(shared, tone, {}) is shared
assert spectral_copy(shared, tone, {}, vocal=True) is shared

# A moving partial and a delayed stack of partials with varying gain.
# Measure the error against the original, including the quiet plucks.
phase = 2*np.pi*np.cumsum(265+45*np.sin(4*t)+5*np.sin(33*t))/rate
moving = np.sin(phase)[:, None]*np.array([.2, .17])
voice = sum(np.sin(k*phase)/np.sqrt(k) for k in range(1, 10))
voice = (voice*(.06+.04*np.cos(7*t)))[:, None]*np.array([1., .85])
for signal, lag, scale, limit in [
        (moving, 9, .12, .95), (voice, -13, .12+.07*np.sin(6*t[:, None]), .65),
        (voice, 0, -.12, .65), (voice, -23, -.12-.07*np.sin(6*t[:, None]), .65),
        (voice, 25, .12+.07*np.sin(6*t[:, None]), .65)]:
    reference = signal.astype('f')
    leak = (np.roll(reference, lag, axis=0)*scale).astype('f')
    fixed = spectral_copy(dry+leak, reference, {}, vocal=True)
    assert np.linalg.norm(fixed-dry) < limit*np.linalg.norm(leak)
    assert np.array_equal(spectral_copy(dry, reference, {}, vocal=True), dry)

# Isolated friction between plucks should be attenuated more than
# the broadband pick sound of a newly sustained note.
friction = np.zeros_like(dry)
random = np.random.default_rng(335)
for j in range(11):
    i = j*rate//2+17000
    friction[i:i+500] = random.normal(0, .018, (500, 1))*np.hanning(500)[:, None]
fixed = polish(dry+friction, {})
assert np.linalg.norm(fixed-dry) < .7*np.linalg.norm(friction)
onsets = np.roll(friction, rate//2-17000, axis=0)
picked_noise = polish(dry+onsets, {})
assert np.linalg.norm(picked_noise-dry) > np.linalg.norm(fixed-dry)
for i in range(rate//2, len(t), rate//2):
    section = slice(i, i+2205)
    # The friction is common to both channels. Their difference isolates
    # the pitched attack, including the quiet notes under the burst.
    expected = dry[section, 0]-dry[section, 1]
    actual = picked_noise[section, 0]-picked_noise[section, 1]
    assert .97 < (actual @ expected)/(expected @ expected) < 1.03

# A quiet pluck over a sustained, differently panned string.
held = (.2*np.exp(-.15*t)*np.sin(2*np.pi*196*t))[:, None]*[1., .5]
picked = (.05*np.exp(-8*(t % .47))*np.sin(2*np.pi*370*t))[:, None]*[.2, 1.]
chord = (held+picked).astype("f")
out = polish(clean(chord, []), {})
assert np.linalg.norm(out-chord) < .01*np.linalg.norm(chord)
for k in range(10):
    start = round(.47*k*rate)
    s = slice(start, start+2205)
    assert np.sum((out[s]-held[s])*picked[s]) > .94*np.sum(picked[s]**2)


def check_rattle():
    random = np.random.default_rng(1729)
    a = np.arange(rate//2)/rate
    guitar = np.zeros((16*len(a), 2), 'f')
    ring, scrape, quiet = (np.zeros_like(guitar) for _ in range(3))
    for j in range(16):
        section = slice(j*len(a), (j+1)*len(a))
        root = random.uniform(85, 170)
        # A staggered three-string stroke with independently decaying partials.
        for string, ratio in enumerate((1, 1.5, 2.5)):
            u = np.maximum(a-.014*string, 0)
            note = sum(np.sin(2*np.pi*root*ratio*k*u)/k for k in range(1, 13))
            guitar[section] += (note*np.exp(-3*u))[:, None]*[.04, .016]
        u = np.maximum(0, a-random.uniform(.15, .29))
        metal = sum(np.sin(2*np.pi*f*u) for f in random.uniform(3300, 9900, 5))
        ring[section] = (metal*np.exp(-50*u))[:, None]*.003
        bins = np.fft.rfft(random.normal(size=len(a)))
        frequencies = np.fft.rfftfreq(len(a), 1/rate)
        bins[(frequencies < 3600) | (frequencies > 8200)] = 0
        rub = np.fft.irfft(bins)*np.exp(-39*u)*(u > 0)
        scrape[section] = rub[:, None]*.009
        pitch = random.uniform(470, 830)
        soft = sum(np.sin(2*np.pi*pitch*k*u)/k for k in range(1, 13))
        quiet[section] = (soft*np.exp(-6*u))[:, None]*[.0004, .002]
    for extra in (ring, scrape):
        fixed = polish(guitar+extra, {})
        error = np.linalg.norm(fixed-guitar)/np.linalg.norm(extra)
        assert error < .7, error
        # Common-mode interference cancels. Subtract the known held
        # strings and measure each quiet pluck independently.
        out = polish(guitar+extra+quiet, {})-guitar
        expected = quiet[:, 1]-quiet[:, 0]
        actual = out[:, 1]-out[:, 0]
        for i in range(0, len(actual), len(a)):
            s = slice(i, i+len(a))
            projection = (actual[s] @ expected[s])/(expected[s] @ expected[s])
            assert .97 < projection < 1.03, projection


check_rattle()

# Equal spacing supports a harmonic series even if the root is masked.
# A single ringing partial and a continuous high tone must also survive.
power = np.zeros((13, 1025), 'f')
power[:, 7] = 10
power[6, [173, 202, 231, 260]] = 1
assert not rattle_loss(power).any()
power[6, 145:] = 0
power[6, 180] = 1
power[:, [225, 320, 402]] = 1
assert not rattle_loss(power).any()

# Feed-forward and feedback delays need different inverse filters.
direct = dry + .001*ref
for lag, feedback in [(6174, False), (6174, True), (15876, True)]:
    delayed = direct.copy()
    for i in range(lag, len(direct), lag):
        end = min(i+lag, len(direct))
        src = delayed if feedback else direct
        delayed[i:end] += .38*src[i-lag:end-lag]
    report = {}
    result = clean(delayed, [], report=report)
    assert report["delay"]["removed"]
    assert report["delay"]["feedback"] == feedback
    assert np.linalg.norm(result-direct) < .1*np.linalg.norm(delayed-direct)

# The packed transforms must preserve adjacent channel order and partial
# batches including the final frame in the recording.
check_rng = np.random.default_rng(451)
for size, count in [(2048, 1), (4096, 17), (8192, 9)]:
    step = size//4
    x = check_rng.standard_normal((size+(count-1)*step, 2), dtype='f')
    frames = np.lib.stride_tricks.sliding_window_view(x, size, axis=0)[::step]
    window = np.hanning(size).astype('f')
    expected = np.fft.rfft(frames*window, axis=-1)
    actual = windowed_fft(frames, window)
    np.testing.assert_array_equal(actual, expected)
    np.testing.assert_array_equal(inverse_fft(actual), np.fft.irfft(expected, axis=-1))

# Compare both sustained runs to a direct sliding-window evaluation.
# Interruptions split a stable note into runs containing 8, 9, 12 or 13
# stable increments, testing the exact duration and off-by-one boundaries.
v = np.zeros((5, 54, 2), dtype='complex64')
for row, length in enumerate([8, 9, 12, 13, 25]):
    v[row, 3:5+length] = [1, .45j]
    v[row, -17:] = [.5, .25]
power = (abs(v)**2).sum(2)
stable = np.zeros_like(power, dtype=bool)
stable[:, 1:-1] = (power[:, :-2] > 0) & (power[:, 1:-1] > 0) & (power[:, 2:] > 0)
expected = np.zeros_like(stable)
expected[:, 12:] = np.lib.stride_tricks.sliding_window_view(stable, 13, axis=1).all(-1)
expected[:, 4:-4] |= np.lib.stride_tricks.sliding_window_view(stable, 9, axis=1).all(-1)
np.testing.assert_array_equal(ringing(v, power), expected)

# Include initial left padding, partial final blocks and non-contiguous
# frequency masks as used when several guitars have been detected.
import guitar_parts as gp
audio = check_rng.standard_normal((gp.HOP*65+7, 2), dtype='f')
for offset, z in gp.spectra(audio):
    stop = offset + (len(z)-1)*gp.HOP + gp.SIZE
    samples = np.pad(audio[max(0, offset):stop], ((max(0, -offset), max(0, stop-len(audio))), (0, 0)))
    windows = np.lib.stride_tricks.sliding_window_view(samples, gp.SIZE, axis=0)[::gp.HOP]
    reference = np.fft.rfft(windows*gp.WINDOW, axis=-1).transpose(0, 2, 1).astype('complex64')
    np.testing.assert_array_equal(z, reference)
    masks = check_rng.random((*z.shape[:2], 2), dtype='f')[:, :, 1]
    output = gp.synthesize(z, masks)
    frames = np.fft.irfft(reference*masks[:, :, None], axis=1)*gp.WINDOW[None, :, None]
    expected = np.zeros_like(output)
    for j, frame in enumerate(frames):
        expected[j*gp.HOP:j*gp.HOP+gp.SIZE] += frame
    np.testing.assert_array_equal(output, expected)
print("OK")
