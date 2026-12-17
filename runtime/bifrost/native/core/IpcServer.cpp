#include "IpcServer.h"

#include <algorithm>
#include <array>
#include <cctype>
#include <cerrno>
#include <cstdio>
#include <cstring>
#include <fstream>
#include <iomanip>
#include <sstream>
#include <stdexcept>
#include <utility>

#ifdef _WIN32
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#else
#include <fcntl.h>
#include <poll.h>
#include <sys/file.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/un.h>
#include <unistd.h>
#endif

namespace fs = std::filesystem;

namespace bifrost {
namespace {

const char* StateName(State state) {
  switch (state) {
    case State::Stopped: return "stopped";
    case State::Idle: return "idle";
    case State::Executing: return "executing";
    case State::Stopping: return "stopping";
  }
  return "stopped";
}

std::string HexFnv1a64(std::string_view input) {
  std::uint64_t hash = 14695981039346656037ULL;
  for (unsigned char c : input) {
    hash ^= static_cast<std::uint64_t>(c);
    hash *= 1099511628211ULL;
  }
  std::ostringstream os;
  os << std::hex << std::setfill('0') << std::setw(16) << hash;
  return os.str();
}

void EnsurePrivateDirectory(const fs::path& dir) {
  std::error_code ec;
  const auto status = fs::symlink_status(dir, ec);
  if (!ec && status.type() == fs::file_type::symlink) {
    throw std::runtime_error("Refusing symlink directory: " + Utf8Path(dir));
  }
  if (!ec && status.type() == fs::file_type::directory) {
#ifndef _WIN32
    ::chmod(dir.c_str(), 0700);
#endif
    return;
  }
  fs::create_directories(dir);
#ifndef _WIN32
  ::chmod(dir.c_str(), 0700);
#endif
}

void WriteFileAtomically(const fs::path& target, std::string_view content) {
  const fs::path tmp = target.parent_path() / (target.filename().string() + ".tmp");
#ifndef _WIN32
  ::unlink(tmp.c_str());
  const int fd = ::open(tmp.c_str(), O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0600);
  if (fd < 0) throw std::runtime_error("Failed to create temp descriptor: " + std::string(std::strerror(errno)));
  std::size_t written = 0;
  while (written < content.size()) {
    const ssize_t n = ::write(fd, content.data() + written, content.size() - written);
    if (n < 0) {
      if (errno == EINTR) continue;
      const int err = errno;
      ::close(fd);
      ::unlink(tmp.c_str());
      throw std::runtime_error("Failed to write temp descriptor: " + std::string(std::strerror(err)));
    }
    written += static_cast<std::size_t>(n);
  }
  ::close(fd);
  if (::rename(tmp.c_str(), target.c_str()) != 0) {
    const int err = errno;
    ::unlink(tmp.c_str());
    throw std::runtime_error("Failed to publish descriptor: " + std::string(std::strerror(err)));
  }
#else
  std::ofstream out(tmp, std::ios::binary | std::ios::trunc);
  if (!out) throw std::runtime_error("Failed to create temp descriptor");
  out.write(content.data(), static_cast<std::streamsize>(content.size()));
  out.close();
  if (!::MoveFileExW(tmp.wstring().c_str(), target.wstring().c_str(), MOVEFILE_REPLACE_EXISTING)) {
    fs::remove(tmp);
    throw std::runtime_error("Failed to publish descriptor");
  }
#endif
}

// Lightweight top-level JSON field extractor for control-frame routing only.
class TopLevelScanner {
public:
  explicit TopLevelScanner(std::string_view src) : src_(src) {}

  void SkipWs() {
    while (pos_ < src_.size() && std::isspace(static_cast<unsigned char>(src_[pos_]))) ++pos_;
  }

  bool Consume(char ch) {
    SkipWs();
    if (pos_ < src_.size() && src_[pos_] == ch) { ++pos_; return true; }
    return false;
  }

  std::optional<std::string> ReadString() {
    SkipWs();
    if (pos_ >= src_.size() || src_[pos_] != '"') return std::nullopt;
    ++pos_;
    std::string out;
    while (pos_ < src_.size()) {
      char c = src_[pos_++];
      if (c == '"') return out;
      if (c == '\\') {
        if (pos_ >= src_.size()) return std::nullopt;
        char e = src_[pos_++];
        switch (e) {
          case '"': out.push_back('"'); break;
          case '\\': out.push_back('\\'); break;
          case '/': out.push_back('/'); break;
          case 'b': out.push_back('\b'); break;
          case 'f': out.push_back('\f'); break;
          case 'n': out.push_back('\n'); break;
          case 'r': out.push_back('\r'); break;
          case 't': out.push_back('\t'); break;
          case 'u': {
            if (pos_ + 4 > src_.size()) return std::nullopt;
            unsigned code = 0;
            for (int i = 0; i < 4; ++i) {
              char h = src_[pos_++];
              code <<= 4;
              if (h >= '0' && h <= '9') code |= static_cast<unsigned>(h - '0');
              else if (h >= 'a' && h <= 'f') code |= static_cast<unsigned>(h - 'a' + 10);
              else if (h >= 'A' && h <= 'F') code |= static_cast<unsigned>(h - 'A' + 10);
              else return std::nullopt;
            }
            if (code < 0x80) out.push_back(static_cast<char>(code));
            else if (code < 0x800) {
              out.push_back(static_cast<char>(0xC0 | (code >> 6)));
              out.push_back(static_cast<char>(0x80 | (code & 0x3F)));
            } else {
              out.push_back(static_cast<char>(0xE0 | (code >> 12)));
              out.push_back(static_cast<char>(0x80 | ((code >> 6) & 0x3F)));
              out.push_back(static_cast<char>(0x80 | (code & 0x3F)));
            }
            break;
          }
          default: return std::nullopt;
        }
      } else {
        out.push_back(c);
      }
    }
    return std::nullopt;
  }

  bool SkipValue(int depth = 0) {
    if (depth > 64) return false;
    SkipWs();
    if (pos_ >= src_.size()) return false;
    const char c = src_[pos_];
    if (c == '"') return ReadString().has_value();
    if (c == '{') {
      ++pos_;
      if (Consume('}')) return true;
      do {
        if (!ReadString()) return false;
        if (!Consume(':')) return false;
        if (!SkipValue(depth + 1)) return false;
      } while (Consume(','));
      return Consume('}');
    }
    if (c == '[') {
      ++pos_;
      if (Consume(']')) return true;
      do {
        if (!SkipValue(depth + 1)) return false;
      } while (Consume(','));
      return Consume(']');
    }
    if (src_.substr(pos_, 4) == "true") { pos_ += 4; return true; }
    if (src_.substr(pos_, 5) == "false") { pos_ += 5; return true; }
    if (src_.substr(pos_, 4) == "null") { pos_ += 4; return true; }
    if (c == '-' || (c >= '0' && c <= '9')) {
      if (src_[pos_] == '-') ++pos_;
      if (pos_ >= src_.size()) return false;
      while (pos_ < src_.size() && (std::isdigit(static_cast<unsigned char>(src_[pos_])) ||
             src_[pos_] == '.' || src_[pos_] == 'e' || src_[pos_] == 'E' ||
             src_[pos_] == '+' || src_[pos_] == '-')) {
        ++pos_;
      }
      return true;
    }
    return false;
  }

