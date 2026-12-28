#pragma once

#import <AudioToolbox/AudioToolbox.h>
#import <Foundation/Foundation.h>
#include <stdbool.h>
#include <string.h>

static SInt64 FTDrumSize(void *context) {
    return (SInt64)[(__bridge NSData *)context length];
}

static OSStatus FTDrumRead(void *context, SInt64 position, UInt32 requested,
                           void *buffer, UInt32 *actual) {
    if (!actual) return kAudio_ParamError;
    *actual = 0;
    if (position < 0 || (!buffer && requested)) return kAudio_ParamError;
    NSData *data = (__bridge NSData *)context;
    if ((UInt64)position >= data.length || !requested) return noErr;
    *actual = (UInt32)MIN(data.length - (NSUInteger)position, requested);
    memcpy(buffer, (const UInt8 *)data.bytes + position, *actual);
    return noErr;
}

static NSData *FTDrumPCM(ExtAudioFileRef audio, int rate, UInt32 channels, UInt32 frames) {
    AudioStreamBasicDescription source = {0};
    UInt32 size = sizeof(source);
    if (ExtAudioFileGetProperty(audio, kExtAudioFileProperty_FileDataFormat,
                                &size, &source) != noErr ||
        source.mFormatID != kAudioFormatFLAC || source.mChannelsPerFrame != channels ||
        source.mSampleRate != rate) return nil;

    // Omitting kAudioFormatFlagIsBigEndian requests little-endian samples.
    UInt32 stride = channels * 2;
    AudioStreamBasicDescription pcm = {
        .mSampleRate = rate,
        .mFormatID = kAudioFormatLinearPCM,
        .mFormatFlags = kAudioFormatFlagIsSignedInteger | kAudioFormatFlagIsPacked,
        .mBytesPerPacket = stride, .mFramesPerPacket = 1, .mBytesPerFrame = stride,
        .mChannelsPerFrame = channels, .mBitsPerChannel = 16
    };
    if (ExtAudioFileSetProperty(audio, kExtAudioFileProperty_ClientDataFormat,
                                sizeof(pcm), &pcm) != noErr) return nil;

    NSMutableData *output = [NSMutableData dataWithLength:frames * stride];
    if (!output) return nil;
    UInt8 *bytes = output.mutableBytes;
    for (UInt32 done = 0; done < frames;) {
        UInt32 count = MIN(frames - done, 16384u);
        AudioBufferList buffers = {1, {{channels, count * stride, bytes + done * stride}}};
        if (ExtAudioFileRead(audio, &count, &buffers) != noErr || !count ||
            count > frames - done || buffers.mBuffers[0].mDataByteSize != count * stride) return nil;
        done += count;
    }
    return output;
}

static NSData *FTDecodeFLAC(NSString *base64, int rate, UInt32 channels) {
    if (![base64 isKindOfClass:NSString.class] || !base64.length ||
        base64.length > 8000000 || rate <= 0 || (channels != 1 && channels != 2)) return nil;
    // AudioFile borrows the callback context until AudioFileClose.
    __attribute__((objc_precise_lifetime)) NSData *data =
        [[NSData alloc] initWithBase64EncodedString:base64 options:0];
    if (data.length <= 42) return nil;
    const UInt8 *p = data.bytes;
    if (memcmp(p, "fLaC", 4) || (p[4] & 127) != 0 || p[5] || p[6] || p[7] != 34) return nil;

    // STREAMINFO packs 20 rate bits, 3 channel bits, 5 depth bits and a
    // 36-bit frame count. Bound the output before allocating any PCM.
    UInt64 info = 0;
    for (int i = 18; i < 26; ++i) info = (info << 8) | p[i];
    UInt64 frames = info & 0xfffffffffULL;
    if ((info >> 44) != (UInt64)rate || ((info >> 41) & 7) + 1 != channels ||
        ((info >> 36) & 31) != 15 || !frames || frames > 4000000 / channels) return nil;

    AudioFileID file = NULL;
    if (AudioFileOpenWithCallbacks((__bridge void *)data, FTDrumRead, NULL, FTDrumSize,
                                   NULL, kAudioFileFLACType, &file) != noErr || !file) return nil;
    ExtAudioFileRef audio = NULL;
    NSData *result = nil;
    if (ExtAudioFileWrapAudioFileID(file, false, &audio) == noErr && audio) {
        result = FTDrumPCM(audio, rate, channels, (UInt32)frames);
        if (ExtAudioFileDispose(audio) != noErr) result = nil;
    }
    if (AudioFileClose(file) != noErr) result = nil;
    return result;
}

static inline NSData *FTDecodeDrum(NSString *base64, int rate) {
    return FTDecodeFLAC(base64, rate, 1);
}
