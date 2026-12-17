#pragma once

#include <pcl/MetaProcess.h>

namespace bifrost {

class BifrostProcess final : public pcl::MetaProcess {
public:
  BifrostProcess();
  pcl::IsoString Id() const override;
  pcl::IsoString Category() const override;
  pcl::uint32 Version() const override;
  pcl::String Description() const override;
  pcl::IsoString IconImageSVG() const override;
  pcl::ProcessInterface* DefaultInterface() const override;
  pcl::ProcessImplementation* Create() const override;
  pcl::ProcessImplementation* Clone(const pcl::ProcessImplementation&) const override;
  bool IsAssignable() const override;
  bool NeedsValidation() const override;
  bool CanProcessGlobal() const override;
};

extern BifrostProcess* gProcess;

} // namespace bifrost
