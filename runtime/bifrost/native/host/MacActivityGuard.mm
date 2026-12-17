#include "MacActivityGuard.h"

#ifdef __APPLE__
#import <Foundation/Foundation.h>

namespace bifrost {

MacActivityGuard::MacActivityGuard() {
  @autoreleasepool {
    // Allow idle system sleep while preventing background App Nap from suspending timers or deferring file I/O.
    const NSActivityOptions options = NSActivityUserInitiatedAllowingIdleSystemSleep;
    id<NSObject> activity = [[NSProcessInfo processInfo]
      beginActivityWithOptions:options
                        reason:@"Bifrost PixInsight runtime is actively listening for commands"];
    if (activity != nil) {
      token_ = (__bridge_retained void*)activity;
    }
  }
}

MacActivityGuard::~MacActivityGuard() {
  if (token_ != nullptr) {
    @autoreleasepool {
      id<NSObject> activity = (__bridge_transfer id<NSObject>)token_;
      token_ = nullptr;
      [[NSProcessInfo processInfo] endActivity:activity];
    }
  }
}

} // namespace bifrost
#endif
