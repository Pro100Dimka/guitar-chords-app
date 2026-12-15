#pragma once
#import <Foundation/Foundation.h>

#ifdef __cplusplus
extern "C" {
#endif
NSString * _Nullable FTAnalyzeStems(NSString * _Nonnull folder, int rate,
                                    BOOL (^ _Nonnull progress)(int));
#ifdef __cplusplus
}
#endif
