#pragma once

// The tracesift profiler link, shared by iOS and Android: the newline-delimited JSON protocol, the chunked upload
// and the Hermes sampling profiler. Platform code supplies what the hello says (`HelloInfo`) and when the link
// starts; it owns the transport on iOS devices (a listener on the CoreDevice tunnel) and hands connected sockets
// to `serve`.

#include <functional>
#include <mutex>
#include <sstream>
#include <string>

namespace facebook::jsi {
class Runtime;
}

namespace tracesift {

/// Runs a function on a JS runtime's own thread and waits for it. False when the runtime is gone.
using JsExecutor = std::function<bool(const std::function<void(facebook::jsi::Runtime&)>&)>;

/// What the hello message names. Evaluated for each connection, because the bundle and dev server are looked up
/// at run time.
struct HelloInfo {
  std::string app;
  /// "ios" or "android".
  std::string platform;
  std::string bundle;
  std::string device;
  /// Empty when the app is not running from a dev server.
  std::string devServer;
};

class ProfilerLinkCore {
public:
  explicit ProfilerLinkCore(std::function<HelloInfo()> hello, std::function<void(const std::string&)> log);

  /// Dial 127.0.0.1:`port` forever, serving the CLI whenever a connection is up. Never returns.
  [[noreturn]] void dialLoop(int port);

  /// Speak the protocol on a connected socket until it closes. Does not close it.
  void serve(int fd);

  /// Tell the link which runtime to profile. Called by the app's JS (through the TracesiftProfiler hybrid object) on
  /// that runtime's thread; the last caller wins for the next recording. A recording already running stays on the runtime
  /// that registered with Hermes, which is also the one it unregisters. Hermes' `registerForProfiling` binds the sampler to the calling
  /// thread, so recordings start and stop through this executor instead of on the link thread.
  static void attachRuntime(JsExecutor executor);

  /// Stop a sampler a dropped connection left running. Safe to call when none is.
  void stopSamplingIfActive();

  /// A TCP socket with TCP_NODELAY set and SIGPIPE suppressed. -1 on failure.
  static int makeSocket(int family);

  /// Seconds between connection attempts.
  static constexpr int kRetrySeconds = 2;

private:
  std::function<HelloInfo()> hello_;
  std::function<void(const std::string&)> log_;
  // Only touched from the link thread.
  bool sampling_ = false;
  // Whether the attached runtime is registered with Hermes' sampler. Unregistering one that is not is a fatal
  // error in Hermes, so this gates every unregister.
  bool registered_ = false;
  // The runtime `registered_` refers to; stop and cleanup run on it, whatever attached since.
  JsExecutor registeredExecutor_;

  static std::mutex executorMutex_;
  static JsExecutor executor_;
  static JsExecutor currentExecutor();
  static bool runOn(const JsExecutor& executor, const std::function<void(facebook::jsi::Runtime&)>& work);
  void clearRecordingState();
  void disableSamplerAfterRuntimeLoss();
  void stopOnJs(facebook::jsi::Runtime& runtime, std::ostringstream* dump);

  bool handle(const std::string& line, int fd);
  bool sendProfile(const std::string& profile, long id, int fd);
};

/// Helpers the protocol needs.
namespace protocol {
std::string jsonEscape(const std::string& text);
std::string base64(const std::string& bytes);
struct Message {
  std::string type;
  long id = 0;
  double hz = 0;
  bool hasHz = false;
};
/// Reads `type`, `id` and `hz` from a JSON object. False when the line is not an object.
bool parseMessage(const std::string& line, Message& out);
} // namespace protocol

/// The Android gate, kept apart from the system-property reads so it can be tested.
namespace gate {
constexpr int kDefaultPort = 8089;
struct Decision {
  bool enabled = false;
  int port = kDefaultPort;
  /// What decided, for the log line.
  std::string reason;
};
/// `flag` is `debug.tracesift.<package>`, `portValue` is `debug.tracesift.<package>.port`, both as read ("" when
/// unset). First match wins: "0"/"false" is off; "1"/"true" is on; a Debug run is on; otherwise off.
Decision decide(const std::string& flag, const std::string& portValue, bool debugRun);
} // namespace gate

} // namespace tracesift
