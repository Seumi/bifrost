#pragma once

#include <pcl/MetaModule.h>

namespace bifrost {

class BifrostModule final : public pcl::MetaModule {
public:
  const char* Version() const override;
  pcl::IsoString Name() const override;
  pcl::String Description() const override;
  pcl::String Author() const override;
  pcl::String Copyright() const override;
  pcl::String OriginalFileName() const override;
  void GetReleaseDate(int& year, int& month, int& day) const override;
  void OnLoad() override;
  void OnUnload() override;
};

} // namespace bifrost