  std::optional<std::string_view> FindRaw(std::string_view wantedKey) {
    pos_ = 0;
    if (!Consume('{')) return std::nullopt;
    if (Consume('}')) return std::nullopt;
    do {
      auto key = ReadString();
      if (!key || !Consume(':')) return std::nullopt;
      SkipWs();
      const std::size_t start = pos_;
      if (!SkipValue()) return std::nullopt;
      const std::size_t end = pos_;
      if (*key == wantedKey) return src_.substr(start, end - start);
    } while (Consume(','));
    return std::nullopt;
  }

private:
  std::string_view src_;
  std::size_t pos_ = 0;
};

std::optional<std::string> ExtractStringField(std::string_view json, std::string_view key) {
  TopLevelScanner scan(json);
  const auto raw = scan.FindRaw(key);
  if (!raw || raw->empty() || (*raw)[0] != '"') return std::nullopt;
  TopLevelScanner val(*raw);
  return val.ReadString();
}

bool ExtractBoolField(std::string_view json, std::string_view key, bool fallback = false) {
  TopLevelScanner scan(json);
  const auto raw = scan.FindRaw(key);
  if (!raw) return fallback;
  if (*raw == "true") return true;
  if (*raw == "false") return false;
  return fallback;
}

#ifndef _WIN32
void SetNonBlockingCloexec(int fd) {
  const int flags = ::fcntl(fd, F_GETFL, 0);
  if (flags >= 0) ::fcntl(fd, F_SETFL, flags | O_NONBLOCK);
  const int fdFlags = ::fcntl(fd, F_GETFD, 0);
  if (fdFlags >= 0) ::fcntl(fd, F_SETFD, fdFlags | FD_CLOEXEC);
#ifdef SO_NOSIGPIPE
  int one = 1;
  ::setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &one, sizeof(one));
#endif
}

ssize_t SendNoSigPipe(int fd, const char* data, std::size_t len) {
#ifdef MSG_NOSIGNAL
  return ::send(fd, data, len, MSG_NOSIGNAL);
#else
  return ::send(fd, data, len, 0);
#endif
}
#endif

} // namespace

