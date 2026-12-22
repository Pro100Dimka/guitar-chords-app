# Desktop vocal comparison

Use a fresh Python process for each recording. These adapters are separate
from Direct's default CTC-CE engine. Neither model is shipped to devices or Modal.

```powershell
$python = '..\karaoke_new_version\python\.venv\Scripts\python.exe'
& $python scripts/recognition-benchmark/vocal_alternatives.py cft17 vocal.wav build/cft.json
& $python scripts/recognition-benchmark/vocal_alternatives.py sheetsage2 mix.wav build/sage.json
```

Output rows contain the original start and end in seconds and MIDI pitch.
The CFT decoder groups its output by pitch. Sort by start only for display or
score export. Do not remove overlaps, retune notes or infer missing syllables.
SheetSage2 also accepts a directory containing only synchronized WAV stems
from one separation. All WAVs there are summed once, including the vocal.

## Local dependencies

Paths below are relative to the repository's ignored `.local-models` directory.
Keep each upstream module intact. Use the desktop Python with PyTorch,
torchaudio, NumPy, librosa, soundfile, PyYAML, SciPy and tqdm.

* `cft17/` contains the top-level Python modules and config.yaml from
  [CFT v17](https://github.com/yinlin1211/cft_0510/tree/6881a60d79880e6ffe27aa8c75a891804ef81b9c)
  and its epoch 174 checkpoint copied from run/20260509_212421_COn/checkpoints/.
  The published inference script takes cached 50 ms CQT frames. Place the
  same author's [CQT preprocessing script](https://github.com/yinlin1211/sheetsage2mirst_0424/blob/a3d0744bc6aa7a8c5d4628168427e60f33266502/training/precompute_cqt_sheetsage.py)
  beside it. The sample rate, G1 lower bound, hop and frequency bins match
  the CFT configuration. The original training cache was not available for
  bitwise comparison. Use the author's recommended v17 thresholds for all files.
  Install matplotlib with dependencies into `cft-deps/` if missing.
* `SheetSage2/` contains the top-level files from
  [SheetSage2](https://huggingface.co/m-a-p/SheetSage2/tree/fc5537d158e6045d5f45b3410c831fce638ca4c1).
  `MERT-v2-FullSong/` contains the [pinned parent](https://huggingface.co/m-a-p/MERT-v2-FullSong/tree/ef3b0e441d17b9f6ecd3b031d8d6d2d8f25fc683)
  config, Python modules and model.safetensors. SheetSage2 verifies the
  parent hashes before loading. Use transformers 4.45.2, tokenizers 0.20.3,
  huggingface-hub 0.36.0, pretty_midi 0.2.10, mido 1.3.3, setuptools 78.1.1
  and mir_eval 0.8.2 in `sage-deps/` or `sage-extra/`. Inference uses
  the upstream Rock Corpus vocal prompts, paper preset and CPU float32.

SheetSage2 weights are CC BY-NC 4.0. CFT redistribution rights are unconfirmed.
Keep the code and checkpoints local to the evaluation environment.
