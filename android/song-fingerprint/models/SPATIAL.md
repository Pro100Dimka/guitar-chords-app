# Spatial mask estimator

FreeTune offline stereo model. Architecture 32 → 32 ReLU → 16 ReLU → 6 softmax, 1686 scalar parameters, final column in each row is bias. Targets are ideal source power fractions of the two-channel field (voice, percussion, bass, guitar, keys, residual). These are mask estimates, not calibrated probabilities of individual notes. The model has no input for song, time on the song timeline, reference notes, style, tempo or identity.

Training combines newly synthesized multitracks with 80 microphone signals from the existing GuitarSet **train** split (every third training take in manifest order) and the final 50 sorted audio entries of vocadito. Transformations include excerpting, resampling to 16 kHz, mixing, panning, reflections, gain normalization and power spectra. No original recordings are distributed here. The training process does not access the comparison vocals or any test guitar. Some development guitar takes overlap the training pool.

* Q. Xi, R. Bittner, J. Pauwels, X. Ye, J. P. Bello. [GuitarSet](https://zenodo.org/records/3371780), 2018.
* R. Bittner, K. Pasalo, J. J. Bosch, G. Meseguer Brocal, D. Rubinstein. [vocadito](https://zenodo.org/records/5578807), 2021.
* Both datasets are [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Retain these credits with the weights.

From the benchmark directory, run with Python 3.12, numpy 2.3.5, scipy 1.17 and FFmpeg. Set OPENBLAS_NUM_THREADS=1 and OMP_NUM_THREADS=1. Run train_spatial.py GSET_PCM_DIR VOCADITO_ZIP > spatial-masks.txt. The random seed controls scene generation. Floating point and decoder differences can change learned coefficients. The final 24 scenes measure dominant-bin classification within this generator, not transcription accuracy or unseen-performer generalization.

The second training pass adds mono folds and singers away from centre (480 scenes in total). A further 625-parameter voice classifier observes spectral peaks, concentration and flux of the actual lateral field, independently of the stereo prior. Run train_lateral.py with the same two arguments to produce lateral-voice.txt. The final six development clips per class were left out of this classifier's optimizer. Their frame recalls were 93.01% for guitar and 88.51% for voice. This diagnostic uses individual dry clips. It does not establish classification accuracy for a stereo mix, nor are these independent of the six-output training pool.
