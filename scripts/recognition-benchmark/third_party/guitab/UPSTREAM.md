# Guitab in the desktop recognizer

[Daniele Morotti, Guitab](https://github.com/DanieleMorotti/guitab/tree/b2537dcd1ad68fa2c1cde35496a353b0a33081d6).
The 24 Python files from guitab/, LICENSE and requirements.txt are verbatim.
The MIT license covers the source. The [E25 weights](https://huggingface.co/danmor/guitab/tree/883d88c9f134ca8a0db3659fc26656fd027407eb)
are CC BY-NC-SA 4.0, for noncommercial use only. Beat This! is MIT.
No weights are bundled with the app. Do not ship E25 in a commercial product
without separate permission.

The Windows desktop launcher uses the existing Torch environment. In addition
to its audio, safetensors, huggingface_hub and ONNX dependencies, install:

```powershell
& ..\karaoke_new_version\python\.venv\Scripts\python.exe -m pip install --target "$HOME\.cache\freetune-stems\guitab-b2537dcd" --no-deps pyguitarpro==0.9.3 https://codeload.github.com/CPJKU/beat_this/zip/b95c8ab0c58c2d9fcfd40508ae8dffbc05ac4f5c
```

direct_guitab.py uses the pinned Hugging Face snapshot, cached on first run.
Guitab targets single guitar recordings. FreeTune separates the song and
provides two mono 44.1 kHz estimates. Each uses transcribe_file with the
checkpoint defaults, standard tuning, no capo, model fingering and the default
sixteenth grid. The shared detect_beats input is the song mix without a
single guitar onset prior. The band shares the bar clock. notes_to_tokens
and gp5.parse_measures supply the tab. FreeTune restores leading silent
measures and converts GP ties and ticks to MusicXML without a second
guitar transcription or quantization pass. The GP5 file writer is unused.
Every nonempty estimate becomes a track. Separation leakage can yield
spurious lead notes. Guitab does not classify lead independence or export
bends and palm mutes. Modal retains its own callback pipeline.
