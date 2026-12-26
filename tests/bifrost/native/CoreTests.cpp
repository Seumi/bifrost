#include "runtime/bifrost/native/core/IpcServer.h"
#include "runtime/bifrost/native/core/ScientificMetrics.h"
#include "runtime/bifrost/native/core/SessionId.h"
#include "runtime/bifrost/native/core/StarArtifactAudit.h"

#include <atomic>
#include <cassert>
#include <chrono>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <stdexcept>
#include <string>
#include <thread>
#include <vector>

#ifdef _WIN32
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#else
#include <poll.h>
#include <sys/socket.h>
#include <sys/un.h>
#include <unistd.h>
#endif

namespace fs = std::filesystem;

namespace {

fs::path MakeRoot(const std::string& name) {
  const auto stamp = std::chrono::steady_clock::now().time_since_epoch().count();
  fs::path root = fs::temp_directory_path() / ("bf-core-" + name + "-" + std::to_string(stamp));
  fs::remove_all(root);
  return root;
}

bifrost::RuntimeMetadata MakeMeta(std::uint64_t instanceId = 1) {
  bifrost::RuntimeMetadata meta;
  meta.protocol = "bifrost/2";
  meta.version = "0.2.0.1";
  meta.buildId = "core-test";
  meta.instanceId = instanceId;
  meta.pid = 4242;
  meta.sessionId = "0123456789abcdef0123456789abcdef";
  meta.operationsJson = "[\"runtime.describe\",\"script.evaluate\"]";
  return meta;
}

std::string SuccessJson(std::string_view id, int value = 42) {
  return "{\"protocol\":\"bifrost/2\",\"id\":\"" + std::string(id) +
         "\",\"outcome\":\"succeeded\",\"execution\":\"finished\",\"data\":{\"value\":" +
         std::to_string(value) + "}}";
}

bool ValidateTestResponse(std::string_view src, std::string_view id) {
  const std::string s(src);
  return s.find("\"protocol\":\"bifrost/2\"") != std::string::npos &&
         s.find("\"id\":\"" + std::string(id) + "\"") != std::string::npos &&
         (s.find("\"outcome\":\"succeeded\"") != std::string::npos ||
          s.find("\"outcome\":\"failed\"") != std::string::npos ||
          s.find("\"outcome\":\"unknown\"") != std::string::npos);
}

void AssertContains(const std::string& text, const std::string& needle) {
  if (text.find(needle) == std::string::npos) {
    std::cerr << "Assertion failed: expected [" << needle << "] inside [" << text << "]\n";
    assert(false);
  }
}

class TestSocket {
public:
  explicit TestSocket(const std::string& endpoint) {
#ifdef _WIN32
    const std::wstring wide(endpoint.begin(), endpoint.end());
    for (int i = 0; i < 50; ++i) {
      pipe_ = ::CreateFileW(wide.c_str(), GENERIC_READ | GENERIC_WRITE, 0, nullptr, OPEN_EXISTING, 0, nullptr);
      if (pipe_ != INVALID_HANDLE_VALUE) break;
      std::this_thread::sleep_for(std::chrono::milliseconds(10));
    }
    if (pipe_ == INVALID_HANDLE_VALUE) throw std::runtime_error("Connect failed");
#else
    fd_ = ::socket(AF_UNIX, SOCK_STREAM, 0);
    assert(fd_ >= 0);
    sockaddr_un addr{};
    addr.sun_family = AF_UNIX;
    assert(endpoint.size() < sizeof(addr.sun_path));
    std::memcpy(addr.sun_path, endpoint.data(), endpoint.size());
    addr.sun_path[endpoint.size()] = '\0';
    int rc = -1;
    for (int i = 0; i < 50; ++i) {
      rc = ::connect(fd_, reinterpret_cast<sockaddr*>(&addr), sizeof(addr));
      if (rc == 0) break;
      std::this_thread::sleep_for(std::chrono::milliseconds(10));
    }
    if (rc != 0) throw std::runtime_error("UDS connect failed");
#endif
  }

