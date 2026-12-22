# Direct desktop vocals

FreeTune-Direct-Vocals.cmd selects CTC-CE by Jun-You Wang and Jyh-Shing Roger Jang
([official implementation](https://github.com/york135/CTC_CE_for_AST/tree/320a89537b35559801cc58f9732b3ff9354506b2)).
Run `python scripts/recognition-benchmark/install_ctc_ce.py` from the repository
with the desktop interpreter to restore the four inference sources, model
ctc_ce#3_98 and its matching inference YAML under `.local-models/ctc-ce`.
The installer verifies file hashes and omits one unused h5py import.
Upstream redistribution and commercial rights have not been established.
The files are local dependencies and are not packaged for mobile or Modal.

The adapter supplies the HTDemucs vocal and the decoded original mix at
44.1 kHz to the authors' six-channel CQT extractor. This replaces the Spleeter
input stage. The network, class and octave prediction, onset and release
thresholds, frame decoding and pitch voting come from the upstream package.
The model estimates one lead melody. It cannot separate multiple choir voices.
Only the resulting intervals enter the FreeTune score grid and fretboard.
