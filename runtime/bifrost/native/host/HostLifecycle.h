#pragma once

#include "MacActivityGuard.h"
#include "PjsrExecutor.h"
#include "core/IpcServer.h"

#include <pcl/Control.h>
#include <pcl/Timer.h>

#include <functional>
#include <memory>
#include <string>

namespace bifrost {

// Constructed only when the service starts; owns the native IPC server and root-thread drain timer.
class HostLifecycle final : public pcl::Control {
public:
  explicit HostLifecycle(std::function<void()> changed);
  ~HostLifecycle() override;

  void Start();
  void Stop();
  State Status() const;
  std::string Endpoint() const;
  std::size_t Processed() const;
  std::size_t ClientCount() const;
  std::string Diagnostic() const;

private:
  std::function<void()> changed_;
  std::unique_ptr<PjsrExecutor> executor_;
  std::unique_ptr<IpcServer> server_;
  std::unique_ptr<pcl::Timer> timer_;
  std::unique_ptr<MacActivityGuard> activityGuard_;
  HostIdentity identity_{};
  std::string diagnostic_;
  std::size_t lastReportedClients_ = 0;

  void OnTimer(pcl::Timer& sender);
};

} // namespace bifrost