  ~TestSocket() { Close(); }

  void Close() {
#ifdef _WIN32
    if (pipe_ != INVALID_HANDLE_VALUE) { ::CloseHandle(pipe_); pipe_ = INVALID_HANDLE_VALUE; }
#else
    if (fd_ >= 0) { ::close(fd_); fd_ = -1; }
#endif
  }

  void SendLine(const std::string& json) {
    const std::string payload = json + "\n";
#ifdef _WIN32
    DWORD written = 0;
    const BOOL ok = ::WriteFile(pipe_, payload.data(), static_cast<DWORD>(payload.size()), &written, nullptr);
    assert(ok && written == payload.size());
#else
    std::size_t off = 0;
    while (off < payload.size()) {
      const ssize_t n = ::write(fd_, payload.data() + off, payload.size() - off);
      assert(n > 0);
      off += static_cast<std::size_t>(n);
    }
#endif
  }

  std::string ReadLine(int timeoutMs = 2000) {
    const auto deadline = std::chrono::steady_clock::now() + std::chrono::milliseconds(timeoutMs);
    while (true) {
      const auto nl = buf_.find('\n');
      if (nl != std::string::npos) {
        std::string line = buf_.substr(0, nl);
        buf_.erase(0, nl + 1);
        return line;
      }
      const auto now = std::chrono::steady_clock::now();
      if (now >= deadline) throw std::runtime_error("ReadLine timed out");
      char chunk[4096];
#ifdef _WIN32
      DWORD avail = 0;
      if (!::PeekNamedPipe(pipe_, nullptr, 0, nullptr, &avail, nullptr)) {
        const DWORD err = ::GetLastError();
        if (err == ERROR_BROKEN_PIPE || err == ERROR_PIPE_NOT_CONNECTED) {
          throw std::runtime_error("Pipe closed");
        }
        std::this_thread::sleep_for(std::chrono::milliseconds(5));
        continue;
      }
      if (avail == 0) {
        std::this_thread::sleep_for(std::chrono::milliseconds(5));
        continue;
      }
      DWORD got = 0;
      if (!::ReadFile(pipe_, chunk, sizeof(chunk), &got, nullptr) || got == 0)
        throw std::runtime_error("Pipe closed");
      buf_.append(chunk, got);
#else
      const auto rem = std::chrono::duration_cast<std::chrono::milliseconds>(deadline - now).count();
      pollfd pfd{fd_, POLLIN, 0};
      const int ready = ::poll(&pfd, 1, static_cast<int>(rem));
      if (ready <= 0) throw std::runtime_error("ReadLine poll timeout");
      const ssize_t got = ::read(fd_, chunk, sizeof(chunk));
      if (got <= 0) throw std::runtime_error("Socket closed (EOF)");
      buf_.append(chunk, static_cast<std::size_t>(got));
#endif
    }
  }

private:
#ifdef _WIN32
  HANDLE pipe_ = INVALID_HANDLE_VALUE;
#else
  int fd_ = -1;
#endif
  std::string buf_;
};

void WaitForPending(const bifrost::IpcServer& server, int timeoutMs = 1000) {
  const auto deadline = std::chrono::steady_clock::now() + std::chrono::milliseconds(timeoutMs);
  while (!server.HasPending() && std::chrono::steady_clock::now() < deadline) {
    std::this_thread::sleep_for(std::chrono::milliseconds(2));
  }
}

void TestSafeIdsAndSessionEncoding() {
  assert(bifrost::IsSafeCommandId("ABC_xyz-012"));
  assert(!bifrost::IsSafeCommandId(""));
  assert(!bifrost::IsSafeCommandId("bad.id"));
  assert(!bifrost::IsSafeCommandId(std::string("bad") + static_cast<char>(0xe9)));
  assert(!bifrost::IsSafeCommandId(std::string(129, 'a')));

  const std::array<std::uint32_t, 4> words{0, 1, 0xdeadbeef, 0xffffffff};
  assert(bifrost::EncodeSessionId(words) == "0000000000000001deadbeefffffffff");
  const auto generated = bifrost::NewSessionId();
  assert(generated.size() == 32);
  for (const auto c : generated) assert((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'));
}

void TestExclusiveSlotLockAndDescriptorLifecycle() {
  const auto root = MakeRoot("lock");
  bifrost::IpcServer first(root, MakeMeta(1), [](const bifrost::QueuedRequest& r) { return SuccessJson(r.id); }, ValidateTestResponse);
  first.Start();
  assert(fs::exists(first.DescriptorPath()));

  bifrost::IpcServer second(root, MakeMeta(1), [](const bifrost::QueuedRequest& r) { return SuccessJson(r.id); }, ValidateTestResponse);
  bool threw = false;
  try { second.Start(); } catch (...) { threw = true; }
  assert(threw);

  first.Stop();
  assert(!fs::exists(first.DescriptorPath()));

  second.Start();
  second.Stop();
  fs::remove_all(root);
}

void TestHelloRoundTripFifoAndIdempotency() {
  const auto root = MakeRoot("roundtrip");
  int execCount = 0;
  bifrost::IpcServer server(
    root, MakeMeta(1),
    [&](const bifrost::QueuedRequest& req) {
      ++execCount;
      return SuccessJson(req.id, execCount * 10);
    },
    ValidateTestResponse);
  server.Start();

  TestSocket sock(server.Endpoint());
  const auto hello = sock.ReadLine();
  AssertContains(hello, "\"type\":\"hello\"");
  AssertContains(hello, "\"protocol\":\"bifrost/2\"");

  const std::string req1 = "{\"type\":\"request\",\"protocol\":\"bifrost/2\",\"id\":\"r1\",\"sessionId\":\"0123456789abcdef0123456789abcdef\",\"operation\":\"script.evaluate\",\"arguments\":{\"n\":1}}";
  const std::string req2 = "{\"type\":\"request\",\"protocol\":\"bifrost/2\",\"id\":\"r2\",\"sessionId\":\"0123456789abcdef0123456789abcdef\",\"operation\":\"script.evaluate\",\"arguments\":{\"n\":2}}";
  sock.SendLine(req1);
  sock.SendLine(req2);

  WaitForPending(server);
  assert(server.DrainOne());
  AssertContains(sock.ReadLine(), "\"event\":\"started\"");
  AssertContains(sock.ReadLine(), "\"value\":10");

  assert(server.DrainOne());
  AssertContains(sock.ReadLine(), "\"event\":\"started\"");
  AssertContains(sock.ReadLine(), "\"value\":20");
  assert(execCount == 2);

  // Duplicate identical ID replays cached response without re-executing.
  sock.SendLine(req1);
  AssertContains(sock.ReadLine(), "\"value\":10");
  assert(execCount == 2);

  // Conflicting payload for the same ID is rejected immediately with ID_CONFLICT.
  const std::string conflict = "{\"type\":\"request\",\"protocol\":\"bifrost/2\",\"id\":\"r1\",\"sessionId\":\"0123456789abcdef0123456789abcdef\",\"operation\":\"script.evaluate\",\"arguments\":{\"n\":999}}";
  sock.SendLine(conflict);
  const auto conflictResp = sock.ReadLine();
  AssertContains(conflictResp, "\"ID_CONFLICT\"");
  AssertContains(conflictResp, "\"execution\":\"not_started\"");

  // Out-of-band ping and status work without DrainOne().
  sock.SendLine("{\"type\":\"ping\"}");
  AssertContains(sock.ReadLine(), "\"type\":\"pong\"");

  sock.SendLine("{\"type\":\"status\",\"id\":\"r2\",\"consume\":true}");
  const auto st = sock.ReadLine();
  AssertContains(st, "\"state\":\"completed\"");
  AssertContains(st, "\"value\":20");

  sock.SendLine("{\"type\":\"status\",\"id\":\"r2\"}");
  AssertContains(sock.ReadLine(), "\"state\":\"not_found\"");

  server.Stop();
  fs::remove_all(root);
}

void TestOutOfBandCancelAndStatusWhileRunning() {
  const auto root = MakeRoot("cancel");
  std::atomic<bool> inExec{false};
  std::atomic<bool> releaseExec{false};
  int executions = 0;

  bifrost::IpcServer server(
    root, MakeMeta(2),
    [&](const bifrost::QueuedRequest& req) {
      ++executions;
      inExec.store(true);
      while (!releaseExec.load()) std::this_thread::sleep_for(std::chrono::milliseconds(5));
      return SuccessJson(req.id, 77);
    },
    ValidateTestResponse);
  server.Start();

  TestSocket sock(server.Endpoint());
  (void)sock.ReadLine(); // hello
  sock.SendLine("{\"type\":\"request\",\"protocol\":\"bifrost/2\",\"id\":\"running1\",\"sessionId\":\"0123456789abcdef0123456789abcdef\",\"operation\":\"script.evaluate\",\"arguments\":{}}");
  sock.SendLine("{\"type\":\"request\",\"protocol\":\"bifrost/2\",\"id\":\"queued2\",\"sessionId\":\"0123456789abcdef0123456789abcdef\",\"operation\":\"script.evaluate\",\"arguments\":{}}");
  WaitForPending(server);

  std::thread mainThread([&] { assert(server.DrainOne()); });
  while (!inExec.load()) std::this_thread::sleep_for(std::chrono::milliseconds(2));

  // Separate client checks out-of-band status & cancel while mainThread is blocked inside executor!
  TestSocket ctrl(server.Endpoint());
  (void)ctrl.ReadLine(); // hello
  ctrl.SendLine("{\"type\":\"status\",\"id\":\"running1\"}");
  AssertContains(ctrl.ReadLine(), "\"state\":\"running\"");

  ctrl.SendLine("{\"type\":\"cancel\",\"id\":\"running1\"}");
  const auto cancelRunning = ctrl.ReadLine();
  AssertContains(cancelRunning, "\"cancelled\":false");
  AssertContains(cancelRunning, "\"state\":\"running\"");

  ctrl.SendLine("{\"type\":\"cancel\",\"id\":\"queued2\"}");
  const auto cancelQueued = ctrl.ReadLine();
  AssertContains(cancelQueued, "\"cancelled\":true");
  AssertContains(cancelQueued, "\"state\":\"cancelled\"");

  releaseExec.store(true);
  mainThread.join();

  // DrainOne finds queue empty (queued2 was cancelled before execution).
  assert(!server.DrainOne());
  assert(executions == 1);

  server.Stop();
  fs::remove_all(root);
}

void TestNestedDrainExceptionAndStopWhileExecuting() {
  const auto root = MakeRoot("edge");
  bifrost::IpcServer* serverPtr = nullptr;
  std::string longUtf8;
  for (int i = 0; i < 1500; ++i) longUtf8 += "\xe5\xbd\xa9";

  bifrost::IpcServer server(
    root, MakeMeta(3),
    [&](const bifrost::QueuedRequest& req) -> std::string {
      // Nested DrainOne must safely no-op.
      assert(!serverPtr->DrainOne());
      if (req.id == "boom") throw std::runtime_error(longUtf8);
      if (req.id == "stopme") {
        serverPtr->Stop();
        assert(serverPtr->Status() == bifrost::State::Stopping);
        return SuccessJson(req.id, 99);
      }
      return SuccessJson(req.id, 55);
    },
    ValidateTestResponse);
  serverPtr = &server;
  server.Start();

  TestSocket sock(server.Endpoint());
  (void)sock.ReadLine(); // hello
  sock.SendLine("{\"type\":\"request\",\"protocol\":\"bifrost/2\",\"id\":\"boom\",\"sessionId\":\"0123456789abcdef0123456789abcdef\",\"operation\":\"script.evaluate\",\"arguments\":{}}");
  sock.SendLine("{\"type\":\"request\",\"protocol\":\"bifrost/2\",\"id\":\"stopme\",\"sessionId\":\"0123456789abcdef0123456789abcdef\",\"operation\":\"script.evaluate\",\"arguments\":{}}");
  sock.SendLine("{\"type\":\"request\",\"protocol\":\"bifrost/2\",\"id\":\"afterstop\",\"sessionId\":\"0123456789abcdef0123456789abcdef\",\"operation\":\"script.evaluate\",\"arguments\":{}}");
  WaitForPending(server);

  assert(server.DrainOne());
  AssertContains(sock.ReadLine(), "\"event\":\"started\"");
  AssertContains(sock.ReadLine(), "\"UNKNOWN_OUTCOME\"");
  const auto diag = server.LastError();
  assert(!diag.empty() && diag.size() <= 4096);
  assert((static_cast<unsigned char>(diag[0]) & 0xC0) != 0x80);

  assert(server.DrainOne());
  assert(server.Status() == bifrost::State::Stopped);
  assert(!fs::exists(server.DescriptorPath()));
  AssertContains(sock.ReadLine(), "\"event\":\"started\"");
  AssertContains(sock.ReadLine(), "\"value\":99");
  AssertContains(sock.ReadLine(), "\"RUNTIME_STOPPING\"");

  fs::remove_all(root);
}

void TestStarPostProcessingAuditDetectors() {
  constexpr int W = 80;
  constexpr int H = 80;
  constexpr double cx = 40.0;
  constexpr double cy = 40.0;
  const std::vector<bifrost::StarAuditCandidate> oneStar{{cx, cy, 3.0, 0.85, 50.0}};

  // 1) Clean warm-white Gaussian star: zero false positives across all 5 defect types.
  {
    const auto res = bifrost::AnalyzeStarArtifacts(W, H, 3, oneStar, [&](int x, int y, int ch) {
      const double r = std::hypot(x - cx, y - cy);
      const double g = std::exp(-0.5 * (r / 1.35) * (r / 1.35));
      const double bg = 0.12;
      const double scale = ch == 0 ? 0.72 : (ch == 1 ? 0.66 : 0.56);
      return std::clamp(bg + scale * g, 0.0, 1.0);
    });
    assert(res.starCount == 1);
    assert(res.clippedPct == 0.0);
    assert(res.darkRingPct == 0.0);
    assert(res.colorFringePct == 0.0);
    assert(res.chromaBlotchPct == 0.0);
    assert(res.nonPlanckianPct == 0.0);
    assert(res.hardEdgePct == 0.0);
    assert(!res.worstStars.empty() && res.worstStars[0].kind == "healthy");
  }

  // 2) Star with deconvolution dark ring moat around r = 4..6 px.
  {
    const auto res = bifrost::AnalyzeStarArtifacts(W, H, 3, oneStar, [&](int x, int y, int ch) {
      (void)ch;
      const double r = std::hypot(x - cx, y - cy);
      const double bg = 0.18;
      const double core = 0.70 * std::exp(-0.5 * (r / 1.25) * (r / 1.25));
      const double moat = -0.075 * std::exp(-0.5 * ((r - 4.8) / 1.1) * ((r - 4.8) / 1.1));
      return std::clamp(bg + core + moat, 0.0, 1.0);
    });
    assert(res.starCount == 1);
    assert(res.darkRingPct == 100.0);
    assert(res.worstDarkRingDepth > 0.04);
    assert(!res.worstStars.empty() && res.worstStars[0].kind == "dark_ring");
  }

  // 3) Clipped flat-top white core with strong magenta outer ring (classic narrowband SHO artifact).
  {
    const auto res = bifrost::AnalyzeStarArtifacts(W, H, 3, oneStar, [&](int x, int y, int ch) {
      const double r = std::hypot(x - cx, y - cy);
      const double bg = 0.10;
      const double core = r <= 2.2 ? 1.0 : 0.0;
      const double halo = 0.55 * std::exp(-0.5 * ((r - 3.6) / 1.4) * ((r - 3.6) / 1.4));
      const double cMult = ch == 1 ? 0.08 : 1.0;  // G depleted -> vivid magenta ring
      return std::clamp(std::max(core, bg + halo * cMult), 0.0, 1.0);
    });
    assert(res.starCount == 1);
    assert(res.clippedPct == 100.0);
    assert(res.bleachedCorePct == 100.0);
    assert(res.colorFringePct == 100.0);
    assert(res.dominantFringe == "magenta" || res.dominantFringe == "purple");
    assert(res.magentaStarPct == 100.0);
    assert(res.nonPlanckianPct == 100.0);
  }

  // 4) Star with azimuthal rainbow/red-green chroma blotches around halo.
  {
    const auto res = bifrost::AnalyzeStarArtifacts(W, H, 3, oneStar, [&](int x, int y, int ch) {
      const double dx = x - cx, dy = y - cy;
      const double r = std::hypot(dx, dy);
      const double bg = 0.10;
      const double core = 0.68 * std::exp(-0.5 * (r / 2.2) * (r / 2.2));
      double rVal = bg + core;
      double gVal = bg + core;
      double bVal = bg + core;
      if (r >= 2.0 && r <= 5.5) {
        if (dx >= 0.0) { rVal += 0.25; gVal -= 0.06; }
        else { gVal += 0.25; rVal -= 0.06; }
      }
      const double v = ch == 0 ? rVal : (ch == 1 ? gVal : bVal);
      return std::clamp(v, 0.0, 1.0);
    });
    assert(res.starCount == 1);
    assert(res.chromaBlotchPct == 100.0);
    assert(res.meanAzimChromaStd > 0.07);
  }

  // 5) Pasted-on hard-cutout cliff star + JSON serialization sanity check.
  {
    const auto res = bifrost::AnalyzeStarArtifacts(W, H, 3, oneStar, [&](int x, int y, int ch) {
      (void)ch;
      const double r = std::hypot(x - cx, y - cy);
      return r <= 2.4 ? 0.92 : 0.10;
    });
    assert(res.starCount == 1);
    assert(res.hardEdgePct == 100.0);
    const std::string json = bifrost::SerializeStarPostAuditJson(res);
    AssertContains(json, "\"precision\":\"float32\"");
    AssertContains(json, "\"hardEdgePct\":100");
    AssertContains(json, "\"radialR\":[");
  }
}

void TestScientificMetricsEngines() {
  using bifrost::PlanarFloatImage;
  constexpr double kPi = 3.14159265358979323846;

  // 1) Noise spectrum: 26px dark-pit detection + baseline 4-12px texture wipeout alert
  {
    const int W = 192, H = 192;
    PlanarFloatImage base{W, H, 1, std::vector<float>(W * H, 0.30f)};
    PlanarFloatImage smoothed{W, H, 1, std::vector<float>(W * H, 0.30f)};
    PlanarFloatImage mottled{W, H, 1, std::vector<float>(W * H, 0.30f)};
    for (int y = 0; y < H; ++y) {
      for (int x = 0; x < W; ++x) {
        const float tex = 0.045f * std::sin(2.0f * static_cast<float>(kPi) * x / 7.0f) *
                          std::sin(2.0f * static_cast<float>(kPi) * y / 7.0f);
        const float pit = -0.10f * std::sin(2.0f * static_cast<float>(kPi) * x / 28.0f) *
                          std::sin(2.0f * static_cast<float>(kPi) * y / 28.0f);
        base.data[y * W + x] = std::clamp(0.30f + tex, 0.0f, 1.0f);
        smoothed.data[y * W + x] = std::clamp(0.30f + tex * 0.25f, 0.0f, 1.0f); // 75% texture drop
        mottled.data[y * W + x] = std::clamp(0.30f + pit, 0.0f, 1.0f);
      }
    }
    const std::string pitJson = bifrost::sci::ComputeNoiseSpectrumJson(
        mottled, "mottled", {0, 0, W, H}, "roi", false, 0.0, 0.5);
    AssertContains(pitJson, "\"darkPitRisk\":true");
    AssertContains(pitJson, "\"verdict\":\"mottled-dark-pits\"");

    const std::string retJson = bifrost::sci::ComputeNoiseSpectrumJson(
        smoothed, "smoothed", {0, 0, W, H}, "roi", false, 0.0, 0.5, &base, "base");
    AssertContains(retJson, "\"overSmoothingAlert\":true");
    AssertContains(retJson, "\"overSmoothedRisk\":true");
  }

  // 2) Colorimetry: muddy mid-dark olive + highlight washout + abrupt color cliff
  {
    const int W = 96, H = 96;
    PlanarFloatImage img{W, H, 3, std::vector<float>(W * H * 3, 0.0f)};
    const std::size_t plane = W * H;
    for (int y = 0; y < H; ++y) {
      for (int x = 0; x < W; ++x) {
        const std::size_t i = static_cast<std::size_t>(y * W + x);
        if (y < 48) {
          // Muddy mid-dark olive/yellow-brown (L* ~ 32, low purity)
          img.data[i] = 0.34f; img.data[plane + i] = 0.31f; img.data[2 * plane + i] = 0.22f;
        } else if (x < 48) {
          // Vivid midtone red -> next to vivid cyan (creates sharp hue discontinuity cliff)
          img.data[i] = (x % 2 == 0) ? 0.85f : 0.10f;
          img.data[plane + i] = (x % 2 == 0) ? 0.12f : 0.82f;
          img.data[2 * plane + i] = (x % 2 == 0) ? 0.12f : 0.85f;
        } else {
          // Washed-out bleached highlight (L* ~ 92, C* ~ 2)
          img.data[i] = 0.93f; img.data[plane + i] = 0.92f; img.data[2 * plane + i] = 0.91f;
        }
      }
    }
    const std::string colJson = bifrost::sci::ComputeColorSpectrumJson(img, "muddy", {0, 0, W, H}, true);
    AssertContains(colJson, "\"muddyChromaIndexPct\":");
    AssertContains(colJson, "\"chromaByLuminance\":[");
    AssertContains(colJson, "Muddy-Chroma Index");
    AssertContains(colJson, "Hue discontinuity");
  }

  // 3) Diff audit: dark ringing detection + Ha truth correlation
  {
    const int W = 128, H = 128;
    PlanarFloatImage base{W, H, 1, std::vector<float>(W * H, 0.12f)};
    PlanarFloatImage candRing{W, H, 1, std::vector<float>(W * H, 0.12f)};
    PlanarFloatImage truth{W, H, 1, std::vector<float>(W * H, 0.12f)};
    for (int y = 0; y < H; ++y) {
      for (int x = 0; x < W; ++x) {
        const double r = std::hypot(x - 64.0, y - 64.0);
        const float neb = 0.25f * std::exp(-static_cast<float>(r * r) / (2.0f * 26.0f * 26.0f));
        const float fil = 0.06f * std::sin(2.0f * static_cast<float>(kPi) * x / 10.0f) * (r < 32.0 ? 1.0f : 0.0f);
        const float star = r < 4.0 ? 0.75f * std::exp(-static_cast<float>(r * r) / 4.5f) : 0.0f;
        const float ringDip = (r >= 2.5 && r <= 5.5) ? -0.07f : 0.0f;
        base.data[y * W + x] = std::clamp(0.12f + neb + star, 0.0f, 1.0f);
        candRing.data[y * W + x] = std::clamp(0.12f + neb + fil + star + ringDip, 0.0f, 1.0f);
        truth.data[y * W + x] = std::clamp(0.12f + neb + fil * 2.0f, 0.0f, 1.0f);
      }
    }
    const std::string diffJson = bifrost::sci::ComputeDiffAuditJson(base, candRing, "base", "cand", {0, 0, W, H}, &truth, "Ha");
    AssertContains(diffJson, "\"ringingRisk\":\"high\"");
    AssertContains(diffJson, "\"truthCorrelation\":");
  }

  // 4) Channel regression: PCS continuum slope recovery k=0.25 under strong emission blob
  {
    std::vector<double> xVals, yVals;
    xVals.reserve(20000); yVals.reserve(20000);
    for (int i = 0; i < 20000; ++i) {
      const double x = 0.05 + 0.50 * (static_cast<double>(i % 100) / 100.0);
      // 30% of pixels have strong positive Ha nebula emission excess (+0.20)
      const double emission = (i % 10 < 3) ? 0.20 : 0.0;
      const double noise = ((i * 73) % 19 - 9) * 0.0002;
      const double y = 0.02 + 0.25 * (x - 0.05) + emission + noise;
      xVals.push_back(x);
      yVals.push_back(y);
    }
    const std::string regJson = bifrost::sci::ComputeChannelRegressionJson(xVals, yVals, "Ha", "R", "pcs_continuum", {0, 0, 200, 100});
    AssertContains(regJson, "\"slopeK\":0.25");
    AssertContains(regJson, "\"pixelMathExpression\":\"$T - ");
  }

  // 5) Artifact scan: satellite diagonal trail + 36px bright star halo
  {
    const int W = 320, H = 320;
    PlanarFloatImage img{W, H, 1, std::vector<float>(W * H, 0.10f)};
    for (int y = 0; y < H; ++y) {
      for (int x = 0; x < W; ++x) {
        const float noise = static_cast<float>(((x * 131 + y * 977) % 23) - 11) * 0.0003f;
        float v = 0.10f + noise;
        // Inject thin diagonal satellite trail from (20, 60) -> (300, 200)
        const double distLine = std::abs((200.0 - 60.0) * x - (300.0 - 20.0) * y + 300.0 * 60.0 - 200.0 * 20.0) /
                                std::hypot(280.0, 140.0);
        if (distLine < 1.2 && x >= 20 && x <= 300) v += 0.045f;
        // Inject bright star at (160, 160) with a 36px OIII optical halo plateau (+0.035)
        const double r = std::hypot(x - 160.0, y - 160.0);
        v += 0.85f * std::exp(-static_cast<float>(r * r) / 5.0f);
        if (r >= 16.0 && r <= 38.0) v += 0.035f;
        img.data[y * W + x] = std::clamp(v, 0.0f, 1.0f);
      }
    }
    const std::string artJson = bifrost::sci::ComputeArtifactScanJson(img, "test_art", 4, 6.0, 4, 80);
    AssertContains(artJson, "\"trailCount\":1");
    AssertContains(artJson, "\"haloStarCount\":1");
    AssertContains(artJson, "\"verdict\":\"trails-and-halos\"");
  }
}

} // namespace

int main() {
  try {
    TestSafeIdsAndSessionEncoding();
    TestExclusiveSlotLockAndDescriptorLifecycle();
    TestHelloRoundTripFifoAndIdempotency();
    TestOutOfBandCancelAndStatusWhileRunning();
    TestNestedDrainExceptionAndStopWhileExecuting();
    TestStarPostProcessingAuditDetectors();
    TestScientificMetricsEngines();
    std::cout << "CoreTests passed\n";
    return 0;
  } catch (const std::exception& ex) {
    std::cerr << "CoreTests failed with exception: " << ex.what() << "\n";
    return 1;
  }
}
