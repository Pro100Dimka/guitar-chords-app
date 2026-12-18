"""Direct guitar attack preview, no pitch decoding or musical grid."""
import numpy as np
from scipy.ndimage import maximum_filter1d, gaussian_filter1d, uniform_filter1d
from scipy.signal import find_peaks

def envelope(x):
    frames = np.lib.stride_tricks.sliding_window_view(
        np.pad(x, ((256,256),(0,0))),512,axis=0)[::64]
    w = np.hanning(512).astype('f')
    result = np.zeros((len(frames),2))
    for a in range(0,len(frames),1024):
        b = min(a+1024,len(frames))
        y = frames[max(0,a-12):b]
        z = np.fft.rfft(y*w,axis=2)[:,:,2:194]
        spec = np.abs(np.stack([z[:,0]+z[:,1],z[:,0]-z[:,1]],axis=1))
        if a == 0:
            spec=np.pad(spec,((12,0),(0,0),(0,0)))
        mag=np.log1p(spec*5)
        prev=maximum_filter1d(mag,3,axis=2)
        floor=np.maximum(prev[6:-6],prev[:-12])
        rise=np.maximum(0,mag[12:]-floor)
        result[a:b]=np.linalg.norm(rise,axis=2)
    smooth=gaussian_filter1d(result,1.8,axis=0)
    rel=np.maximum(0,smooth-uniform_filter1d(smooth,51,axis=0))
    local=uniform_filter1d(maximum_filter1d(rel,91,axis=0),650,axis=0)
    return rel/(local+.22*np.quantile(rel,.98,axis=0)+1e-7)

def hits(x,activation):
    levels=envelope(x)
    # One attack time shared by the centre and sides of the stereo image.
    # A strong isolated change in one channel is also valid.
    contrast=.65*levels.max(axis=1)+.35*levels.min(axis=1)
    stroke=activation[:,:2].max(axis=1)
    nearest=np.interp(np.arange(len(levels))*.4,np.arange(len(stroke)),
                      maximum_filter1d(stroke,9))
    score=contrast*(1+.7*nearest)
    # Detect consecutive re-attacks by how far the transient has fallen
    # between peaks, irrespective of how loud the sustained chord still is.
    peaks=find_peaks(score,height=.45,prominence=.3,distance=18)[0]
    # A softer stereo re-attack may be obscured by a sustaining chord.
    # Require a sharp local maximum in both perspectives and a comparable
    # gap on each side. Don't recursively fill subdivisions.
    times = list(peaks)
    common = levels.min(axis=1)
    weak = find_peaks(common, prominence=.25, distance=18)[0]
    for j in weak:
        idx = peaks.searchsorted(j)
        if not 0 < idx < len(peaks):
            continue
        left, right = j-peaks[idx-1], peaks[idx]-j
        if min(left,right) >= 18 and max(left,right) <= 1.5*min(left,right):
            times.append(j)
    candidates=find_peaks(stroke,height=.4,distance=9)[0]
    for k in candidates:
        j=round(k*2.5)
        if any(abs(j-p)<20 for p in times):
            continue
        lo=max(0,j-10)
        best=lo+np.argmax(contrast[lo:j+11])
        if contrast[best]>=.20 and all(abs(best-p)>=18 for p in times):
            times.append(best)
    return [(int(j)*.004, float(min(1.,.35+.5*score[j]))) for j in sorted(times)]


if __name__ == '__main__':
    import argparse
    from pathlib import Path
    import sys
    import torch
    import strum_detector
    from guitar_taps import render
    sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'stems'))
    from observations import pcm

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source', type=Path)
    parser.add_argument('destination', type=Path)
    args = parser.parse_args()
    mono, stereo = pcm(args.source, keep_stereo=True)
    detector = strum_detector.detector(Path.home()/'.cache/freetune-stems/pc-ensemble-v1/strum.ckpt',
                                       'cuda' if torch.cuda.is_available() else 'cpu', chords=False)
    render(args.source, args.destination, events=hits(stereo, detector(mono)))
