#ifndef FREETUNE_DRUM_MIX_H
#define FREETUNE_DRUM_MIX_H

#include "InstrumentPCM.h"
#include <limits.h>
#include <math.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>

typedef struct {
    const int16_t *pcm;
    int count;
    int rate;
} FTDrumSample;

typedef struct {
    int sample;
    int start;
    int close; // Frames from the hit to the closed hat, or -1.
    double gain;
} FTDrumHit;

// Matches the native loop path of renderYamahaGroove. Input positions have
// already been rounded against the total loop length, not the beat duration.
static bool FTDrumMix(const FTDrumSample *samples, int sampleCount,
                      const FTDrumHit *hits, int hitCount, int frames, int rate,
                      int16_t *output, bool (*cancel)(void *), void *context) {
#if defined(__clang__)
#pragma clang fp contract(off)
#pragma clang fp reassociate(off)
#endif
    if (!samples || sampleCount <= 0 || hitCount < 0 || (hitCount && !hits) ||
        frames <= 0 || rate <= 0 || !output || (cancel && cancel(context))) return false;

    typedef struct { int count; float *converted; } Source;
    enum { block = 16384 };
    const int fade = (int)round(rate * 0.025);
    Source *sources = calloc((size_t)sampleCount, sizeof(*sources));
    if (!sources) return false;
    bool ok = false;
    float *mix = NULL;
    for (int h = 0; h < hitCount; ++h) {
        const FTDrumHit hit = hits[h];
        if (hit.sample < 0 || hit.sample >= sampleCount || hit.start < 0 ||
            hit.start > frames || hit.close < -1 || !isfinite(hit.gain)) goto done;
        sources[hit.sample].count = 1;
    }
    // Resample each referenced instrument once. At its native rate read the
    // original signed PCM directly, including for long cymbal recordings.
    for (int i = 0; i < sampleCount; ++i) {
        if (!sources[i].count) continue;
        const FTDrumSample sample = samples[i];
        if (!sample.pcm || sample.count <= 0 || sample.rate <= 0) goto done;
        sources[i].count = sample.count;
        if (sample.rate == rate) continue;
        const double stride = (double)sample.rate / rate;
        const double length = ceil(sample.count / stride);
        if (length > INT_MAX || (size_t)length > SIZE_MAX / sizeof(float)) goto done;
        const int count = (int)length;
        float *converted = malloc((size_t)count * sizeof(float));
        if (!converted) goto done;
        sources[i].converted = converted;
        sources[i].count = count;
        for (int j = 0; j < count; ++j) {
            if ((j % block) == 0 && cancel && cancel(context)) goto done;
            const double source = j * stride;
            const int left = (int)source;
            if (left >= sample.count - 1) {
                converted[j] = sample.pcm[sample.count - 1];
            } else {
                const double a = sample.pcm[left];
                converted[j] = (float)(a + (sample.pcm[left + 1] - a) * (source - left));
            }
        }
    }

    mix = calloc((size_t)frames, sizeof(*mix));
    if (!mix) goto done;
    for (int h = 0; h < hitCount; ++h) {
        const FTDrumHit hit = hits[h];
        const int16_t *pcm = samples[hit.sample].pcm;
        const float *converted = sources[hit.sample].converted;
        int length = sources[hit.sample].count;
        const int close = hit.close < 0 ? length : hit.close;
        if (length - close > fade) length = close + fade;
        int target = hit.start;
        for (int j = 0; j < length; ) {
            if (cancel && cancel(context)) goto done;
            if (target == frames) target = 0;
            int run = length - j;
            if (run > frames - target) run = frames - target;
            if (run > block) run = block;
            const int end = j + run;
            const int dry = close < end ? close : end;
            // Keep the original hit order and round to Float32 after each add.
            if (converted) {
                for (; j < dry; ++j, ++target)
                    mix[target] = (float)(mix[target] + converted[j] * hit.gain);
            } else {
                for (; j < dry; ++j, ++target)
                    mix[target] = (float)(mix[target] + pcm[j] * hit.gain);
            }
            for (; j < end; ++j, ++target) {
                const double cosine = cos((j - close) * 3.141592653589793 / (2.0 * fade));
                const double value = converted ? converted[j] : pcm[j];
                mix[target] = (float)(mix[target] + value * (cosine * cosine) * hit.gain);
            }
        }
    }
    double peak = 32767;
    for (int i = 0; i < frames; ++i) {
        if ((i % block) == 0 && cancel && cancel(context)) goto done;
        peak = fmax(peak, fabs(mix[i]));
    }
    if (!isfinite(peak)) goto done;
    const double scale = 32767 / peak;
    for (int i = 0; i < frames; ++i) {
        if ((i % block) == 0 && cancel && cancel(context)) goto done;
        output[i] = FTPCM16(mix[i] * scale);
    }
    ok = true;
done:
    free(mix);
    for (int i = 0; i < sampleCount; ++i) free(sources[i].converted);
    free(sources);
    return ok;
}

#endif
