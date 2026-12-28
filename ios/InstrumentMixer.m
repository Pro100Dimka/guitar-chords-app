#import <React/RCTBridgeModule.h>
#import "InstrumentPCM.h"
#import "DrumDecode.h"
#import "DrumMix.h"
#import "GuitarTakeMix.h"
#import "GuitarBrushMix.h"

static bool FTCancelled(void *context) {
    return [(__bridge NSProgress *)context isCancelled];
}

static NSString *FTMixDrums(NSDictionary *plan, NSProgress *job) {
    int frames = [plan[@"frames"] intValue], rate = [plan[@"rate"] intValue];
    NSArray *sources = plan[@"samples"], *events = plan[@"events"];
    if (frames < 1 || frames > 2990000 || rate < 1 || rate > 48000 ||
        !sources.count || sources.count > 16 || !events.count || events.count > 8192) return nil;

    FTDrumSample samples[16] = {0};
    __attribute__((objc_precise_lifetime)) NSMutableArray *buffers = [NSMutableArray array];
    int index = 0;
    for (NSDictionary *source in sources) {
        if (job.cancelled) return nil;
        int hz = [source[@"rate"] intValue];
        if (hz != 22050 && hz != 48000) return nil;
        NSData *pcm = FTDecodeDrum(source[@"data"], hz);
        if (!pcm.length) return nil;
        [buffers addObject:pcm];
        samples[index++] = (FTDrumSample){pcm.bytes, (int)(pcm.length / 2), hz};
    }
    __attribute__((objc_precise_lifetime)) NSMutableData *storage =
        [NSMutableData dataWithLength:events.count * sizeof(FTDrumHit)];
    FTDrumHit *hits = storage.mutableBytes;
    if (!hits) return nil;
    index = 0;
    for (NSArray<NSNumber *> *event in events) {
        if (event.count != 4) return nil;
        hits[index++] = (FTDrumHit){event[0].intValue, event[1].intValue,
                                   event[2].intValue, event[3].doubleValue};
    }
    NSMutableData *wave = FTMonoWave(frames, rate);
    if (!wave || !FTDrumMix(samples, (int)sources.count, hits, index, frames, rate,
                            (int16_t *)wave.mutableBytes + 22, FTCancelled, (__bridge void *)job))
        return nil;
    return job.cancelled ? nil : [wave base64EncodedStringWithOptions:0];
}

// Never enqueue rendering on the audio control queue. Only finished waves
// cross into playback, so a superseded request cannot stop the current loop.
@interface InstrumentMixer : NSObject <RCTBridgeModule>
@end

@implementation InstrumentMixer {
    dispatch_queue_t _worker;
    NSMutableDictionary<NSString *, NSProgress *> *_jobs;
}
RCT_EXPORT_MODULE()
+ (BOOL)requiresMainQueueSetup { return NO; }
- (instancetype)init {
    if ((self = [super init])) {
        _worker = dispatch_queue_create("freetune.instrument.mix",
            dispatch_queue_attr_make_with_qos_class(DISPATCH_QUEUE_SERIAL, QOS_CLASS_USER_INITIATED, 0));
        _jobs = [NSMutableDictionary dictionary];
    }
    return self;
}

RCT_EXPORT_METHOD(mixDrums:(NSString *)key plan:(NSDictionary *)plan
                  resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject) {
    NSProgress *job = [NSProgress discreteProgressWithTotalUnitCount:1];
    @synchronized (_jobs) { _jobs[key] = job; }
    dispatch_async(_worker, ^{
        @autoreleasepool {
            NSString *result = FTMixDrums(plan, job);
            @synchronized (self->_jobs) { [self->_jobs removeObjectForKey:key]; }
            resolve(result);
        }
    });
}

RCT_EXPORT_METHOD(cancelDrums:(NSString *)key) {
    @synchronized (_jobs) { [_jobs[key] cancel]; }
}

RCT_EXPORT_METHOD(mixBrush:(NSDictionary *)plan resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject) {
    dispatch_async(_worker, ^{
        @autoreleasepool { resolve(FTMixGuitarBrush(plan)); }
    });
}

RCT_EXPORT_METHOD(mixTake:(NSDictionary *)plan resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject) {
    // Exporting a long take must not delay a touch or a new drum groove.
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_UTILITY, 0), ^{
        @autoreleasepool {
            resolve(FTMixGuitarTake([plan[@"frames"] intValue], [plan[@"rate"] intValue],
                                    plan[@"waves"], plan[@"events"]));
        }
    });
}
@end
