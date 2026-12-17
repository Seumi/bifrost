#include "BifrostInterface.h"
#include "BifrostProcess.h"
#include "BifrostScripts.h"

#include <pcl/Console.h>
#include <pcl/Exception.h>
#include <pcl/Settings.h>

namespace bifrost {
namespace {

constexpr const char* kAutoStartSettingKey = "Bifrost/AutoStart";

pcl::String Text(const std::string& value) { return pcl::IsoString(value.c_str()).UTF8ToUTF16(); }

const char* StateText(State state) {
  switch (state) {
    case State::Stopped: return "Stopped";
    case State::Idle: return "Idle";
    case State::Executing: return "Executing";
    case State::Stopping: return "Stopping after current execution";
  }
  return "Invalid state";
}

} // namespace

BifrostInterface* gInterface = nullptr;

BifrostInterface::BifrostInterface() { gInterface = this; }
BifrostInterface::~BifrostInterface() {
  Shutdown();
  autoStartTimer_.reset();
  host_.reset();
  gInterface = nullptr;
}
pcl::IsoString BifrostInterface::Id() const { return "Bifrost"; }
pcl::MetaProcess* BifrostInterface::Process() const { return gProcess; }
pcl::IsoString BifrostInterface::IconImageSVG() const { return generated::kIconSvg; }
pcl::InterfaceFeatures BifrostInterface::Features() const { return pcl::InterfaceFeature::None; }

bool BifrostInterface::ReadAutoStartSetting() const {
  bool enabled = false;
  try {
    if (!pcl::Settings::Read(kAutoStartSettingKey, enabled)) return false;
  } catch (...) {
    return false;
  }
  return enabled;
}

void BifrostInterface::StartHost() {
  startupDiagnostic_.clear();
  if (!host_) host_ = std::make_unique<HostLifecycle>([this] { Refresh(); });
  host_->Start();
}

void BifrostInterface::ScheduleAutoStart() {
  if (!ReadAutoStartSetting()) return;
  autoStartAttempts_ = 0;
  startupDiagnostic_.clear();
  try {
    if (!autoStartTimer_) {
      autoStartTimer_ = std::make_unique<pcl::Timer>();
      autoStartTimer_->SetInterval(0.5);
      autoStartTimer_->SetPeriodic(true);
      autoStartTimer_->OnTimer((pcl::Timer::timer_event_handler)&BifrostInterface::OnAutoStartTimer, *this);
    }
    autoStartTimer_->Start();
  } catch (...) {
    // Never block PixInsight startup if the deferred auto-start timer cannot be created.
  }
}

void BifrostInterface::OnAutoStartTimer(pcl::Timer& sender) {
  if (!autoStartTimer_ || &sender != autoStartTimer_.get()) return;
  if (!ReadAutoStartSetting() || (host_ && host_->Status() != State::Stopped)) {
    autoStartTimer_->Stop();
    return;
  }
  ++autoStartAttempts_;
  constexpr int kMaxAutoStartAttempts = 10;
  std::string failure;
  try {
    StartHost();
    autoStartTimer_->Stop();
    pcl::Console().NoteLn(Text(std::string(generated::kDisplayName) + " " + generated::kVersion + " auto-started."));
    Refresh();
    return;
  } catch (const pcl::Exception& error) {
    failure = error.Message().ToUTF8().c_str();
  } catch (const std::exception& error) {
    failure = error.what();
  }
  if (autoStartAttempts_ >= kMaxAutoStartAttempts) {
    autoStartTimer_->Stop();
    startupDiagnostic_ = "Auto-start failed: " + failure;
    pcl::Console().WarningLn(Text("Bifrost auto-start failed: " + failure));
    Refresh();
  }
}

bool BifrostInterface::Launch(const pcl::MetaProcess& process, const pcl::ProcessImplementation*, bool& dynamic, unsigned&) {
  if (&process != gProcess) return false;
  if (!controls_) {
    controls_ = std::make_unique<Controls>(*this);
    SetWindowTitle(pcl::IsoString(generated::kDisplayName).UTF8ToUTF16());
  }
  dynamic = false;
  Refresh();
  return true;
}

void BifrostInterface::Shutdown() {
  if (autoStartTimer_) { try { autoStartTimer_->Stop(); } catch (...) {} }
  if (host_) host_->Stop();
}

void BifrostInterface::OnButton(pcl::Button& sender, bool checked) {
  if (!controls_) return;
  try {
    if (sender == controls_->autoStart) {
      pcl::Settings::Write(kAutoStartSettingKey, checked);
      return;
    }
    if (sender == controls_->start) {
      if (autoStartTimer_) { try { autoStartTimer_->Stop(); } catch (...) {} }
      StartHost();
    } else if (sender == controls_->stop) {
      Shutdown();
    }
  } catch (const pcl::Exception& error) {
    controls_->diagnostic.SetText(error.Message());
    pcl::Console().CriticalLn(error.Message());
    return;
  } catch (const std::exception& error) {
    controls_->diagnostic.SetText(Text(error.what()));
    pcl::Console().CriticalLn(Text(error.what()));
    return;
  }
  Refresh();
}

void BifrostInterface::Refresh() {
  if (!controls_) return;
  const auto state = host_ ? host_->Status() : State::Stopped;
  const auto endpoint = host_ ? host_->Endpoint() : std::string();
  const auto hostDiag = host_ ? host_->Diagnostic() : std::string();
  const auto& diag = !hostDiag.empty() ? hostDiag : startupDiagnostic_;
  controls_->state.SetText(Text(std::string("State: ") + StateText(state)));
  controls_->spool.SetText(Text("Endpoint: " + (!endpoint.empty() ? endpoint : std::string("created on Start"))));
  controls_->processed.SetText(Text(
    "Processed: " + std::to_string(host_ ? host_->Processed() : 0) +
    "  |  Clients: " + std::to_string(host_ ? host_->ClientCount() : 0)));
  controls_->diagnostic.SetText(Text(diag));
  controls_->autoStart.SetChecked(ReadAutoStartSetting());
  controls_->start.Enable(state == State::Stopped);
  controls_->stop.Enable(state == State::Idle || state == State::Executing);
}

BifrostInterface::Controls::Controls(BifrostInterface& owner) {
  version.SetText(Text(std::string(generated::kDisplayName) + " " + generated::kVersion));
  autoStart.SetText("Auto-start on PixInsight launch");
  autoStart.SetChecked(owner.ReadAutoStartSetting());
  autoStart.OnClick((pcl::Button::click_event_handler)&BifrostInterface::OnButton, owner);
  start.SetText("Start");
  stop.SetText("Stop");
  start.OnClick((pcl::Button::click_event_handler)&BifrostInterface::OnButton, owner);
  stop.OnClick((pcl::Button::click_event_handler)&BifrostInterface::OnButton, owner);
  actions.SetSpacing(8);
  actions.Add(start);
  actions.Add(stop);
  layout.SetMargin(10);
  layout.SetSpacing(8);
  layout.Add(version);
  layout.Add(state);
  layout.Add(spool);
  layout.Add(processed);
  layout.Add(diagnostic);
  layout.Add(autoStart);
  layout.Add(actions);
  owner.SetSizer(layout);
  owner.AdjustToContents();
  owner.SetFixedHeight();
}

} // namespace bifrost
