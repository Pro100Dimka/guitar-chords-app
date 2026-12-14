# Beat This! small0

MIT weights by Foscarin, Schlüter and Widmer / JKU Linz. See LICENSE and
provenance.json for the pinned ONNX and NNEF checksums and frontend parameters.
GuitarSet overlaps the upstream training data and is a regression corpus here,
not independent validation of these weights.

The model supplies full-mix beat/downbeat logits. It never reads a reference
score, filename, expected tempo, tuning or arrangement. The native decoder
compares pulse octaves and repeating accent profiles; ambiguous evidence keeps
the existing clock. Compound meters continue to use the existing detector.

Reproduce the conversion with `scripts/beat-model-converter`. Tract 0.23.9
recognizes exact GELU during decluttering but cannot serialize that fused op.
The converter expands it back to the mathematically identical Erf expression
before NNEF serialization. No weights are changed. Runtime NNEF optimization
recovers the fused operation. CPU logit parity against the original ONNX was
checked on a complete 1500-frame input (maximum absolute error 0.000032).
