"""Stereo cleanup checks. No note recognition or score input."""
import numpy as np
from polish import polish
from cleanup import clean, spectral_copy, flux, overlap_frames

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
print("OK")
