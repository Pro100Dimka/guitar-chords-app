// Run from the repository root on macOS. No React Native or iOS runtime required.
#import <CommonCrypto/CommonDigest.h>
#import "GuitarTakeMix.h"
#include <stdio.h>
#include <stdlib.h>

extern NSData *FTInstrumentWave(NSString *encoded, int32_t rate, double gain, BOOL drum);

static void requirePCM(BOOL ok, NSString *label) {
    if (!ok) {
        fprintf(stderr, "Instrument mixer check failed: %s\n", label.UTF8String);
        exit(EXIT_FAILURE);
    }
}

static id asset(NSString *name) {
    NSData *data = [NSData dataWithContentsOfFile:[@"assets" stringByAppendingPathComponent:name]];
    requirePCM(data.length > 0, name);
    id value = [NSJSONSerialization JSONObjectWithData:data options:0 error:NULL];
    requirePCM(value != nil, name);
    return value;
}

static void checkPCM(NSString *encoded, NSData *pcm, NSString *label) {
    NSData *stream = [[NSData alloc] initWithBase64EncodedString:encoded options:0];
    requirePCM(stream.length > 42 && pcm.length > 0, label);
    // FLAC STREAMINFO stores the MD5 of interleaved little-endian PCM (RFC 9639).
    unsigned char digest[CC_MD5_DIGEST_LENGTH];
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
    CC_MD5(pcm.bytes, (CC_LONG)pcm.length, digest);
#pragma clang diagnostic pop
    requirePCM(memcmp(digest, (const uint8_t *)stream.bytes + 26, sizeof digest) == 0, label);
}

static NSData *wavePCM(NSData *wave, int rate, int channels) {
    requirePCM(wave.length > 44 && (wave.length - 44) % (2 * channels) == 0, @"WAV length");
    const uint8_t *p = wave.bytes;
    uint32_t info[11];
    memcpy(info, p, sizeof info);
    requirePCM(!memcmp(p, "RIFF", 4) && !memcmp(p + 8, "WAVEfmt ", 8) &&
          !memcmp(p + 36, "data", 4) && info[1] == wave.length - 8 &&
          info[5] == (1u | ((uint32_t)channels << 16)) && info[6] == rate &&
          info[8] == (16u << 16 | channels * 2) && info[10] == wave.length - 44,
          @"PCM16 WAV header");
    return [wave subdataWithRange:NSMakeRange(44, wave.length - 44)];
}

int main(void) {
    @autoreleasepool {
        NSArray *bank = asset(@"bass/finger-0.json");
        NSString *bass = bank.firstObject;
        requirePCM([bass hasPrefix:@"f:"], @"bass encoding");
        NSString *note = [bass substringFromIndex:2];
        checkPCM(note, wavePCM(FTInstrumentWave(note, 48000, 1, NO), 48000, 2), @"stereo bass");
        requirePCM(!FTDecodeDrum(note, 48000), @"reject stereo drum");

        NSDictionary *kit = asset(@"metronome/yamaha-kit-hits.json");
        for (NSString *key in @[@"kick", @"cymbal"]) {
            requirePCM([kit[key] hasPrefix:@"f:"], key);
            NSString *hit = [kit[key] substringFromIndex:2];
            int rate = [key isEqualToString:@"kick"] ? 22050 : 48000;
            checkPCM(hit, wavePCM(FTInstrumentWave(hit, rate, 100, YES), rate, 1), key);
            requirePCM(!FTDecodeDrum(hit, rate + 1), @"reject mismatched drum rate");
        }

        NSDictionary *strokes = asset(@"guitar-live-strokes/Am.json");
        NSString *stroke = strokes[@"down"];
        requirePCM([stroke hasPrefix:@"fw:"], @"stroke encoding");
        NSString *encoded = [stroke substringFromIndex:3];
        NSData *source = FTDecodeDrum(encoded, 22050);
        checkPCM(encoded, source, @"guitar stroke");
        // Put the release fade after the source, so every sample has unit gain.
        int samples = (int)(source.length / 2), frames = samples + 512;
        NSString *take = FTMixGuitarTake(frames, 22050, @[stroke], @[@[@0, @0, @(frames), @1]]);
        requirePCM(take.length > 0, @"guitar export");
        NSData *wave = [[NSData alloc] initWithBase64EncodedString:take options:0];
        NSData *pcm = wavePCM(wave, 22050, 1);
        requirePCM(pcm.length == frames * 2, @"guitar duration");
        const int16_t *in = source.bytes, *out = pcm.bytes;
        for (int i = 0; i < frames; ++i) {
            int expected = i < samples ? in[i] * 32767 / 32768 : 0;
            requirePCM(out[i] == expected, @"guitar output sample");
        }
        puts("AudioToolbox PCM checks passed: bass, kick, cymbal and guitar export.");
    }
    return 0;
}
