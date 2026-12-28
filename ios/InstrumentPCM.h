#pragma once
#include <math.h>
#include <stdint.h>
#include <string.h>

// PCM values are signed, in sample units. Follow JavaScript's half-up ties.
static inline int16_t FTPCM16(double sample) {
    if (sample >= 32767) return 32767;
    if (sample <= -32768) return -32768;
    double lower = floor(sample);
    return (int16_t)(lower + (sample >= lower + 0.5));
}

// The peak is measured over the whole mix in units of full scale.
static inline double FTOutputScale(double peak) {
    return 32767.0 / fmax(1.0, peak);
}

#ifdef __OBJC__
#import <Foundation/Foundation.h>

// All supported iOS targets are little endian. Count frames, not channels.
static inline NSMutableData *FTWave(int frames, int rate, int channels) {
    if (frames < 1 || frames > 24000000 || rate < 1 || rate > 192000 ||
        (channels != 1 && channels != 2)) return nil;
    uint32_t bytes = (uint32_t)(frames * channels * 2);
    uint32_t header[] = {
        0x46464952, bytes + 36, 0x45564157, 0x20746d66, 16,
        1u | ((uint32_t)channels << 16), (uint32_t)rate, (uint32_t)(rate * channels * 2),
        (uint32_t)(channels * 2) | (16u << 16), 0x61746164, bytes
    };
    NSMutableData *wave = [NSMutableData dataWithLength:sizeof header + bytes];
    if (wave) memcpy(wave.mutableBytes, header, sizeof header);
    return wave;
}

static inline NSMutableData *FTMonoWave(int frames, int rate) {
    return FTWave(frames, rate, 1);
}
#endif
