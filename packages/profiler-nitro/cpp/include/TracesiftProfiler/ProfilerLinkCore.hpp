#pragma once

// The tracesift profiler link, shared by iOS and Android: the newline-delimited JSON protocol, the chunked upload
// and the Hermes sampling profiler. Platform code supplies what the hello says (`HelloInfo`) and when the link
// starts; it owns the transport on iOS devices (a listener on the CoreDevice tunnel) and hands connected sockets
// to `serve`.

#include <functional>
#include <string>

namespace tracesift {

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
