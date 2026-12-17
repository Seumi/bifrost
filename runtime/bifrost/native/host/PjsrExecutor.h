#pragma once

#include "core/IpcServer.h"

#include <cstdint>
#include <string>
#include <string_view>

namespace bifrost {

struct HostIdentity {
  std::uint64_t instanceId;
  std::uint64_t pid;
  std::string sessionId;
};

// Must only be called from the PCL root thread; owns no images and performs zero disk I/O per dispatch.
class PjsrExecutor final {
public:
  explicit PjsrExecutor(HostIdentity identity);
  std::string Execute(const QueuedRequest& request) const;
  bool ValidateResponse(std::string_view source, std::string_view id) const;

private:
  HostIdentity identity_;
  std::string bundle_;
  std::string Context(std::string_view id) const;
};

} // namespace bifrost
