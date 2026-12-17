#pragma once

#include <atomic>
#include <cstddef>
#include <cstdint>
#include <deque>
#include <filesystem>
#include <functional>
#include <mutex>
#include <optional>
#include <string>
#include <string_view>
#include <thread>
#include <unordered_map>
#include <vector>

namespace bifrost {

enum class State { Stopped, Idle, Executing, Stopping };

struct RuntimeMetadata {
  std::string protocol;
  std::string version;
  std::string buildId;
  std::uint64_t instanceId = 0;
  std::uint64_t pid = 0;
  std::string sessionId;
  std::string operationsJson; // Pre-serialized JSON array, e.g. ["image.list",...]
};

struct QueuedRequest {
  std::string id;
  std::string rawRequestJson;
  std::uint64_t clientId = 0;
};

using RequestExecutor = std::function<std::string(const QueuedRequest&)>;
using ResponseValidator = std::function<bool(std::string_view responseJson, std::string_view expectedId)>;

bool IsSafeCommandId(std::string_view id);
std::string JsonEscapeString(std::string_view text);
std::string Utf8Path(const std::filesystem::path& path);
std::filesystem::path PathFromUtf8(std::string_view utf8);
std::string TruncateUtf8Bytes(std::string_view text, std::size_t maxBytes);

// Cross-platform local stream IPC server (Unix Domain Socket on macOS/Linux, Named Pipe on Windows)
// using NDJSON framing over a single-consumer main-thread execution queue and out-of-band control frames.
class IpcServer final {
public:
  static constexpr std::size_t kMaxFrameBytes = 64 * 1024 * 1024; // 64 MiB
  static constexpr std::size_t kMaxClients = 32;
  static constexpr std::size_t kMaxRetainedReceipts = 256;

  IpcServer(
    std::filesystem::path homeDir,
    RuntimeMetadata metadata,
    RequestExecutor executor,
    ResponseValidator validator);
  ~IpcServer();

  IpcServer(const IpcServer&) = delete;
  IpcServer& operator=(const IpcServer&) = delete;

  void Start();
  void Stop();

  // Lock-free hint for main-thread timers (zero syscalls when idle).
  bool HasPending() const noexcept { return hasPending_.load(std::memory_order_acquire); }
  std::size_t ClientCountFast() const noexcept { return clientCount_.load(std::memory_order_acquire); }

  // Execute at most one queued request synchronously on the caller's thread (PixInsight root thread).
  // Reentrant calls while already executing safely return false without blocking or touching queue state.
  bool DrainOne();

  State Status() const;
  std::string Endpoint() const;
  std::string DescriptorPath() const;
  std::string ActiveId() const;
  std::size_t Processed() const;
  std::size_t ClientCount() const;
  std::string LastError() const;

private:
  enum class RecordState { Pending, Running, Completed };

  struct RequestRecord {
    RecordState state = RecordState::Pending;
    std::string rawRequestJson;
    std::string responseJson;
    std::vector<std::uint64_t> waiters;
  };

  struct ClientState {
    std::uint64_t id = 0;
#ifdef _WIN32
    void* pipe = nullptr;
    void* readEvent = nullptr;
    void* writeEvent = nullptr;
    bool reading = false;
    bool writing = false;
    char readChunk[8192]{};
    std::string activeWrite;
#else
    int fd = -1;
#endif
    std::string readBuf;
    std::deque<std::string> writeQueue;
    std::size_t writeOffset = 0;
    bool closing = false;
  };

  void PrepareEndpoints();
  void WriteDescriptorFile();
  void RemoveDescriptorFile() noexcept;
  void CleanupPlatformEndpoints() noexcept;
  void FinishShutdownLocked();
  void IoLoop();
  void WakeIo() noexcept;

  std::string BuildHelloLineLocked() const;
  std::string BuildRuntimeJsonLocked() const;
  std::string MakeErrorResponse(std::string_view id, std::string_view outcome,
                                std::string_view execution, std::string_view code,
                                std::string_view message) const;
  std::string WrapResponseFrame(std::string_view responseJson) const;

  void EnqueueWriteLocked(std::uint64_t clientId, std::string frameLine);
  void HandleLine(std::uint64_t clientId, std::string_view line);
  void PruneCompletedLocked();
  void RecordErrorLocked(std::string_view context, std::string_view detail);

  std::filesystem::path homeDir_;
  std::filesystem::path instancesDir_;
  std::filesystem::path descriptorPath_;
  std::filesystem::path lockPath_;
  std::string endpoint_;
  RuntimeMetadata metadata_;
  RequestExecutor executor_;
  ResponseValidator validator_;

  mutable std::mutex mutex_;
  State state_ = State::Stopped;
  std::string activeId_;
  std::size_t processed_ = 0;
  std::string lastError_;
  std::deque<QueuedRequest> queue_;
  std::unordered_map<std::string, RequestRecord> records_;
  std::deque<std::string> completedOrder_;
  std::unordered_map<std::uint64_t, ClientState> clients_;
  std::uint64_t nextClientId_ = 1;
  bool inDrain_ = false;
  std::atomic<bool> hasPending_{false};
  std::atomic<std::size_t> clientCount_{0};
  std::atomic<bool> ioStop_{false};
  std::thread ioThread_;

#ifdef _WIN32
  void* wakeEvent_ = nullptr;
  void* listenPipe_ = nullptr;
  void* acceptEvent_ = nullptr;
#else
  int lockFd_ = -1;
  int listenFd_ = -1;
  int wakePipe_[2]{-1, -1};
  std::filesystem::path socketFilePath_;
#endif
};

} // namespace bifrost
