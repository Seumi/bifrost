#include "HostLifecycle.h"
#include "BifrostScripts.h"
#include "core/SessionId.h"

#include <pcl/File.h>
#include <pcl/MetaModule.h>
#include <pcl/Variant.h>
#include <pcl/Version.h>
#include <pcl/api/APIInterface.h>

#include <cstdlib>
#include <stdexcept>
#include <utility>

#ifdef _WIN32
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#else
#include <unistd.h>
#endif

namespace bifrost {
namespace {

std::uint64_t HostInteger(const char* expression) {
  const auto value = pcl::Module->EvaluateScript(expression, "JavaScript").ToString().ToUTF8();
  const auto integer = std::stoull(value.c_str());
  if (integer == 0) throw std::runtime_error("Invalid PixInsight host identity");
  return integer;
}

std::uint64_t HostVersionCode() {
  const int nativeVersion = pcl::PixInsightVersion::Number();
  if (nativeVersion > 0) return static_cast<std::uint64_t>(nativeVersion);
  return HostInteger("String(CoreApplication.versionMajor*1000000+CoreApplication.versionMinor*1000+CoreApplication.versionRelease)");
}

std::uint64_t HostInstanceSlot() {
  if (pcl::API != nullptr && pcl::API->Global != nullptr && pcl::API->Global->ApplicationInstanceSlot != nullptr) {
    const int slot = (*pcl::API->Global->ApplicationInstanceSlot)(pcl::ModuleHandle());
    if (slot > 0) return static_cast<std::uint64_t>(slot);
  }
  return HostInteger("String(CoreApplication.instance)");
}

std::uint64_t ProcessId() {
#ifdef _WIN32
  return ::GetCurrentProcessId();
#else
  return static_cast<std::uint64_t>(::getpid());
#endif
}

std::filesystem::path BifrostHomeDir() {
  auto root = PathFromUtf8(pcl::File::HomeDirectory().ToUTF8().c_str()) / ".bifrost";
#ifdef _WIN32
  const wchar_t* overrideRoot = ::_wgetenv(L"BIFROST_HOME");
  if (!overrideRoot || !*overrideRoot) overrideRoot = ::_wgetenv(L"SOTHIS_BIFROST_HOME");
  if (overrideRoot && *overrideRoot) root = std::filesystem::path(overrideRoot);
#else
  const char* overrideRoot = std::getenv("BIFROST_HOME");
  if (!overrideRoot || !*overrideRoot) overrideRoot = std::getenv("SOTHIS_BIFROST_HOME");
  if (overrideRoot && *overrideRoot) root = PathFromUtf8(overrideRoot);
#endif
  return root;
}

} // namespace

HostLifecycle::HostLifecycle(std::function<void()> changed) : changed_(std::move(changed)) {}

HostLifecycle::~HostLifecycle() {
  changed_ = {};
  try { Stop(); } catch (...) {
    activityGuard_.reset();
    if (server_) { try { server_->Stop(); } catch (...) {} }
  }
}

void HostLifecycle::Start() {
  if (Status() != State::Stopped) return;
  diagnostic_.clear();
  try {
    const auto hostVersion = HostVersionCode();
    if (hostVersion < generated::kMinimumHostCode) {
      throw std::runtime_error("PixInsight host version is below the supported 1.9.2 baseline");
    }
    identity_ = {HostInstanceSlot(), ProcessId(), NewSessionId()};
    executor_ = std::make_unique<PjsrExecutor>(identity_);

    RuntimeMetadata meta;
    meta.protocol = generated::kProtocol;
    meta.version = generated::kVersion;
    meta.buildId = generated::kBuildId;
    meta.instanceId = identity_.instanceId;
    meta.pid = identity_.pid;
    meta.sessionId = identity_.sessionId;
    meta.operationsJson = generated::kOperationsJson;

    server_ = std::make_unique<IpcServer>(
      BifrostHomeDir(),
      std::move(meta),
      [this](const QueuedRequest& req) { return executor_->Execute(req); },
      [this](std::string_view resp, std::string_view id) { return executor_->ValidateResponse(resp, id); });
    server_->Start();
  } catch (const std::exception& error) {
    diagnostic_ = error.what();
    throw;
  }

  try {
    activityGuard_ = std::make_unique<MacActivityGuard>();
    if (!timer_) {
      timer_ = std::make_unique<pcl::Timer>();
      // 5ms lock-free atomic check: ~0% CPU and zero syscalls when idle, ~2-3ms wakeup on incoming IPC request.
      timer_->SetInterval(0.005);
      timer_->SetPeriodic(true);
      timer_->OnTimer((pcl::Timer::timer_event_handler)&HostLifecycle::OnTimer, *this);
    }
    timer_->Start();
  } catch (...) {
    if (timer_) { try { timer_->Stop(); } catch (...) {} }
    activityGuard_.reset();
    server_->Stop();
    throw;
  }
  if (changed_) changed_();
}

void HostLifecycle::Stop() {
  if (timer_) timer_->Stop();
  const bool busy = server_ && server_->Status() == State::Executing;
  if (!busy) activityGuard_.reset();
  if (server_) server_->Stop();
  if (changed_) changed_();
}

State HostLifecycle::Status() const {
  return server_ ? server_->Status() : State::Stopped;
}

std::string HostLifecycle::Endpoint() const {
  return server_ ? server_->Endpoint() : std::string();
}

std::size_t HostLifecycle::Processed() const {
  return server_ ? server_->Processed() : 0;
}

std::size_t HostLifecycle::ClientCount() const {
  return server_ ? server_->ClientCount() : 0;
}

std::string HostLifecycle::Diagnostic() const {
  return !diagnostic_.empty() ? diagnostic_ : server_ ? server_->LastError() : std::string();
}

void HostLifecycle::OnTimer(pcl::Timer& sender) {
  if (!timer_ || &sender != timer_.get() || !server_ || Status() == State::Stopped) return;
  const std::size_t currentClients = server_->ClientCountFast();
  const bool clientsChanged = currentClients != lastReportedClients_;
  if (clientsChanged) lastReportedClients_ = currentClients;
  if (!server_->HasPending()) {
    if (clientsChanged && changed_) changed_();
    return;
  }

  bool didWork = clientsChanged;
  try {
    // Drain up to 8 queued IPC requests per GUI timer tick without waiting another tick.
    for (int drained = 0; drained < 8 && Status() == State::Idle; ++drained) {
      if (!server_->DrainOne()) break;
      didWork = true;
    }
    if (Status() == State::Stopped) {
      timer_->Stop();
      activityGuard_.reset();
    }
  } catch (const std::exception& error) {
    diagnostic_ = error.what();
    didWork = true;
  } catch (...) {
    diagnostic_ = "Unknown exception while draining Bifrost IPC queue";
    didWork = true;
  }
  if (didWork && changed_) changed_();
}

} // namespace bifrost
