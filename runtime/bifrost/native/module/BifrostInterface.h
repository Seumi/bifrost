#pragma once

#include "host/HostLifecycle.h"

#include <pcl/CheckBox.h>
#include <pcl/Label.h>
#include <pcl/ProcessInterface.h>
#include <pcl/PushButton.h>
#include <pcl/Sizer.h>
#include <pcl/Timer.h>

#include <memory>

namespace bifrost {

class BifrostInterface final : public pcl::ProcessInterface {
public:
  BifrostInterface();
  ~BifrostInterface() override;
  pcl::IsoString Id() const override;
  pcl::MetaProcess* Process() const override;
  pcl::IsoString IconImageSVG() const override;
  pcl::InterfaceFeatures Features() const override;
  bool Launch(const pcl::MetaProcess&, const pcl::ProcessImplementation*, bool& dynamic, unsigned& flags) override;
  void ScheduleAutoStart();
  void Shutdown();

private:
  struct Controls {
    explicit Controls(BifrostInterface& owner);
    pcl::VerticalSizer layout;
    pcl::HorizontalSizer actions;
    pcl::Label version, state, spool, processed, diagnostic;
    pcl::CheckBox autoStart;
    pcl::PushButton start, stop;
  };
  std::unique_ptr<Controls> controls_;
  std::unique_ptr<HostLifecycle> host_;
  std::unique_ptr<pcl::Timer> autoStartTimer_;
  int autoStartAttempts_ = 0;
  std::string startupDiagnostic_;
  bool ReadAutoStartSetting() const;
  void StartHost();
  void Refresh();
  void OnButton(pcl::Button& sender, bool checked);
  void OnAutoStartTimer(pcl::Timer& sender);
};

extern BifrostInterface* gInterface;

} // namespace bifrost
