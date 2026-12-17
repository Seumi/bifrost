#pragma once

namespace bifrost {

// On macOS, holds an NSProcessInfo activity assertion to prevent App Nap from throttling timers and heartbeats;
// no-op on non-macOS platforms.
class MacActivityGuard {
public:
  MacActivityGuard();
  ~MacActivityGuard();

  MacActivityGuard(const MacActivityGuard&) = delete;
  MacActivityGuard& operator=(const MacActivityGuard&) = delete;
  MacActivityGuard(MacActivityGuard&&) = delete;
  MacActivityGuard& operator=(MacActivityGuard&&) = delete;

private:
#ifdef __APPLE__
  void* token_ = nullptr;
#endif
};

#ifndef __APPLE__
inline MacActivityGuard::MacActivityGuard() = default;
inline MacActivityGuard::~MacActivityGuard() = default;
#endif

} // namespace bifrost
