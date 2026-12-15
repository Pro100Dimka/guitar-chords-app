"""Stereo cleanup checks. No note recognition or score input."""
import numpy as np
from polish import polish
from cleanup import clean

rate = 44100
rng = np.random.default_rng(34)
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
print("OK")
