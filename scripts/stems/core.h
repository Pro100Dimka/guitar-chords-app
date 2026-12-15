#pragma once
#include <stddef.h>
#include <stdint.h>
#ifdef __cplusplus
extern "C" {
#endif
typedef struct Renderer Renderer;
Renderer *stems_new(void);
size_t stems_stride(void);
int32_t stems_capacity(int32_t mode, int32_t cores, int32_t spare_mib, int32_t pressure);
size_t stems_resample_16k(const float *input, size_t frames, const float *bank,
                          float *output, size_t count);
// mix: valid * 2 interleaved float samples, 44100 Hz.
// prediction: contiguous graph output [1,6,2,343980].
// output: [6,343980,2]. Write only the returned frame count per stem.
// Advance mix by stems_stride() until last. Zero pad final inference only.
size_t stems_render(Renderer *state, const float *mix, const float *prediction,
                    size_t valid, uint8_t last, float *output);
uint32_t stems_active(const Renderer *state);
void stems_free(Renderer *state);
// Add [2,2049,340] complex planes to a 343980-sample waveform channel.
void stems_add_spectrum(const float *input, float *output);
// Periodic step 1024, symmetric Hann 4096, unscaled forward FFT.
// Input [frames,2049,2,2] complex stereo packed as real/imaginary.
void *guitars_new(void);
void guitars_scan(void *state, const float *input, size_t frames);
size_t guitars_count(void *state);
// After count > 1, read count pan values and optionally supply bounded
// [count,2,8] relative band weights (sustain, attack) before rendering.
void guitars_axes(void *state, float *out);
void guitars_profiles(void *state, const float *data);
// Output [frames,2049,count], only when count > 1. Process in order
// starting at frame zero. guitars_count resets the mask history.
void guitars_masks(void *state, const float *input, size_t frames, float *out);
void guitars_free(void *state);
#ifdef __cplusplus
}
#endif
