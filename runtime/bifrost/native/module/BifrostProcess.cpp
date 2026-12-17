#include "BifrostProcess.h"
#include "BifrostInterface.h"
#include "BifrostScripts.h"

#include <pcl/ProcessImplementation.h>

namespace bifrost {

BifrostProcess* gProcess = nullptr;

namespace {

// Service control is not an image-processing instance; reject no-op Apply and global execution.
class ServiceInstance final : public pcl::ProcessImplementation {
public:
  explicit ServiceInstance(const pcl::MetaProcess* process) : ProcessImplementation(process) {}
  ServiceInstance(const ServiceInstance& other) : ProcessImplementation(other) {}
  bool CanExecuteGlobal(pcl::String& reason) const override {
    reason = "Use the Bifrost service interface";
    return false;
  }
  bool CanExecuteOn(const pcl::View&, pcl::String& reason) const override {
    reason = "Bifrost is a service, not an image transformation";
    return false;
  }
};

} // namespace

BifrostProcess::BifrostProcess() { gProcess = this; }
pcl::IsoString BifrostProcess::Id() const { return "Bifrost"; }
pcl::IsoString BifrostProcess::Category() const { return "Utilities"; }
pcl::uint32 BifrostProcess::Version() const { return 0x100; }
pcl::String BifrostProcess::Description() const { return "Control and diagnose the Bifrost PixInsight runtime service"; }
pcl::IsoString BifrostProcess::IconImageSVG() const { return generated::kIconSvg; }
pcl::ProcessInterface* BifrostProcess::DefaultInterface() const { return gInterface; }
pcl::ProcessImplementation* BifrostProcess::Create() const { return new ServiceInstance(this); }
pcl::ProcessImplementation* BifrostProcess::Clone(const pcl::ProcessImplementation& source) const {
  const auto* instance = dynamic_cast<const ServiceInstance*>(&source);
  return instance ? new ServiceInstance(*instance) : nullptr;
}
bool BifrostProcess::IsAssignable() const { return false; }
bool BifrostProcess::NeedsValidation() const { return false; }
bool BifrostProcess::CanProcessGlobal() const { return false; }

} // namespace bifrost
