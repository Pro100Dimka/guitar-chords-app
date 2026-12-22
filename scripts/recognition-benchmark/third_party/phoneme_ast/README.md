Vendored from [Sangeon Yong's ICASSP 2023 implementation](https://github.com/seyong92/phoneme-informed-note-level-singing-transcription/tree/b2fcd9ea0f7898a8989c7e65781052d1ffc81094).
The MIT license and the seven upstream Python files are unchanged.

FreeTune Direct passes mono PCM to `phoneme_notes.transcribe` instead of
round-tripping through WAV and MIDI. It uses the original TranscriptionModel,
feature extraction and FramewiseDecoder with the published checkpoint
at `.local-models/phoneme.pt`. The checkpoint is verified before loading.
Install torchaudio matching the installed PyTorch build. The desktop launcher
sets `FREETUNE_PHONEME_AST=1`. The legacy decoder remains available to other callers.