bool IsSafeCommandId(std::string_view id) {
  if (id.empty() || id.size() > 128) return false;
  for (unsigned char c : id) {
    const bool ok = (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') ||
                    (c >= '0' && c <= '9') || c == '_' || c == '-';
    if (!ok) return false;
  }
  return true;
}

std::string JsonEscapeString(std::string_view text) {
  std::string out;
  out.reserve(text.size() + 2);
  out.push_back('"');
  for (std::size_t i = 0; i < text.size(); ++i) {
    const unsigned char c = static_cast<unsigned char>(text[i]);
    // Escape UTF-8 U+2028 (E2 80 A8) and U+2029 (E2 80 A9) for safe embedding into JS string literals.
    if (c == 0xE2 && i + 2 < text.size() &&
        static_cast<unsigned char>(text[i + 1]) == 0x80 &&
        (static_cast<unsigned char>(text[i + 2]) == 0xA8 || static_cast<unsigned char>(text[i + 2]) == 0xA9)) {
      out += (static_cast<unsigned char>(text[i + 2]) == 0xA8) ? "\\u2028" : "\\u2029";
      i += 2;
      continue;
    }
    switch (c) {
      case '"': out += "\\\""; break;
      case '\\': out += "\\\\"; break;
      case '\b': out += "\\b"; break;
      case '\f': out += "\\f"; break;
      case '\n': out += "\\n"; break;
      case '\r': out += "\\r"; break;
      case '\t': out += "\\t"; break;
      default:
        if (c < 0x20) {
          char buf[7];
          std::snprintf(buf, sizeof(buf), "\\u%04x", static_cast<unsigned>(c));
          out += buf;
        } else {
          out.push_back(static_cast<char>(c));
        }
    }
  }
  out.push_back('"');
  return out;
}

std::string Utf8Path(const fs::path& path) {
  const auto u8 = path.u8string();
  return std::string(reinterpret_cast<const char*>(u8.data()), u8.size());
}

fs::path PathFromUtf8(std::string_view utf8) {
  return fs::path(std::u8string(reinterpret_cast<const char8_t*>(utf8.data()), utf8.size()));
}

std::string TruncateUtf8Bytes(std::string_view text, std::size_t maxBytes) {
  if (text.size() <= maxBytes) return std::string(text);
  std::size_t start = text.size() - maxBytes;
  while (start < text.size() && (static_cast<unsigned char>(text[start]) & 0xC0) == 0x80) ++start;
  return std::string(text.substr(start));
}

IpcServer::IpcServer(
  fs::path homeDir,
  RuntimeMetadata metadata,
  RequestExecutor executor,
  ResponseValidator validator)
  : homeDir_(std::move(homeDir)),
    instancesDir_(homeDir_ / "instances"),
    metadata_(std::move(metadata)),
    executor_(std::move(executor)),
    validator_(std::move(validator)) {
  if (metadata_.protocol.empty()) metadata_.protocol = "bifrost/2";
  if (metadata_.operationsJson.empty()) metadata_.operationsJson = "[]";
  const std::string slot = std::to_string(metadata_.instanceId);
  descriptorPath_ = instancesDir_ / (slot + ".json");
  lockPath_ = instancesDir_ / (slot + ".lock");
}

IpcServer::~IpcServer() {
  try {
    Stop();
  } catch (...) {}
}

void IpcServer::PrepareEndpoints() {
  EnsurePrivateDirectory(homeDir_);
  EnsurePrivateDirectory(instancesDir_);

#ifndef _WIN32
  // Acquire exclusive non-blocking flock for this instance slot before touching the socket path.
  lockFd_ = ::open(lockPath_.c_str(), O_CREAT | O_RDWR | O_NOFOLLOW | O_CLOEXEC, 0600);
  if (lockFd_ < 0) {
    throw std::runtime_error("Failed to open instance lock " + Utf8Path(lockPath_) + ": " + std::strerror(errno));
  }
  if (::flock(lockFd_, LOCK_EX | LOCK_NB) != 0) {
    const int err = errno;
    ::close(lockFd_);
    lockFd_ = -1;
    if (err == EWOULDBLOCK || err == EAGAIN) {
      throw std::runtime_error("Bifrost instance " + std::to_string(metadata_.instanceId) + " is already running");
    }
    throw std::runtime_error("Failed to lock instance slot: " + std::string(std::strerror(err)));
  }

  sockaddr_un addr{};
  const std::size_t maxSunPath = sizeof(addr.sun_path) - 1;
  fs::path candidate = instancesDir_ / (std::to_string(metadata_.instanceId) + ".sock");
  std::string sockStr = Utf8Path(candidate);
  if (sockStr.size() > maxSunPath) {
    // Fall back to a deterministic short socket path in /tmp when BIFROST_HOME exceeds sun_path limits.
    const std::string tag = HexFnv1a64(Utf8Path(instancesDir_));
    candidate = fs::path("/tmp") / ("bf-" + tag + "-" + std::to_string(metadata_.instanceId) + ".sock");
    sockStr = Utf8Path(candidate);
  }
  socketFilePath_ = candidate;
  endpoint_ = sockStr;

  // Remove stale socket file only if absent or actually a socket (never unlink arbitrary files or symlinks).
  struct stat st{};
  if (::lstat(socketFilePath_.c_str(), &st) == 0) {
    if (!S_ISSOCK(st.st_mode)) {
      throw std::runtime_error("Refusing to overwrite non-socket at " + endpoint_);
    }
    ::unlink(socketFilePath_.c_str());
  }

  if (::pipe(wakePipe_) != 0) {
    throw std::runtime_error("Failed to create IPC wake pipe: " + std::string(std::strerror(errno)));
  }
  SetNonBlockingCloexec(wakePipe_[0]);
  SetNonBlockingCloexec(wakePipe_[1]);

  listenFd_ = ::socket(AF_UNIX, SOCK_STREAM, 0);
  if (listenFd_ < 0) {
    throw std::runtime_error("Failed to create Unix domain socket: " + std::string(std::strerror(errno)));
  }
  SetNonBlockingCloexec(listenFd_);
  addr.sun_family = AF_UNIX;
  std::memcpy(addr.sun_path, endpoint_.data(), endpoint_.size());
  addr.sun_path[endpoint_.size()] = '\0';
  if (::bind(listenFd_, reinterpret_cast<sockaddr*>(&addr), sizeof(addr)) != 0) {
    throw std::runtime_error("Failed to bind Unix domain socket " + endpoint_ + ": " + std::strerror(errno));
  }
  ::chmod(socketFilePath_.c_str(), 0600);
  if (::listen(listenFd_, 16) != 0) {
    throw std::runtime_error("Failed to listen on Unix domain socket: " + std::string(std::strerror(errno)));
  }
#else
  const std::string tag = HexFnv1a64(Utf8Path(instancesDir_));
  endpoint_ = "\\\\.\\pipe\\bifrost-" + tag + "-" + std::to_string(metadata_.instanceId);
  wakeEvent_ = ::CreateEventW(nullptr, FALSE, FALSE, nullptr);
  acceptEvent_ = ::CreateEventW(nullptr, TRUE, FALSE, nullptr);
  if (!wakeEvent_ || !acceptEvent_) {
    throw std::runtime_error("Failed to create Windows IPC events");
  }
  const std::wstring wideName(endpoint_.begin(), endpoint_.end());
  // FILE_FLAG_FIRST_PIPE_INSTANCE guarantees single-owner slot exclusivity at kernel level;
  // PIPE_REJECT_REMOTE_CLIENTS blocks all SMB network access.
  listenPipe_ = ::CreateNamedPipeW(
    wideName.c_str(),
    PIPE_ACCESS_DUPLEX | FILE_FLAG_OVERLAPPED | FILE_FLAG_FIRST_PIPE_INSTANCE,
    PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS,
    PIPE_UNLIMITED_INSTANCES,
    65536,
    65536,
    0,
    nullptr);
  if (listenPipe_ == INVALID_HANDLE_VALUE) {
    listenPipe_ = nullptr;
    throw std::runtime_error("Failed to create Bifrost Named Pipe (instance may already be running)");
  }
#endif
}

void IpcServer::WriteDescriptorFile() {
  std::string payload;
  {
    std::lock_guard<std::mutex> lock(mutex_);
    payload = BuildRuntimeJsonLocked() + "\n";
  }
  WriteFileAtomically(descriptorPath_, payload);
}

void IpcServer::RemoveDescriptorFile() noexcept {
  std::error_code ec;
  fs::remove(descriptorPath_, ec);
}

void IpcServer::CleanupPlatformEndpoints() noexcept {
#ifndef _WIN32
  if (listenFd_ >= 0) { ::close(listenFd_); listenFd_ = -1; }
  if (wakePipe_[0] >= 0) { ::close(wakePipe_[0]); wakePipe_[0] = -1; }
  if (wakePipe_[1] >= 0) { ::close(wakePipe_[1]); wakePipe_[1] = -1; }
  if (!socketFilePath_.empty()) {
    struct stat st{};
    if (::lstat(socketFilePath_.c_str(), &st) == 0 && S_ISSOCK(st.st_mode)) {
      ::unlink(socketFilePath_.c_str());
    }
    socketFilePath_.clear();
  }
  if (lockFd_ >= 0) {
    ::flock(lockFd_, LOCK_UN);
    ::close(lockFd_);
    lockFd_ = -1;
  }
  std::error_code ec;
  fs::remove(lockPath_, ec);
#else
  if (listenPipe_) { ::CloseHandle(static_cast<HANDLE>(listenPipe_)); listenPipe_ = nullptr; }
  if (acceptEvent_) { ::CloseHandle(static_cast<HANDLE>(acceptEvent_)); acceptEvent_ = nullptr; }
  if (wakeEvent_) { ::CloseHandle(static_cast<HANDLE>(wakeEvent_)); wakeEvent_ = nullptr; }
#endif
}

void IpcServer::Start() {
  {
    std::lock_guard<std::mutex> lock(mutex_);
    if (state_ != State::Stopped) return;
  }
  bool descriptorWritten = false;
  try {
    PrepareEndpoints();
    {
      std::lock_guard<std::mutex> lock(mutex_);
      state_ = State::Idle;
      activeId_.clear();
      lastError_.clear();
      queue_.clear();
      records_.clear();
      completedOrder_.clear();
      hasPending_.store(false, std::memory_order_release);
      ioStop_.store(false, std::memory_order_release);
    }
    WriteDescriptorFile();
    descriptorWritten = true;
    ioThread_ = std::thread([this] { IoLoop(); });
  } catch (...) {
    if (descriptorWritten) RemoveDescriptorFile();
    CleanupPlatformEndpoints();
    std::lock_guard<std::mutex> lock(mutex_);
    state_ = State::Stopped;
    throw;
  }
}

void IpcServer::FinishShutdownLocked() {
  state_ = State::Stopped;
  activeId_.clear();
  // Fail any unstarted queued requests cleanly before closing client connections.
  while (!queue_.empty()) {
    const auto req = std::move(queue_.front());
    queue_.pop_front();
    const auto resp = MakeErrorResponse(
      req.id, "failed", "not_started", "RUNTIME_STOPPING", "Bifrost is stopping; request was not executed");
    if (auto it = records_.find(req.id); it != records_.end()) {
      it->second.state = RecordState::Completed;
      it->second.responseJson = resp;
      const auto frame = WrapResponseFrame(resp);
      for (const auto cid : it->second.waiters) EnqueueWriteLocked(cid, frame);
      it->second.waiters.clear();
    }
  }
  hasPending_.store(false, std::memory_order_release);
  ioStop_.store(true, std::memory_order_release);
  WakeIo();
}

void IpcServer::Stop() {
  bool shouldJoin = false;
  {
    std::lock_guard<std::mutex> lock(mutex_);
    if (state_ == State::Stopped) return;
    if (inDrain_ || state_ == State::Executing) {
      state_ = State::Stopping;
      return;
    }
    FinishShutdownLocked();
    shouldJoin = true;
  }
  if (shouldJoin) {
    if (ioThread_.joinable()) {
      try { ioThread_.join(); } catch (...) {}
    }
    RemoveDescriptorFile();
    CleanupPlatformEndpoints();
  }
}

void IpcServer::WakeIo() noexcept {
#ifndef _WIN32
  if (wakePipe_[1] >= 0) {
    const char b = 'w';
    const ssize_t ignored = ::write(wakePipe_[1], &b, 1);
    (void)ignored;
  }
#else
  if (wakeEvent_) ::SetEvent(static_cast<HANDLE>(wakeEvent_));
#endif
}

std::string IpcServer::BuildRuntimeJsonLocked() const {
  return "{\"protocol\":" + JsonEscapeString(metadata_.protocol) +
    ",\"runtime\":\"Bifrost\",\"version\":" + JsonEscapeString(metadata_.version) +
    ",\"buildId\":" + JsonEscapeString(metadata_.buildId) +
    ",\"instanceId\":" + std::to_string(metadata_.instanceId) +
    ",\"pid\":" + std::to_string(metadata_.pid) +
    ",\"sessionId\":" + JsonEscapeString(metadata_.sessionId) +
    ",\"state\":" + JsonEscapeString(StateName(state_)) +
    ",\"activeId\":" + JsonEscapeString(activeId_) +
    ",\"endpoint\":" + JsonEscapeString(endpoint_) +
    ",\"operations\":" + metadata_.operationsJson + "}";
}

std::string IpcServer::BuildHelloLineLocked() const {
  const auto runtimeJson = BuildRuntimeJsonLocked();
  return "{\"type\":\"hello\"," + runtimeJson.substr(1) + "\n";
}

std::string IpcServer::MakeErrorResponse(
  std::string_view id, std::string_view outcome, std::string_view execution,
  std::string_view code, std::string_view message) const {
  std::string out;
  out.reserve(code.size() + message.size() + 180);
  out += "{\"protocol\":";
  out += JsonEscapeString(metadata_.protocol);
  out += ",\"id\":";
  out += JsonEscapeString(id);
  out += ",\"outcome\":";
  out += JsonEscapeString(outcome);
  out += ",\"execution\":";
  out += JsonEscapeString(execution);
  out += ",\"error\":{\"code\":";
  out += JsonEscapeString(code);
  out += ",\"message\":";
  out += JsonEscapeString(message);
  out += "}}";
  return out;
}

std::string IpcServer::WrapResponseFrame(std::string_view responseJson) const {
  // Trim trailing whitespace/newlines and inject "type":"response" at the front of the JSON object.
  while (!responseJson.empty() && (responseJson.back() == '\n' || responseJson.back() == '\r' || responseJson.back() == ' ')) {
    responseJson.remove_suffix(1);
  }
  if (!responseJson.empty() && responseJson.front() == '{') {
    std::string frame;
    frame.reserve(responseJson.size() + 24);
    frame += "{\"type\":\"response\",";
    frame.append(responseJson.data() + 1, responseJson.size() - 1);
    frame.push_back('\n');
    return frame;
  }
  return std::string(responseJson) + "\n";
}

void IpcServer::EnqueueWriteLocked(std::uint64_t clientId, std::string frameLine) {
  if (clientId == 0) return;
  auto it = clients_.find(clientId);
  if (it == clients_.end() || it->second.closing) return;
  it->second.writeQueue.push_back(std::move(frameLine));
}

void IpcServer::PruneCompletedLocked() {
  while (completedOrder_.size() > kMaxRetainedReceipts) {
    const auto oldest = std::move(completedOrder_.front());
    completedOrder_.pop_front();
    auto it = records_.find(oldest);
    if (it != records_.end() && it->second.state == RecordState::Completed) {
      records_.erase(it);
    }
  }
}

void IpcServer::RecordErrorLocked(std::string_view context, std::string_view detail) {
  const std::string line = std::string(context) + ": " + std::string(detail);
  if (!lastError_.empty()) lastError_.push_back('\n');
  lastError_ += line;
  lastError_ = TruncateUtf8Bytes(lastError_, 4096);
}

void IpcServer::HandleLine(std::uint64_t clientId, std::string_view line) {
  while (!line.empty() && (line.back() == '\r' || line.back() == '\n' || line.back() == ' ')) {
    line.remove_suffix(1);
  }
  if (line.empty()) return;

  const auto typeOpt = ExtractStringField(line, "type");
  const std::string type = typeOpt.value_or("request");

  std::lock_guard<std::mutex> lock(mutex_);

  if (type == "ping") {
    const std::string pong =
      "{\"type\":\"pong\",\"state\":" + JsonEscapeString(StateName(state_)) +
      ",\"activeId\":" + JsonEscapeString(activeId_) +
      ",\"processed\":" + std::to_string(processed_) +
      ",\"clients\":" + std::to_string(clients_.size()) + "}\n";
    EnqueueWriteLocked(clientId, pong);
    return;
  }

  if (type == "status") {
    const auto idOpt = ExtractStringField(line, "id");
    const bool consume = ExtractBoolField(line, "consume", false);
    if (!idOpt || !IsSafeCommandId(*idOpt)) {
      EnqueueWriteLocked(clientId,
        "{\"type\":\"status_response\",\"id\":" + JsonEscapeString(idOpt.value_or("")) +
        ",\"state\":\"not_found\",\"runtime\":" + BuildRuntimeJsonLocked() + "}\n");
      return;
    }
    const auto it = records_.find(*idOpt);
    if (it == records_.end()) {
      EnqueueWriteLocked(clientId,
        "{\"type\":\"status_response\",\"id\":" + JsonEscapeString(*idOpt) +
        ",\"state\":\"not_found\",\"runtime\":" + BuildRuntimeJsonLocked() + "}\n");
      return;
    }
    std::string stateStr = "pending";
    if (it->second.state == RecordState::Running) stateStr = "running";
    else if (it->second.state == RecordState::Completed) stateStr = "completed";

    std::string reply =
      "{\"type\":\"status_response\",\"id\":" + JsonEscapeString(*idOpt) +
      ",\"state\":" + JsonEscapeString(stateStr) +
      ",\"runtime\":" + BuildRuntimeJsonLocked();
    if (it->second.state == RecordState::Completed && !it->second.responseJson.empty()) {
      reply += ",\"result\":";
      reply += it->second.responseJson;
    }
    reply += "}\n";
    if (consume && it->second.state == RecordState::Completed) {
      records_.erase(it);
    }
    EnqueueWriteLocked(clientId, std::move(reply));
    return;
  }

  if (type == "cancel") {
    const auto idOpt = ExtractStringField(line, "id");
    if (!idOpt || !IsSafeCommandId(*idOpt)) {
      EnqueueWriteLocked(clientId,
        "{\"type\":\"cancel_response\",\"id\":" + JsonEscapeString(idOpt.value_or("")) +
        ",\"cancelled\":false,\"state\":\"not_found\"}\n");
      return;
    }
    auto it = records_.find(*idOpt);
    if (it == records_.end()) {
      EnqueueWriteLocked(clientId,
        "{\"type\":\"cancel_response\",\"id\":" + JsonEscapeString(*idOpt) +
        ",\"cancelled\":false,\"state\":\"not_found\"}\n");
      return;
    }
    if (it->second.state == RecordState::Pending) {
      queue_.erase(
        std::remove_if(queue_.begin(), queue_.end(), [&](const QueuedRequest& q) { return q.id == *idOpt; }),
        queue_.end());
      hasPending_.store(!queue_.empty(), std::memory_order_release);
      const auto resp = MakeErrorResponse(
        *idOpt, "failed", "not_started", "CANCELLED", "Request cancelled before execution started");
      it->second.state = RecordState::Completed;
      it->second.responseJson = resp;
      completedOrder_.push_back(*idOpt);
      const auto frame = WrapResponseFrame(resp);
      for (const auto waiter : it->second.waiters) EnqueueWriteLocked(waiter, frame);
      it->second.waiters.clear();
      PruneCompletedLocked();
      EnqueueWriteLocked(clientId,
        "{\"type\":\"cancel_response\",\"id\":" + JsonEscapeString(*idOpt) +
        ",\"cancelled\":true,\"state\":\"cancelled\"}\n");
      return;
    }
    const char* current = it->second.state == RecordState::Running ? "running" : "completed";
    EnqueueWriteLocked(clientId,
      "{\"type\":\"cancel_response\",\"id\":" + JsonEscapeString(*idOpt) +
      ",\"cancelled\":false,\"state\":" + JsonEscapeString(current) + "}\n");
    return;
  }

  if (type != "request") {
    EnqueueWriteLocked(clientId, WrapResponseFrame(MakeErrorResponse(
      ExtractStringField(line, "id").value_or("unknown"),
      "failed", "not_started", "INVALID_FRAME", "Unsupported IPC frame type: " + type)));
    return;
  }

  const auto idOpt = ExtractStringField(line, "id");
  if (!idOpt || !IsSafeCommandId(*idOpt)) {
    EnqueueWriteLocked(clientId, WrapResponseFrame(MakeErrorResponse(
      idOpt.value_or("invalid"), "failed", "not_started", "INVALID_REQUEST", "Request id is missing or unsafe")));
    return;
  }
  const std::string& id = *idOpt;

  if (state_ == State::Stopping || state_ == State::Stopped) {
    EnqueueWriteLocked(clientId, WrapResponseFrame(MakeErrorResponse(
      id, "failed", "not_started", "RUNTIME_STOPPING", "Bifrost is stopping; no new requests are accepted")));
    return;
  }

  // Deduplicate identical IDs cleanly in memory without touching disk.
  if (auto existing = records_.find(id); existing != records_.end()) {
    if (existing->second.rawRequestJson != line) {
      EnqueueWriteLocked(clientId, WrapResponseFrame(MakeErrorResponse(
        id, "failed", "not_started", "ID_CONFLICT", "Request id was already used with different arguments")));
      return;
    }
    if (existing->second.state == RecordState::Completed) {
      EnqueueWriteLocked(clientId, WrapResponseFrame(existing->second.responseJson));
      return;
    }
    if (std::find(existing->second.waiters.begin(), existing->second.waiters.end(), clientId) ==
        existing->second.waiters.end()) {
      existing->second.waiters.push_back(clientId);
    }
    return;
  }

  RequestRecord record;
  record.state = RecordState::Pending;
  record.rawRequestJson = std::string(line);
  record.waiters.push_back(clientId);
  records_.emplace(id, std::move(record));

  queue_.push_back(QueuedRequest{id, std::string(line), clientId});
  hasPending_.store(true, std::memory_order_release);
}

bool IpcServer::DrainOne() {
  QueuedRequest req;
  {
    std::lock_guard<std::mutex> lock(mutex_);
    if (inDrain_ || state_ != State::Idle || queue_.empty()) {
      if (queue_.empty()) hasPending_.store(false, std::memory_order_release);
      return false;
    }
    req = std::move(queue_.front());
    queue_.pop_front();
    hasPending_.store(!queue_.empty(), std::memory_order_release);
    inDrain_ = true;
    state_ = State::Executing;
    activeId_ = req.id;
    if (auto it = records_.find(req.id); it != records_.end()) {
      it->second.state = RecordState::Running;
      const std::string startedEvt = "{\"type\":\"event\",\"id\":" + JsonEscapeString(req.id) + ",\"event\":\"started\"}\n";
      for (const auto cid : it->second.waiters) EnqueueWriteLocked(cid, startedEvt);
    }
    WakeIo();
  }

  std::string responseJson;
  std::string execError;
  try {
    responseJson = executor_(req);
    while (!responseJson.empty() && (responseJson.back() == '\n' || responseJson.back() == '\r')) {
      responseJson.pop_back();
    }
    if (responseJson.empty() || !validator_(responseJson, req.id)) {
      execError = "executor did not produce a valid response envelope";
      responseJson = MakeErrorResponse(req.id, "unknown", "started", "UNKNOWN_OUTCOME", execError);
    }
  } catch (const std::exception& err) {
    execError = err.what();
    responseJson = MakeErrorResponse(req.id, "unknown", "started", "UNKNOWN_OUTCOME", execError);
  } catch (...) {
    execError = "non-standard exception during execution";
    responseJson = MakeErrorResponse(req.id, "unknown", "started", "UNKNOWN_OUTCOME", execError);
  }

  bool finishDeferredStop = false;
  {
    std::lock_guard<std::mutex> lock(mutex_);
    if (!execError.empty()) RecordErrorLocked("execute " + req.id, execError);
    ++processed_;
    if (auto it = records_.find(req.id); it != records_.end()) {
      it->second.state = RecordState::Completed;
      it->second.responseJson = responseJson;
      const auto frame = WrapResponseFrame(responseJson);
      for (const auto cid : it->second.waiters) EnqueueWriteLocked(cid, frame);
      it->second.waiters.clear();
      completedOrder_.push_back(req.id);
      PruneCompletedLocked();
    }
    inDrain_ = false;
    activeId_.clear();
    if (state_ == State::Stopping) {
      FinishShutdownLocked();
      finishDeferredStop = true;
    } else {
      state_ = State::Idle;
      WakeIo();
    }
  }

  if (finishDeferredStop) {
    if (ioThread_.joinable()) {
      try { ioThread_.join(); } catch (...) {}
    }
    RemoveDescriptorFile();
    CleanupPlatformEndpoints();
  }
  return true;
}

void IpcServer::IoLoop() {
#ifndef _WIN32
  std::vector<pollfd> pfds;
  std::vector<std::uint64_t> clientIds;
  char readChunk[16384];

  while (true) {
    pfds.clear();
    clientIds.clear();
    bool hasPendingWrites = false;
    {
      std::lock_guard<std::mutex> lock(mutex_);
      if (ioStop_.load(std::memory_order_acquire)) {
        for (const auto& [cid, client] : clients_) {
          if (!client.writeQueue.empty() && !client.closing) {
            hasPendingWrites = true;
            break;
          }
        }
        if (!hasPendingWrites) break;
      }
      if (!ioStop_.load(std::memory_order_acquire) && listenFd_ >= 0) {
        pfds.push_back(pollfd{listenFd_, POLLIN, 0});
      }
      if (wakePipe_[0] >= 0) {
        pfds.push_back(pollfd{wakePipe_[0], POLLIN, 0});
      }
      for (const auto& [cid, client] : clients_) {
        if (client.fd < 0 || client.closing) continue;
        short ev = POLLIN;
        if (!client.writeQueue.empty()) ev |= POLLOUT;
        pfds.push_back(pollfd{client.fd, ev, 0});
        clientIds.push_back(cid);
      }
    }

    const int timeoutMs = ioStop_.load(std::memory_order_acquire) ? 20 : 250;
    const int ready = ::poll(pfds.data(), static_cast<nfds_t>(pfds.size()), timeoutMs);
    if (ready < 0) {
      if (errno == EINTR) continue;
      break;
    }
    if (ready == 0) {
      if (ioStop_.load(std::memory_order_acquire)) break;
      continue;
    }

    std::size_t idx = 0;
    if (!ioStop_.load(std::memory_order_acquire) && listenFd_ >= 0) {
      if (pfds[idx].revents & POLLIN) {
        while (true) {
          const int cfd = ::accept(listenFd_, nullptr, nullptr);
          if (cfd < 0) {
            if (errno == EAGAIN || errno == EWOULDBLOCK) break;
            if (errno == EINTR) continue;
            break;
          }
          SetNonBlockingCloexec(cfd);
          std::lock_guard<std::mutex> lock(mutex_);
          if (clients_.size() >= kMaxClients || state_ == State::Stopped) {
            ::close(cfd);
            continue;
          }
          const std::uint64_t cid = nextClientId_++;
          ClientState cs;
          cs.id = cid;
          cs.fd = cfd;
          cs.writeQueue.push_back(BuildHelloLineLocked());
          clients_.emplace(cid, std::move(cs));
          clientCount_.store(clients_.size(), std::memory_order_release);
        }
      }
      ++idx;
    }

    if (wakePipe_[0] >= 0) {
      if (pfds[idx].revents & POLLIN) {
        char drain[256];
        while (::read(wakePipe_[0], drain, sizeof(drain)) > 0) {}
      }
      ++idx;
    }

    std::vector<std::pair<std::uint64_t, std::string>> readyLines;
    std::vector<std::uint64_t> toClose;

    {
      std::lock_guard<std::mutex> lock(mutex_);
      for (std::size_t i = 0; i < clientIds.size(); ++i) {
        const std::uint64_t cid = clientIds[i];
        const short rev = pfds[idx + i].revents;
        auto it = clients_.find(cid);
        if (it == clients_.end()) continue;
        auto& client = it->second;

        if (rev & POLLOUT) {
          while (!client.writeQueue.empty()) {
            const auto& front = client.writeQueue.front();
            const ssize_t n = SendNoSigPipe(
              client.fd, front.data() + client.writeOffset, front.size() - client.writeOffset);
            if (n > 0) {
              client.writeOffset += static_cast<std::size_t>(n);
              if (client.writeOffset >= front.size()) {
                client.writeQueue.pop_front();
                client.writeOffset = 0;
              }
            } else if (n < 0 && (errno == EAGAIN || errno == EWOULDBLOCK)) {
              break;
            } else if (n < 0 && errno == EINTR) {
              continue;
            } else {
              client.closing = true;
              break;
            }
          }
        }

        if (!client.closing && (rev & (POLLIN | POLLHUP | POLLERR))) {
          while (true) {
            const ssize_t n = ::read(client.fd, readChunk, sizeof(readChunk));
            if (n > 0) {
              if (client.readBuf.size() + static_cast<std::size_t>(n) > kMaxFrameBytes) {
                client.closing = true;
                break;
              }
              client.readBuf.append(readChunk, static_cast<std::size_t>(n));
              std::size_t nl = 0;
              while ((nl = client.readBuf.find('\n')) != std::string::npos) {
                readyLines.emplace_back(cid, client.readBuf.substr(0, nl));
                client.readBuf.erase(0, nl + 1);
              }
            } else if (n == 0) {
              client.closing = true;
              break;
            } else if (errno == EAGAIN || errno == EWOULDBLOCK) {
              break;
            } else if (errno == EINTR) {
              continue;
            } else {
              client.closing = true;
              break;
            }
          }
        }

        if (client.closing) toClose.push_back(cid);
      }

      for (const auto cid : toClose) {
        auto it = clients_.find(cid);
        if (it != clients_.end()) {
          if (it->second.fd >= 0) ::close(it->second.fd);
          clients_.erase(it);
        }
      }
      if (!toClose.empty()) clientCount_.store(clients_.size(), std::memory_order_release);
    }

    for (const auto& [cid, line] : readyLines) {
      HandleLine(cid, line);
    }
  }

  // Close remaining client descriptors cleanly on exit.
  std::lock_guard<std::mutex> lock(mutex_);
  for (auto& [cid, client] : clients_) {
    if (client.fd >= 0) {
      ::close(client.fd);
      client.fd = -1;
    }
  }
  clients_.clear();
  clientCount_.store(0, std::memory_order_release);
#else
  // Windows overlapped Named Pipe accept + per-client read/write loop.
  const std::wstring wideName(endpoint_.begin(), endpoint_.end());
  OVERLAPPED acceptOv{};
  acceptOv.hEvent = static_cast<HANDLE>(acceptEvent_);
  bool acceptPending = false;
  bool acceptImmediate = false;

  auto resetOverlapped = [](OVERLAPPED& ov) {
    HANDLE ev = ov.hEvent;
    std::memset(&ov, 0, sizeof(ov));
    ov.hEvent = ev;
    if (ev) ::ResetEvent(ev);
  };

  auto cancelAccept = [&]() {
    if (acceptPending && !acceptImmediate && listenPipe_) {
      ::CancelIoEx(static_cast<HANDLE>(listenPipe_), &acceptOv);
      DWORD dummy = 0;
      ::GetOverlappedResult(static_cast<HANDLE>(listenPipe_), &acceptOv, &dummy, TRUE);
    }
    acceptPending = false;
    acceptImmediate = false;
  };

  auto startAccept = [&]() {
    if (!listenPipe_ || acceptPending || ioStop_.load(std::memory_order_acquire)) return;
    resetOverlapped(acceptOv);
    if (::ConnectNamedPipe(static_cast<HANDLE>(listenPipe_), &acceptOv)) {
      ::SetEvent(static_cast<HANDLE>(acceptEvent_));
      acceptPending = true;
      acceptImmediate = true;
    } else {
      const DWORD err = ::GetLastError();
      if (err == ERROR_IO_PENDING) {
        acceptPending = true;
        acceptImmediate = false;
      } else if (err == ERROR_PIPE_CONNECTED) {
        ::SetEvent(static_cast<HANDLE>(acceptEvent_));
        acceptPending = true;
        acceptImmediate = true;
      }
    }
  };

  struct WinClient {
    std::uint64_t id = 0;
    HANDLE pipe = INVALID_HANDLE_VALUE;
    OVERLAPPED readOv{};
    OVERLAPPED writeOv{};
    bool readPending = false;
    bool writePending = false;
    char readChunk[16384]{};
    std::string activeWrite;
    std::string readBuf;
    bool closing = false;
  };
  std::unordered_map<std::uint64_t, WinClient> winClients;

  auto closeWinClient = [](WinClient& wc, bool forceDisconnect) {
    if (wc.pipe != INVALID_HANDLE_VALUE) {
      if (wc.readPending || wc.writePending) {
        ::CancelIoEx(wc.pipe, nullptr);
        DWORD dummy = 0;
        if (wc.readPending) {
          ::GetOverlappedResult(wc.pipe, &wc.readOv, &dummy, TRUE);
          wc.readPending = false;
        }
        if (wc.writePending) {
          ::GetOverlappedResult(wc.pipe, &wc.writeOv, &dummy, TRUE);
          wc.writePending = false;
        }
      }
      // On graceful shutdown, omit DisconnectNamedPipe so unread buffered frames remain readable by clients (matching POSIX close()).
      if (forceDisconnect) {
        ::DisconnectNamedPipe(wc.pipe);
      }
      ::CloseHandle(wc.pipe);
      wc.pipe = INVALID_HANDLE_VALUE;
    }
    if (wc.readOv.hEvent) { ::CloseHandle(wc.readOv.hEvent); wc.readOv.hEvent = nullptr; }
    if (wc.writeOv.hEvent) { ::CloseHandle(wc.writeOv.hEvent); wc.writeOv.hEvent = nullptr; }
  };

  startAccept();
  int drainIdleLoops = 0;
  while (true) {
    const bool stopping = ioStop_.load(std::memory_order_acquire);
    if (stopping && acceptPending) {
      cancelAccept();
    }

    std::vector<HANDLE> handles;
    handles.push_back(static_cast<HANDLE>(wakeEvent_));
    if (!stopping && acceptPending) handles.push_back(static_cast<HANDLE>(acceptEvent_));

    std::vector<std::pair<std::uint64_t, std::string>> readyLines;
    bool hasPendingWrites = false;

    // Pump queued writes from mutex_-protected clients_ into winClients and gather waitable events.
    {
      std::lock_guard<std::mutex> lock(mutex_);
      for (auto& [cid, wc] : winClients) {
        auto it = clients_.find(cid);
        if (it == clients_.end()) { wc.closing = true; continue; }
        while (!wc.closing && !wc.writePending && !it->second.writeQueue.empty()) {
          wc.activeWrite = std::move(it->second.writeQueue.front());
          it->second.writeQueue.pop_front();
          resetOverlapped(wc.writeOv);
          DWORD written = 0;
          if (::WriteFile(wc.pipe, wc.activeWrite.data(), static_cast<DWORD>(wc.activeWrite.size()), &written, &wc.writeOv)) {
            wc.activeWrite.clear();
          } else if (::GetLastError() == ERROR_IO_PENDING) {
            wc.writePending = true;
          } else {
            wc.closing = true;
          }
        }
        if (!wc.closing && (wc.writePending || !it->second.writeQueue.empty())) {
          hasPendingWrites = true;
        }
        while (!stopping && !wc.readPending && !wc.closing) {
          resetOverlapped(wc.readOv);
          DWORD got = 0;
          if (::ReadFile(wc.pipe, wc.readChunk, sizeof(wc.readChunk), &got, &wc.readOv)) {
            if (got == 0) {
              wc.closing = true;
            } else if (wc.readBuf.size() + got > kMaxFrameBytes) {
              wc.closing = true;
            } else {
              wc.readBuf.append(wc.readChunk, got);
              std::size_t nl = 0;
              while ((nl = wc.readBuf.find('\n')) != std::string::npos) {
                readyLines.emplace_back(cid, wc.readBuf.substr(0, nl));
                wc.readBuf.erase(0, nl + 1);
              }
            }
          } else if (::GetLastError() == ERROR_IO_PENDING) {
            wc.readPending = true;
          } else {
            wc.closing = true;
          }
        }
        if (!wc.closing) {
          if (!stopping && wc.readPending && handles.size() < MAXIMUM_WAIT_OBJECTS) handles.push_back(wc.readOv.hEvent);
          if (wc.writePending && handles.size() < MAXIMUM_WAIT_OBJECTS) handles.push_back(wc.writeOv.hEvent);
        }
      }
    }

    if (stopping && !hasPendingWrites) {
      break;
    }

    if (!readyLines.empty()) {
      for (const auto& [cid, line] : readyLines) HandleLine(cid, line);
      continue;
    }

    const DWORD waitMs = stopping ? 20 : 100;
    const DWORD waitRes = ::WaitForMultipleObjects(static_cast<DWORD>(handles.size()), handles.data(), FALSE, waitMs);
    if (stopping && waitRes == WAIT_TIMEOUT) {
      if (++drainIdleLoops >= 25) break;
    } else {
      drainIdleLoops = 0;
    }

    if (!stopping && acceptPending && ::WaitForSingleObject(static_cast<HANDLE>(acceptEvent_), 0) == WAIT_OBJECT_0) {
      const bool wasImmediate = acceptImmediate;
      acceptPending = false;
      acceptImmediate = false;
      DWORD acceptDummy = 0;
      const BOOL acceptOk = wasImmediate
        ? TRUE
        : ::GetOverlappedResult(static_cast<HANDLE>(listenPipe_), &acceptOv, &acceptDummy, FALSE);
      HANDLE acceptedPipe = static_cast<HANDLE>(listenPipe_);
      listenPipe_ = ::CreateNamedPipeW(
        wideName.c_str(),
        PIPE_ACCESS_DUPLEX | FILE_FLAG_OVERLAPPED,
        PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS,
        PIPE_UNLIMITED_INSTANCES,
        65536,
        65536,
        0,
        nullptr);
      if (listenPipe_ == INVALID_HANDLE_VALUE) listenPipe_ = nullptr;
      startAccept();

      std::uint64_t cid = 0;
      if (acceptOk || ::GetLastError() == ERROR_PIPE_CONNECTED) {
        std::lock_guard<std::mutex> lock(mutex_);
        if (clients_.size() < kMaxClients && state_ != State::Stopped) {
          cid = nextClientId_++;
          ClientState cs;
          cs.id = cid;
          cs.writeQueue.push_back(BuildHelloLineLocked());
          clients_.emplace(cid, std::move(cs));
          clientCount_.store(clients_.size(), std::memory_order_release);
        }
      }
      if (cid == 0) {
        ::DisconnectNamedPipe(acceptedPipe);
        ::CloseHandle(acceptedPipe);
      } else {
        WinClient wc;
        wc.id = cid;
        wc.pipe = acceptedPipe;
        wc.readOv.hEvent = ::CreateEventW(nullptr, TRUE, FALSE, nullptr);
        wc.writeOv.hEvent = ::CreateEventW(nullptr, TRUE, FALSE, nullptr);
        winClients.emplace(cid, std::move(wc));
      }
    }

    std::vector<std::uint64_t> toClose;
    for (auto& [cid, wc] : winClients) {
      if (wc.writePending && ::WaitForSingleObject(wc.writeOv.hEvent, 0) == WAIT_OBJECT_0) {
        DWORD written = 0;
        if (!::GetOverlappedResult(wc.pipe, &wc.writeOv, &written, FALSE)) wc.closing = true;
        wc.writePending = false;
        wc.activeWrite.clear();
      }
      if (!wc.closing && wc.readPending && ::WaitForSingleObject(wc.readOv.hEvent, 0) == WAIT_OBJECT_0) {
        DWORD got = 0;
        wc.readPending = false;
        if (!::GetOverlappedResult(wc.pipe, &wc.readOv, &got, FALSE) || got == 0) {
          wc.closing = true;
        } else {
          if (wc.readBuf.size() + got > kMaxFrameBytes) {
            wc.closing = true;
          } else {
            wc.readBuf.append(wc.readChunk, got);
            std::size_t nl = 0;
            while ((nl = wc.readBuf.find('\n')) != std::string::npos) {
              readyLines.emplace_back(cid, wc.readBuf.substr(0, nl));
              wc.readBuf.erase(0, nl + 1);
            }
          }
        }
      }
      if (wc.closing) toClose.push_back(cid);
    }

    for (const auto cid : toClose) {
      auto it = winClients.find(cid);
      if (it != winClients.end()) {
        closeWinClient(it->second, true);
        winClients.erase(it);
      }
      std::lock_guard<std::mutex> lock(mutex_);
      clients_.erase(cid);
      clientCount_.store(clients_.size(), std::memory_order_release);
    }

    for (const auto& [cid, line] : readyLines) HandleLine(cid, line);
  }

  cancelAccept();
  for (auto& [cid, wc] : winClients) {
    closeWinClient(wc, false);
  }
  winClients.clear();
  std::lock_guard<std::mutex> lock(mutex_);
  clients_.clear();
  clientCount_.store(0, std::memory_order_release);
#endif
}

State IpcServer::Status() const {
  std::lock_guard<std::mutex> lock(mutex_);
  return state_;
}

std::string IpcServer::Endpoint() const {
  std::lock_guard<std::mutex> lock(mutex_);
  return endpoint_;
}

std::string IpcServer::DescriptorPath() const {
  std::lock_guard<std::mutex> lock(mutex_);
  return Utf8Path(descriptorPath_);
}

std::string IpcServer::ActiveId() const {
  std::lock_guard<std::mutex> lock(mutex_);
  return activeId_;
}

std::size_t IpcServer::Processed() const {
  std::lock_guard<std::mutex> lock(mutex_);
  return processed_;
}

std::size_t IpcServer::ClientCount() const {
  std::lock_guard<std::mutex> lock(mutex_);
  return clients_.size();
}

std::string IpcServer::LastError() const {
  std::lock_guard<std::mutex> lock(mutex_);
  return lastError_;
}

} // namespace bifrost
