#pragma once

#include "InstrumentPCM.h"
#include <stdbool.h>

// Match GuitarTake.render: each addition rounds to float, but interpolation,
// fade and gain use doubles. Keep the multiply and add separate on arm64.
static bool FTMixAttack(float *mix, int duration, int rate, const int16_t *pcm,
                        int samples, int sourceRate, double gain) {
#if defined(__clang__)
#pragma clang fp contract(off)
#pragma clang fp reassociate(off)
#endif
    if (!pcm || samples < 1 || sourceRate <= 0 || !isfinite(gain)) return false;
    const int fadeFrames = (int)fmax(1, floor(rate * 0.016 + 0.5));
    const double ratio = (double)sourceRate / rate;
    const int length = (int)fmin(duration, ceil(samples / ratio));
    int i = 0;
    if (sourceRate == rate) {
        for (; i < length && i < duration - fadeFrames; ++i)
            mix[i] = (float)(mix[i] + (pcm[i] * gain) / 32768);
    }
    for (; i < length; ++i) {
        const double fade = fmin(1, (double)(duration - i - 1) / fadeFrames);
        const double source = i * ratio;
        const int frame = (int)source;
        if (frame >= samples) return false;
        const double a = pcm[frame];
        const double b = frame + 1 < samples ? pcm[frame + 1] : a;
        const double value = a + (b - a) * (source - frame);
        mix[i] = (float)(mix[i] + (value * gain * fade) / 32768);
    }
    return true;
}

static bool FTFinishTake(const float *mix, int frames, int16_t *output) {
    double peak = 1;
    for (int i = 0; i < frames; ++i) {
        if (!isfinite(mix[i])) return false;
        peak = fmax(peak, fabs(mix[i]));
    }
    const double scale = FTOutputScale(peak);
    // DataView.setInt16 truncates towards zero.
    for (int i = 0; i < frames; ++i) output[i] = (int16_t)(mix[i] * scale);
    return true;
}

#ifdef __OBJC__
#import "DrumDecode.h"

static NSData *FTTakeSource(NSString *wave, int *rate, int *offset) {
    if (![wave isKindOfClass:NSString.class] || wave.length < 35 || wave.length > 8000003) return nil;
    if ([wave hasPrefix:@"fw:"]) {
        NSString *prefix = [wave substringWithRange:NSMakeRange(3, 32)];
        NSData *info = [[NSData alloc] initWithBase64EncodedString:prefix options:0];
        if (info.length != 24) return nil;
        const UInt8 *p = info.bytes;
        *rate = (p[18] << 12) | (p[19] << 4) | (p[20] >> 4);
        *offset = 0;
        return FTDecodeDrum([wave substringFromIndex:3], *rate);
    }
    NSData *data = [[NSData alloc] initWithBase64EncodedString:wave options:0];
    if (data.length < 46 || data.length % 2) return nil;
    const UInt8 *p = data.bytes;
    if (memcmp(p, "RIFF", 4) || memcmp(p + 8, "WAVEfmt ", 8) ||
        memcmp(p + 16, "\x10\0\0\0\x01\0\x01\0", 8) ||
        memcmp(p + 32, "\x02\0\x10\0data", 8)) return nil;
    uint32_t riffBytes, pcmBytes, byteRate;
    memcpy(&riffBytes, p + 4, 4);
    memcpy(rate, p + 24, 4);
    memcpy(&byteRate, p + 28, 4);
    memcpy(&pcmBytes, p + 40, 4);
    if (*rate < 1 || *rate > 192000 || byteRate != (uint32_t)*rate * 2 ||
        riffBytes != data.length - 8 || pcmBytes != data.length - 44) return nil;
    *offset = 44;
    return data;
}

static NSString *FTMixGuitarTake(int frames, int rate, NSArray<NSString *> *waves,
                                 NSArray<NSArray<NSNumber *> *> *events) {
    if (rate < 1 || rate > 192000 || frames < 1 || frames > 120 * rate ||
        ![waves isKindOfClass:NSArray.class] || ![events isKindOfClass:NSArray.class] ||
        !events.count || events.count > 8192 || !waves.count || waves.count > events.count) return nil;

    // Decode once per distinct voice and drop it immediately after its last attack.
    typedef struct { int rate, offset, uses; } Voice;
    __attribute__((objc_precise_lifetime)) NSMutableData *metadata =
        [NSMutableData dataWithLength:waves.count * sizeof(Voice)];
    Voice *voices = metadata.mutableBytes;
    if (!voices) return nil;
    for (NSArray<NSNumber *> *event in events) {
        if (![event isKindOfClass:NSArray.class] || event.count != 4) return nil;
        for (NSNumber *number in event)
            if (![number isKindOfClass:NSNumber.class] || !isfinite(number.doubleValue)) return nil;
        int index = event[0].intValue, start = event[1].intValue, end = event[2].intValue;
        if (index < 0 || (NSUInteger)index >= waves.count || index != event[0].doubleValue ||
            start < 0 || end < start || end > frames ||
            start != event[1].doubleValue || end != event[2].doubleValue) return nil;
        ++voices[index].uses;
    }

    NSMutableDictionary<NSNumber *, NSData *> *cache = [NSMutableDictionary dictionary];
    NSMutableData *result = nil;
    @autoreleasepool {
        __attribute__((objc_precise_lifetime)) NSMutableData *storage =
            [NSMutableData dataWithLength:(NSUInteger)frames * sizeof(float)];
        float *mix = storage.mutableBytes;
        if (!mix) return nil;
        for (NSArray<NSNumber *> *event in events) {
            @autoreleasepool {
                NSNumber *key = event[0];
                Voice *voice = &voices[key.intValue];
                NSData *data = cache[key];
                if (!data) {
                    data = FTTakeSource(waves[key.intValue], &voice->rate, &voice->offset);
                    if (!data) return nil;
                    if (voice->uses > 1) cache[key] = data;
                }
                int start = event[1].intValue;
                const UInt8 *bytes = data.bytes;
                if (!FTMixAttack(mix + start, event[2].intValue - start, rate,
                                 (const int16_t *)(bytes + voice->offset),
                                 ((int)data.length - voice->offset) / 2, voice->rate,
                                 event[3].doubleValue)) return nil;
                if (--voice->uses == 0) [cache removeObjectForKey:key];
            }
        }
        result = FTMonoWave(frames, rate);
        if (result.length != (NSUInteger)frames * 2 + 44 ||
            !FTFinishTake(mix, frames, (int16_t *)result.mutableBytes + 22)) return nil;
    }
    return [result base64EncodedStringWithOptions:0];
}
#endif
