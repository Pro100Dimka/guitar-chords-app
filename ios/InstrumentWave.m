#import "DrumDecode.h"
#import "InstrumentPCM.h"

// Bass pitch changes only the WAV playback rate. Drum hits retain the
// original rate and use percentages in the same order as the JS renderer.
NSData *FTInstrumentWave(NSString *encoded, int32_t rate, double gain, BOOL drum) {
    if (rate <= 0 || rate > INT32_MAX / 4 || !isfinite(gain) || gain < 0) return nil;
    int channels = drum ? 1 : 2;
    NSData *pcm = FTDecodeFLAC(encoded, drum ? rate : 48000, channels);
    if (!pcm.length || pcm.length % (2 * channels)) return nil;
    NSMutableData *wave = FTWave((int)(pcm.length / (2 * channels)), rate, channels);
    if (!wave) return nil;
    int16_t *out = (int16_t *)((uint8_t *)wave.mutableBytes + 44);
    if (gain == (drum ? 100 : 1)) {
        memcpy(out, pcm.bytes, pcm.length);
    } else {
        const int16_t *samples = pcm.bytes;
        const NSUInteger count = pcm.length / sizeof(*samples);
        const double unit = drum ? 100 : 1;
        for (NSUInteger i = 0; i < count; ++i) out[i] = FTPCM16(samples[i] * gain / unit);
    }
    return wave;
}
