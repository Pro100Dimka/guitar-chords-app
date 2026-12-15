#pragma once
#import <Foundation/Foundation.h>

#ifdef __cplusplus
extern "C" {
#endif
size_t stems_mp3_preroll(const float * _Nonnull input, size_t channels);
NSString * _Nullable FTAnalyzeStems(NSString * _Nonnull folder, int rate,
                                    BOOL (^ _Nonnull progress)(int));
#ifdef __cplusplus
}
#endif
