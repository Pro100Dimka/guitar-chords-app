"""Generate the small on-device mask estimator. No songs or annotations used.

OPENBLAS_NUM_THREADS=1 OMP_NUM_THREADS=1 python train_masks.py > masks.txt
Python 3, numpy 2.3.5, scipy 1.17, sklearn 1.8. Parameter order is tested in
Rust. Keep this generator independent from all benchmark signal generators.
"""
import numpy as np
from scipy.signal import lfilter

rng = np.random.default_rng(7139)
rate = 16000
size = 1024
hop = 256
u = rng.uniform


def scene():
    audio = np.zeros((6, rate * 3))
    for role, (bottom, top, voices) in enumerate(
        [(44, 81, 1), (28, 72, 2), (26, 46, 1), (38, 85, 5), (36, 91, 4), (42, 86, 2)]
    ):
        if u() > [0.75, 0.72, 0.8, 0.97, 0.48, 0.4][role]:
            continue
        loud = u(0.22, 1.0)
        for _ in range(rng.integers(1, voices + 1)):
            at = rng.integers(rate // 3)
            while at < audio.shape[1]:
                f = 440 * 2 ** ((u(bottom, top) - 69) / 12)
                dur = u(0.11, 1.25)
                t = np.arange(min(audio.shape[1]-at, int(dur*rate))) / rate
                noise = rng.normal(size=len(t))
                if role == 1:
                    z = (noise - u(-0.6, 1.0)*np.roll(noise,1)) * u(0.1, 0.9)
                    if u() < 0.56:
                        z += np.sin(2*np.pi*(u(45,205)*t - u(0.6,6)*np.exp(-t*110)))
                    z *= np.exp(-t*u(10,65))
                else:
                    voice = role == 0
                    legato = role in [0,5]
                    vib = u(0.007,0.049) if voice else u(0,0.021) if legato else u(0,0.005)
                    drift = u(-0.12,0.1) if voice else u(-0.008,0.012)
                    freq = f*(1 + drift*np.exp(-22*t) + vib*np.sin(2*np.pi*t*u(4,8)))
                    phase = np.cumsum(freq) * (2*np.pi/rate)
                    slope = u(0.5, 1.65)
                    z = np.zeros_like(t)
                    inharm = u(0.00004,0.0007) if role == 4 else u(0,0.00003)
                    formants = [u(300,950),u(1000,2300),u(2400,3500)]
                    for n in range(1, min(20, int(7800/f))+1):
                        amp = u(0.42, 1.0) * n**(-slope)
                        if voice:
                            amp *= 0.32 + sum(2.8*np.exp(-((n*f-c)/170)**2) for c in formants)
                        z += amp*np.sin(n*phase*(1+inharm*n*n)**0.5 + u(-3,3))*np.exp(-t*n*(0.005 if legato else u(0,1.2)))
                    if role == 3:
                        if u() < 0.4:
                            z = np.tanh(z*u(1,6))
                        z += noise*u(0.02,0.3)*np.exp(-t*110)
                    if voice:
                        z += noise * u(0.005,0.05)
                    z *= np.minimum(1, t/u(0.025,0.18) if legato else t/u(0.0005,0.012))
                    z *= np.exp(-t*(u(0.1,1.5) if legato else u(0.8,6)))
                z *= np.clip((dur-t)*65,0,1)
                audio[role,at:at+len(t)] += loud*z
                at += int((dur+u(0.0,0.13))*rate)
    # Room reflections, stereo positions and microphone coloration.
    for row in audio:
        delay = rng.integers(50,1200)
        row[delay:] += u(0,0.28)*row[:-delay]
        row[:] = lfilter([1],[1,u(-0.6,0.4)],row)
    pan = u(-0.9,0.9,(6,1))
    pan[:3] *= u(0.0,0.27)
    if u() < 0.5:
        pan.fill(0)
    return audio,pan


def rows():
    audio,pan = scene()
    frames = np.lib.stride_tricks.sliding_window_view(audio,size,axis=1)[:,::hop]
    spectrum = np.fft.rfft(frames*np.hanning(size+1)[:-1])
    a = abs(spectrum.sum(0))
    side = abs((spectrum*pan[:,:,None]).sum(0))
    p = a[8:-8]**1.15
    ids = rng.choice(p.size, 2500, p=p.ravel()/p.sum())
    i,k = np.unravel_index(ids,p.shape)
    i += 8
    peak = a.max(1)[i]
    level = a[i,k] + peak*1e-4 + 1e-10
    def ratio(x):
        return np.clip(np.log((x+peak*1e-4+1e-10)/level),-5,5)*0.4
    def mag(delta):
        return a[i,np.clip(k+delta,0,size//2)]
    x = [np.log2(1+k)*0.35, np.minimum(k,12)/6, np.minimum(k,50)/25,
         ratio(peak), np.minimum(side[i,k]/level,1.2)*2,
         np.minimum(side.max(1)[i]/(peak+1e-10),1.2)*2]
    for d in [2,5,12]:
        x.append(ratio((mag(d)+mag(-d))*0.5))
    for d in [-8,-3,-1,1,3,8]:
        x.append(ratio(a[i+d,k]))
    for b in [k//2,k//3,k*2,k*3]:
        x.append(ratio(np.maximum.reduce([a[i,np.minimum(b+j,size//2)] for j in [0,1]])))
    for lo,hi in [(1,5),(5,16),(16,60),(60,150),(150,512)]:
        x.append(ratio(a[:,lo:hi].max(1)[i]))
    return np.stack(x,axis=1).astype('f'),abs(spectrum[:,i,k]).argmax(0)


if __name__ == '__main__':
    from sklearn.neural_network import MLPClassifier
    x,y = map(np.concatenate,zip(*(rows() for _ in range(216))))
    net = MLPClassifier(hidden_layer_sizes=(24,12), batch_size=512, max_iter=24,
                        learning_rate_init=0.004,random_state=41)
    net.fit(x[:-40000],y[:-40000])
    import sys
    print("Synthetic dominant-bin accuracy",net.score(x[-40000:],y[-40000:]),file=sys.stderr)
    for weight,bias in zip(net.coefs_,net.intercepts_):
        for row in np.column_stack((weight.T,bias)):
            print(' '.join(f'{v:.7g}' for v in row))
