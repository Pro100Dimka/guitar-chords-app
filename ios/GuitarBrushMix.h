#pragma once
#include "InstrumentPCM.h"
#include <stdbool.h>

// The JS renderer computes source selection, attack alignment, and voice order.
// Preserve its Float32 stores, double interpolation and Int16 truncation.
static bool FTBrushVoice(float *mix, int frames, int rate, bool brush,
                         const int16_t *data, int count, int offset,
                         double step, int length, double gain) {
#ifdef __clang__
#pragma clang fp contract(off)
#pragma clang fp reassociate(off)
#endif
    if (offset < 0 || offset >= frames || length < 0 || length > frames - offset ||
        !isfinite(step) || step <= 0 || !isfinite(gain) || fabs(gain) > 1 ||
        (length > 0 && (length - 1) * step >= count - 1)) return false;
    const double attack = rate * (brush ? 0.0015 : 0.012);
    const double release = rate * 0.16;
    const double pi = 3.141592653589793;
    for (int i = 0; i < length; ++i) {
        const double position = i * step;
        const int index = (int)position;
        const double fraction = position - index;
        const double sample = data[index] * (1 - fraction) + data[index + 1] * fraction;
        const double in = i < attack ? 0.5 - 0.5 * cos(pi * i / attack) : 1;
        const int remaining = length - i;
        const double out = remaining < release ? 0.5 - 0.5 * cos(pi * remaining / release) : 1;
        mix[offset + i] = (float)(mix[offset + i] + sample * in * out * gain);
    }
    return true;
}

static bool FTFinishBrush(float *mix, int frames, int rate, const float *texture,
                          int count, bool up, int16_t *output) {
#ifdef __clang__
#pragma clang fp contract(off)
#pragma clang fp reassociate(off)
#endif
    double scale = 1;
    if (texture) {
        double peak = 0;
        for (int i = 0; i < frames; ++i) {
            const int pick = (int)((double)i * 22050 / rate);
            const double age = (double)i / rate;
            const double body = 0.6 + 0.4 * exp(-fmax(0, age - 0.07) / 0.12);
            mix[i] = (float)(mix[i] * body + (pick < count ? texture[pick] : 0));
            if (!isfinite(mix[i])) return false;
            peak = fmax(peak, fabs(mix[i]));
        }
        if (peak > 0) scale = fmin(1.6, 0.88 / peak) * (up ? 0.8 : 1);
    }
    for (int i = 0; i < frames; ++i)
        output[i] = (int16_t)(fmax(-1, fmin(1, mix[i] * scale)) * 32767);
    return true;
}

#ifdef __OBJC__
// Accessed on the serial instrument worker. Missing prefixes after a memory
// warning cause a JS fallback and a fresh upload on the next request.
static NSString *FTMixGuitarBrush(NSDictionary *plan) {
    int rate = [plan[@"rate"] intValue], frames = [plan[@"frames"] intValue];
    NSArray *voices = plan[@"voices"], *sources = plan[@"sources"];
    NSString *texture = plan[@"texture"];
    if (rate < 8000 || rate > 192000 || frames <= 0 || frames > rate * 5 ||
        !voices.count || voices.count > 6 || !sources.count || sources.count > 6 ||
        texture.length > 16384) return nil;
    static NSCache<NSString *, NSMutableData *> *cache;
    if (!cache) {
        cache = [NSCache new];
        cache.countLimit = 6;
        cache.totalCostLimit = 6 * 176400 * 2;
    }
    __attribute__((objc_precise_lifetime)) NSMutableDictionary<NSNumber *, NSData *> *input =
        [NSMutableDictionary dictionary];
    for (NSDictionary *source in sources) {
        NSNumber *index = source[@"index"];
        int start = [source[@"start"] intValue];
        if (index.intValue < 0 || index.intValue >= 6 || start < 0 || start > 176400)
            return nil;
        NSString *key = [NSString stringWithFormat:@"%@-%@", plan[@"session"], index];
        NSMutableData *data = start ? [cache objectForKey:key] : [NSMutableData data];
        if (!data || data.length < (NSUInteger)start * 2) return nil;
        NSArray *parts = source[@"parts"];
        if (parts.count) {
            // A parallel request may have extended this prefix already.
            NSUInteger position = (NSUInteger)start * 2;
            for (NSString *part in parts) {
                if (part.length > 32768) return nil;
                NSData *piece = [[NSData alloc] initWithBase64EncodedString:part options:0];
                if (!piece.length || piece.length % 2 || position + piece.length > 176400 * 2)
                    return nil;
                if (position == data.length) [data appendData:piece];
                position += piece.length;
                if (position > data.length) return nil;
            }
            [cache setObject:data forKey:key cost:data.length];
        }
        input[index] = data;
    }
    __attribute__((objc_precise_lifetime)) NSData *attack =
        texture.length ? [[NSData alloc] initWithBase64EncodedString:texture options:0] : nil;
    if (texture.length && (!attack.length || attack.length % sizeof(float))) return nil;
    __attribute__((objc_precise_lifetime)) NSMutableData *storage =
        [NSMutableData dataWithLength:(NSUInteger)frames * sizeof(float)];
    float *mix = storage.mutableBytes;
    if (!mix) return nil;
    for (NSArray<NSNumber *> *voice in voices) {
        if (voice.count != 6) return nil;
        NSData *data = input[voice[0]];
        int skip = voice[1].intValue, count = (int)(data.length / 2);
        if (skip < 0 || skip >= count ||
            !FTBrushVoice(mix, frames, rate, attack != nil, (const int16_t *)data.bytes + skip,
                          count - skip, voice[2].intValue, voice[3].doubleValue,
                          voice[4].intValue, voice[5].doubleValue)) return nil;
    }
    NSMutableData *wave = FTMonoWave(frames, rate);
    if (!wave || !FTFinishBrush(mix, frames, rate, attack.bytes, (int)(attack.length / sizeof(float)),
                                [plan[@"up"] boolValue], (int16_t *)wave.mutableBytes + 22)) return nil;
    return [wave base64EncodedStringWithOptions:0];
}
#endif
