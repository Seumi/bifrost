#include "BifrostModule.h"
#include "BifrostProcess.h"
#include "BifrostInterface.h"
#include "BifrostScripts.h"

namespace bifrost {

const char* BifrostModule::Version() const { return BIFROST_PCL_VERSION; }
pcl::IsoString BifrostModule::Name() const { return "Bifrost"; }
pcl::String BifrostModule::Description() const { return "Bifrost PixInsight — independent runtime bridge for PixInsight"; }
pcl::String BifrostModule::Author() const { return pcl::IsoString(generated::kAuthor).UTF8ToUTF16(); }
pcl::String BifrostModule::Copyright() const { return "Copyright (c) 2026 Seumi & Bifrost contributors. MITNC-1.1 (LicenseRef-MITNC-1.1)."; }

pcl::String BifrostModule::OriginalFileName() const {
#if defined(__PCL_WINDOWS)
  return "Bifrost-pxm.dll";
#elif defined(__PCL_MACOSX)
  return "Bifrost-pxm.dylib";
#else
  return "Bifrost-pxm.so";
#endif
}

void BifrostModule::GetReleaseDate(int& year, int& month, int& day) const {
  year = BIFROST_RELEASE_YEAR;
  month = BIFROST_RELEASE_MONTH;
  day = BIFROST_RELEASE_DAY;
}

void BifrostModule::OnLoad() {
  if (gInterface) gInterface->ScheduleAutoStart();
}

void BifrostModule::OnUnload() {
  if (gInterface) gInterface->Shutdown();
}

} // namespace bifrost

// Entry point invoked by PCL for identification/initialization; only FullInstall registers the process and interface.
PCL_MODULE_EXPORT int InstallPixInsightModule(int mode) {
  new bifrost::BifrostModule;
  if (mode == pcl::InstallMode::FullInstall) {
    new bifrost::BifrostProcess;
    new bifrost::BifrostInterface;
  }
  return 0;
}
