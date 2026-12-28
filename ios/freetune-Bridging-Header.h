//freetune-Bridging-Header.h
#include <notify.h>
#if __has_include(<React/RCTBridgeModule.h>)
#import <React/RCTBridgeModule.h>
#import <React/RCTEventEmitter.h>
#import <React/RCTLinkingManager.h>
#endif
#include <stdint.h>
#import <Foundation/Foundation.h>
NSData * _Nullable FTInstrumentWave(NSString * _Nonnull encoded, int32_t rate, double gain, BOOL drum);
char *freetune_fingerprint(const int16_t *samples, uintptr_t count);
void freetune_fingerprint_free(char *uri);
#import "StemEngine.h"
