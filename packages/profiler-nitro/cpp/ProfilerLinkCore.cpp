#include <TracesiftProfiler/ProfilerLinkCore.hpp>

#include <arpa/inet.h>
#include <netinet/in.h>
#include <netinet/tcp.h>
#include <sys/socket.h>
#include <unistd.h>

#include <algorithm>
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <sstream>
#include <thread>

#include <hermes/hermes.h>

namespace tracesift {

namespace {

// The CLI rejects any single line past 8 MB. A multiple of 4 keeps every base64 chunk a whole number of quanta.
constexpr size_t kChunkChars = 256 * 1024;
constexpr double kDefaultHz = 1000;

#ifdef MSG_NOSIGNAL
constexpr int kSendFlags = MSG_NOSIGNAL;
#else
constexpr int kSendFlags = 0;
#endif

facebook::hermes::IHermesRootAPI* hermesRoot() {
  auto* api = facebook::hermes::makeHermesRootAPI();
  if (api == nullptr) return nullptr;
  return facebook::jsi::castInterface<facebook::hermes::IHermesRootAPI>(api);
}

bool writeAll(int fd, const std::string& data) {
  const char* bytes = data.data();
  size_t remaining = data.size();
  while (remaining > 0) {
    ssize_t written = send(fd, bytes, remaining, kSendFlags);
    if (written <= 0) return false;
    bytes += written;
    remaining -= static_cast<size_t>(written);
  }
  return true;
}

bool writeLine(int fd, const std::string& json) {
  return writeAll(fd, json + "\n");
}

constexpr const char* kNotAttached =
    "The app's JavaScript has not attached the profiler. Import @callstack/tracesift-profiler-nitro in the app's entry file.";

std::string errorLine(long id, const std::string& message) {
  return "{\"type\":\"error\",\"id\":" + std::to_string(id) + ",\"message\":\"" + protocol::jsonEscape(message) + "\"}";
}

} // namespace

namespace protocol {

std::string jsonEscape(const std::string& text) {
  std::string out;
  out.reserve(text.size());
  for (unsigned char c : text) {
    switch (c) {
      case '"': out += "\\\""; break;
      case '\\': out += "\\\\"; break;
      case '\n': out += "\\n"; break;
      case '\r': out += "\\r"; break;
      case '\t': out += "\\t"; break;
      default:
        if (c < 0x20) {
          char buffer[8];
          snprintf(buffer, sizeof(buffer), "\\u%04x", c);
          out += buffer;
        } else {
          out += static_cast<char>(c);
        }
    }
  }
  return out;
}

std::string base64(const std::string& bytes) {
  static const char alphabet[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  std::string out;
  out.reserve((bytes.size() + 2) / 3 * 4);
  size_t i = 0;
  for (; i + 2 < bytes.size(); i += 3) {
    unsigned v = (static_cast<unsigned char>(bytes[i]) << 16) | (static_cast<unsigned char>(bytes[i + 1]) << 8) |
                 static_cast<unsigned char>(bytes[i + 2]);
    out += alphabet[v >> 18];
    out += alphabet[(v >> 12) & 63];
    out += alphabet[(v >> 6) & 63];
    out += alphabet[v & 63];
  }
  if (i + 1 == bytes.size()) {
    unsigned v = static_cast<unsigned char>(bytes[i]) << 16;
    out += alphabet[v >> 18];
    out += alphabet[(v >> 12) & 63];
    out += "==";
  } else if (i + 2 == bytes.size()) {
    unsigned v = (static_cast<unsigned char>(bytes[i]) << 16) | (static_cast<unsigned char>(bytes[i + 1]) << 8);
    out += alphabet[v >> 18];
    out += alphabet[(v >> 12) & 63];
    out += alphabet[(v >> 6) & 63];
    out += '=';
  }
  return out;
}

namespace {

void skipSpace(const std::string& s, size_t& i) {
  while (i < s.size() && (s[i] == ' ' || s[i] == '\t' || s[i] == '\r' || s[i] == '\n')) i++;
}

bool readString(const std::string& s, size_t& i, std::string& out) {
  if (i >= s.size() || s[i] != '"') return false;
  i++;
  out.clear();
  while (i < s.size()) {
    char c = s[i++];
    if (c == '"') return true;
    if (c != '\\') { out += c; continue; }
    if (i >= s.size()) return false;
    char e = s[i++];
    switch (e) {
      case 'n': out += '\n'; break;
      case 't': out += '\t'; break;
      case 'r': out += '\r'; break;
      case 'b': out += '\b'; break;
      case 'f': out += '\f'; break;
      case 'u': {
        if (i + 4 > s.size()) return false;
        unsigned code = static_cast<unsigned>(strtoul(s.substr(i, 4).c_str(), nullptr, 16));
        i += 4;
        // Only ASCII matters to the fields read here; anything else is kept as '?'.
        out += code < 0x80 ? static_cast<char>(code) : '?';
        break;
      }
      default: out += e;
    }
  }
  return false;
}

// Skips one value of any type, including nested objects and arrays.
bool skipValue(const std::string& s, size_t& i) {
  skipSpace(s, i);
  if (i >= s.size()) return false;
  if (s[i] == '"') { std::string ignored; return readString(s, i, ignored); }
  if (s[i] == '{' || s[i] == '[') {
    int depth = 0;
    while (i < s.size()) {
      char c = s[i];
      if (c == '"') { std::string ignored; if (!readString(s, i, ignored)) return false; continue; }
      if (c == '{' || c == '[') depth++;
      if (c == '}' || c == ']') depth--;
      i++;
      if (depth == 0) return true;
    }
    return false;
  }
  while (i < s.size() && s[i] != ',' && s[i] != '}') i++;
  return true;
}

} // namespace

bool parseMessage(const std::string& line, Message& out) {
  size_t i = 0;
  skipSpace(line, i);
  if (i >= line.size() || line[i] != '{') return false;
  i++;
  for (;;) {
    skipSpace(line, i);
    if (i < line.size() && line[i] == '}') return true;
    std::string key;
    if (!readString(line, i, key)) return false;
    skipSpace(line, i);
    if (i >= line.size() || line[i] != ':') return false;
    i++;
    skipSpace(line, i);
    if (key == "type") {
      std::string value;
      if (i < line.size() && line[i] == '"') { if (!readString(line, i, value)) return false; out.type = value; }
      else if (!skipValue(line, i)) return false;
    } else if (key == "id" || key == "hz") {
      char* end = nullptr;
      double number = strtod(line.c_str() + i, &end);
      if (end != line.c_str() + i) {
        if (key == "id") out.id = static_cast<long>(number);
        else { out.hz = number; out.hasHz = true; }
        i = static_cast<size_t>(end - line.c_str());
      } else if (!skipValue(line, i)) {
        return false;
      }
    } else if (!skipValue(line, i)) {
      return false;
    }
    skipSpace(line, i);
    if (i < line.size() && line[i] == ',') { i++; continue; }
    if (i < line.size() && line[i] == '}') return true;
    return false;
  }
}

} // namespace protocol

namespace gate {

Decision decide(const std::string& flag, const std::string& portValue, bool debugRun) {
  Decision decision;
  char* end = nullptr;
  long port = portValue.empty() ? 0 : strtol(portValue.c_str(), &end, 10);
  if (!portValue.empty() && *end == '\0' && port > 0 && port <= 65535) decision.port = static_cast<int>(port);
  if (flag == "0" || flag == "false") {
    decision.reason = "profiling off: the debug.tracesift.<package> property is 0";
  } else if (flag == "1" || flag == "true") {
    decision.enabled = true;
    decision.reason = "the debug.tracesift.<package> property";
  } else if (debugRun) {
    decision.enabled = true;
    decision.reason = "a Debug run (debuggable app)";
  }
  return decision;
}

} // namespace gate

ProfilerLinkCore::ProfilerLinkCore(std::function<HelloInfo()> hello, std::function<void(const std::string&)> log)
    : hello_(std::move(hello)), log_(std::move(log)) {}

int ProfilerLinkCore::makeSocket(int family) {
  int fd = socket(family, SOCK_STREAM, 0);
  if (fd < 0) return -1;
  int one = 1;
  setsockopt(fd, IPPROTO_TCP, TCP_NODELAY, &one, sizeof(one));
#ifdef SO_NOSIGPIPE
  setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &one, sizeof(one));
#endif
  return fd;
}

void ProfilerLinkCore::dialLoop(int port) {
  for (;;) {
    int fd = makeSocket(AF_INET);
    if (fd >= 0) {
      sockaddr_in address = {};
#ifdef __APPLE__
      address.sin_len = sizeof(address);
#endif
      address.sin_family = AF_INET;
      address.sin_port = htons(static_cast<uint16_t>(port));
      inet_pton(AF_INET, "127.0.0.1", &address.sin_addr);
      // Nothing listening yet is the normal case; the next attempt is the whole recovery.
      if (connect(fd, reinterpret_cast<sockaddr*>(&address), sizeof(address)) == 0) serve(fd);
      close(fd);
    }
    // A recording cut short by a dropped connection must not leave the sampler running.
    stopSamplingIfActive();
    std::this_thread::sleep_for(std::chrono::seconds(kRetrySeconds));
  }
}

void ProfilerLinkCore::serve(int fd) {
  HelloInfo info = hello_();
  std::string hello = "{\"type\":\"hello\",\"app\":\"" + protocol::jsonEscape(info.app) + "\",\"platform\":\"" +
                      protocol::jsonEscape(info.platform) + "\",\"framework\":\"nitro\",\"bundle\":\"" +
                      protocol::jsonEscape(info.bundle) + "\",\"device\":\"" + protocol::jsonEscape(info.device) + "\"";
  if (!info.devServer.empty()) hello += ",\"devServer\":\"" + protocol::jsonEscape(info.devServer) + "\"";
  hello += "}";
  if (!writeLine(fd, hello)) return;

  std::string pending;
  char buffer[4096];
  for (;;) {
    ssize_t count = recv(fd, buffer, sizeof(buffer), 0);
    if (count <= 0) return;
    pending.append(buffer, static_cast<size_t>(count));
    for (;;) {
      size_t newline = pending.find('\n');
      if (newline == std::string::npos) break;
      std::string line = pending.substr(0, newline);
      pending.erase(0, newline + 1);
      if (line.empty()) continue;
      if (!handle(line, fd)) return;
    }
  }
}

bool ProfilerLinkCore::handle(const std::string& line, int fd) {
  protocol::Message message;
  if (!protocol::parseMessage(line, message)) return true;

  if (message.type == "start") {
    double hz = message.hasHz ? message.hz : kDefaultHz;
    if (hz < 1 || hz > 10000) hz = kDefaultHz;
    auto* root = hermesRoot();
    if (root == nullptr) return writeLine(fd, errorLine(message.id, "Hermes is not available in this app (JSC is not supported)."));
    if (sampling_ || registered_) return writeLine(fd, errorLine(message.id, "a profile is already being recorded"));
    std::string failure;
    // The recording stays on the runtime that is current now, even if another runtime attaches before it stops.
    JsExecutor executor = currentExecutor();
    bool ran = runOn(executor, [&](facebook::jsi::Runtime& runtime) {
      auto* hermes = facebook::jsi::castInterface<facebook::hermes::IHermes>(&runtime);
      if (hermes == nullptr) {
        failure = "The NitroUI runtime is not Hermes, so it cannot be profiled.";
        return;
      }
      // Register this runtime on its own thread, so the sampler targets it alone and the dump finds only it.
      hermes->registerForProfiling();
      registered_ = true;
      root->enableSamplingProfiler(hz);
      sampling_ = true;
    });
    if (registered_) registeredExecutor_ = executor;
    if (!ran) return writeLine(fd, errorLine(message.id, kNotAttached));
    if (!failure.empty()) return writeLine(fd, errorLine(message.id, failure));
    log_("sampling started at " + std::to_string(hz) + " Hz");
  } else if (message.type == "stop") {
    if (!sampling_) return writeLine(fd, errorLine(message.id, "no profile was started"));
    std::ostringstream stream;
    bool ran = runOn(registeredExecutor_, [&](facebook::jsi::Runtime& runtime) { stopOnJs(runtime, &stream); });
    if (!ran) {
      disableSamplerAfterRuntimeLoss();
      clearRecordingState();
      return writeLine(fd, errorLine(message.id, "The app's JavaScript runtime went away during the recording (a reload or restart), so the profile was lost."));
    }
    log_("dumped " + std::to_string(stream.str().size()) + " bytes, sampling disabled, sending");
    return sendProfile(stream.str(), message.id, fd);
  }
  return true;
}

bool ProfilerLinkCore::sendProfile(const std::string& profile, long id, int fd) {
  std::string encoded = protocol::base64(profile);
  size_t offset = 0;
  long sequence = 0;
  do {
    size_t length = std::min(kChunkChars, encoded.size() - offset);
    std::string chunk = encoded.substr(offset, length);
    offset += length;
    bool last = offset >= encoded.size();
    std::string line = "{\"type\":\"profile\",\"id\":" + std::to_string(id) + ",\"seq\":" + std::to_string(sequence) +
                       ",\"data\":\"" + chunk + "\",\"last\":" + (last ? "true" : "false") + "}";
    if (!writeLine(fd, line)) return false;
    sequence++;
  } while (offset < encoded.size());
  return true;
}

JsExecutor ProfilerLinkCore::executor_;
std::mutex ProfilerLinkCore::executorMutex_;

void ProfilerLinkCore::attachRuntime(JsExecutor executor) {
  std::lock_guard<std::mutex> lock(executorMutex_);
  executor_ = std::move(executor);
}

JsExecutor ProfilerLinkCore::currentExecutor() {
  std::lock_guard<std::mutex> lock(executorMutex_);
  return executor_;
}

bool ProfilerLinkCore::runOn(const JsExecutor& executor, const std::function<void(facebook::jsi::Runtime&)>& work) {
  return executor && executor(work);
}

void ProfilerLinkCore::clearRecordingState() {
  sampling_ = false;
  registered_ = false;
  registeredExecutor_ = nullptr;
}

// Runs on the runtime's JS thread. `dump` is null when a dropped connection discards the profile.
void ProfilerLinkCore::stopOnJs(facebook::jsi::Runtime& runtime, std::ostringstream* dump) {
  auto* root = hermesRoot();
  if (root != nullptr) {
    // Dumping clears Hermes' buffer, so `disable` follows and a profile is collected once.
    if (dump != nullptr) root->dumpSampledTraceToStream(*dump);
    root->disableSamplingProfiler();
  }
  sampling_ = false;
  // Hermes aborts when unregistering a runtime that is not registered. This runs only on the runtime that registered
  // (`registeredExecutor_`), never on one that attached later, and the flag keeps it to once.
  if (registered_) {
    if (auto* hermes = facebook::jsi::castInterface<facebook::hermes::IHermes>(&runtime)) hermes->unregisterForProfiling();
    registered_ = false;
  }
}

void ProfilerLinkCore::stopSamplingIfActive() {
  if (!sampling_ && !registered_) return;
  // With the registered runtime gone there is nothing left to unregister, but the sampler still has to stop.
  if (!runOn(registeredExecutor_, [&](facebook::jsi::Runtime& runtime) { stopOnJs(runtime, nullptr); })) {
    disableSamplerAfterRuntimeLoss();
  }
  clearRecordingState();
}

// The sampler is process-wide, so a runtime that went away mid-recording leaves it running with nothing to sample.
// Turning it off needs no runtime, so it runs here on the link thread.
void ProfilerLinkCore::disableSamplerAfterRuntimeLoss() {
  if (!sampling_) return;
  if (auto* root = hermesRoot()) root->disableSamplingProfiler();
}

} // namespace tracesift
