#pragma once
#include <stddef.h>
#include <stdint.h>
#ifdef __cplusplus
extern "C" {
#endif
typedef struct Renderer Renderer;
Renderer *stems_new(void);
size_t stems_stride(void);
// mix: valid * 2 interleaved float samples, 44100 Hz.
// prediction: contiguous graph output [1,6,2,343980].
// output: [6,343980,2]. Write only the returned frame count per stem.
// Advance mix by stems_stride() until last. Zero pad final inference only.
size_t stems_render(Renderer *state, const float *mix, const float *prediction,
                    size_t valid, uint8_t last, float *output);
uint32_t stems_active(const Renderer *state);
void stems_free(Renderer *state);
#ifdef __cplusplus
}
#endif
