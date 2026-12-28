// Host test of the protocol core shared by iOS and Android: `sh test/run.sh`.
#include <TracesiftProfiler/ProfilerLinkCore.hpp>

#include <hermes/hermes.h>
#include <sys/socket.h>
#include <unistd.h>

#include <cstdio>
#include <cstdlib>
#include <string>
#include <thread>

using namespace tracesift;

static int failures = 0;
#define CHECK(condition) do { if (!(condition)) { std::fprintf(stderr, "FAILED %s:%d %s\n", __FILE__, __LINE__, #condition); failures++; } } while (0)

using facebook::hermes::IHermes;

// A stand-in for a runtime's JS thread: runs the work inline while the "runtime" is alive.
static JsExecutor executorFor(IHermes* runtime, const bool* alive) {
  return [runtime, alive](const std::function<void(facebook::jsi::Runtime&)>& work) {
    if (!*alive) return false;
    work(*runtime);
    return true;
  };
}

// One link connection over a socket pair: the core serves one end, the test speaks the CLI's side.
struct Link {
  ProfilerLinkCore core{[] { return HelloInfo{}; }, [](const std::string&) {}};
  int cli = -1;
  std::thread server;
  std::string pending;

  Link() {
    int fds[2];
    socketpair(AF_UNIX, SOCK_STREAM, 0, fds);
    cli = fds[1];
    int serving = fds[0];
    server = std::thread([this, serving] { core.serve(serving); close(serving); });
    readLine();  // hello
  }
  std::string readLine() {
    for (;;) {
      size_t newline = pending.find('\n');
      if (newline != std::string::npos) {
        std::string line = pending.substr(0, newline);
        pending.erase(0, newline + 1);
        return line;
      }
      char buffer[4096];
      ssize_t count = recv(cli, buffer, sizeof(buffer), 0);
      if (count <= 0) return "";
      pending.append(buffer, static_cast<size_t>(count));
    }
  }
  void send(const std::string& line) {
    std::string out = line + "\n";
    ::send(cli, out.data(), out.size(), 0);
  }
  // Reads until a message of this type, returning it.
  std::string until(const char* type) {
    for (;;) {
      std::string line = readLine();
      if (line.empty() || line.find(std::string("\"type\":\"") + type + "\"") != std::string::npos) return line;
    }
  }
  // Closes the connection like a dropped CLI and waits for the core to notice.
  void drop() {
    close(cli);
    server.join();
  }
};

static void testReattach() {
  using facebook::hermes::makeHermesRootAPI;
  bool alive1 = true, alive2 = true;
  IHermes r1, r2;

  // A runtime that attaches during a recording does not take over: the recording ends on the one that registered.
  ProfilerLinkCore::attachRuntime(executorFor(&r1, &alive1));
  {
    Link link;
    link.send("{\"type\":\"start\",\"id\":1}");
    link.send("{\"type\":\"start\",\"id\":2}");
    CHECK(link.until("error").find("already being recorded") != std::string::npos);
    ProfilerLinkCore::attachRuntime(executorFor(&r2, &alive2));
    link.send("{\"type\":\"stop\",\"id\":3}");
    CHECK(link.until("profile").find("\"last\":true") != std::string::npos);
    CHECK(r1.registerCalls == 1 && r1.unregisterCalls == 1 && !r1.registered);
    CHECK(r2.registerCalls == 0 && r2.unregisterCalls == 0);
    // The next recording uses the runtime that attached.
    link.send("{\"type\":\"start\",\"id\":4}");
    link.send("{\"type\":\"stop\",\"id\":5}");
    link.until("profile");
    CHECK(r2.registerCalls == 1 && r2.unregisterCalls == 1);
    CHECK(r1.registerCalls == 1);
    link.drop();
  }

  // The registered runtime goes away, then another one attaches: stop reports it, and nothing unregisters the new one.
  IHermes r3, r4;
  bool alive3 = true, alive4 = true;
  ProfilerLinkCore::attachRuntime(executorFor(&r3, &alive3));
  {
    Link link;
    link.send("{\"type\":\"start\",\"id\":1}");
    link.send("{\"type\":\"start\",\"id\":2}");  // answered only once the first start is handled
    link.until("error");
    alive3 = false;
    ProfilerLinkCore::attachRuntime(executorFor(&r4, &alive4));
    int disablesBefore = makeHermesRootAPI()->disableCalls;
    link.send("{\"type\":\"stop\",\"id\":3}");
    CHECK(link.until("error").find("went away") != std::string::npos);
    // The process-wide sampler is turned off even though its runtime is gone.
    CHECK(makeHermesRootAPI()->disableCalls == disablesBefore + 1);
    CHECK(r4.registerCalls == 0 && r4.unregisterCalls == 0 && r4.badUnregisters == 0);
    // The state is clear, so the new runtime records normally.
    link.send("{\"type\":\"start\",\"id\":4}");
    link.send("{\"type\":\"stop\",\"id\":5}");
    link.until("profile");
    CHECK(r4.registerCalls == 1 && r4.unregisterCalls == 1 && r4.badUnregisters == 0);
    link.drop();
  }

  // A dropped connection mid-recording unregisters the runtime that registered, not the one that attached since.
  IHermes r5, r6;
  bool alive5 = true, alive6 = true;
  ProfilerLinkCore::attachRuntime(executorFor(&r5, &alive5));
  {
    Link link;
    link.send("{\"type\":\"start\",\"id\":1}");
    link.send("{\"type\":\"start\",\"id\":2}");
    link.until("error");
    ProfilerLinkCore::attachRuntime(executorFor(&r6, &alive6));
    close(link.cli);
    link.server.join();
    link.core.stopSamplingIfActive();
    CHECK(r5.unregisterCalls == 1 && !r5.registered);
    CHECK(r6.registerCalls == 0 && r6.unregisterCalls == 0);
    link.core.stopSamplingIfActive();  // a second call has nothing to do
    CHECK(r5.unregisterCalls == 1);
  }

  // Without any attach, start says what to import and registers nothing.
  ProfilerLinkCore::attachRuntime(nullptr);
  {
    Link link;
    link.send("{\"type\":\"start\",\"id\":1}");
    CHECK(link.until("error").find("Import @callstack/tracesift-profiler-nitro") != std::string::npos);
    link.drop();
  }
  CHECK(r1.badUnregisters + r2.badUnregisters + r3.badUnregisters + r4.badUnregisters + r5.badUnregisters + r6.badUnregisters == 0);
  (void)makeHermesRootAPI;
}

int main() {
  CHECK(protocol::base64("") == "");
  CHECK(protocol::base64("f") == "Zg==");
  CHECK(protocol::base64("fo") == "Zm8=");
  CHECK(protocol::base64("foo") == "Zm9v");
  CHECK(protocol::base64("foobar") == "Zm9vYmFy");
  CHECK(protocol::jsonEscape("a\"b\\\n") == "a\\\"b\\\\\\n");
  CHECK(protocol::jsonEscape(std::string("\x01")) == "\\u0001");

  protocol::Message start;
  CHECK(protocol::parseMessage("{\"type\":\"start\",\"id\":7,\"hz\":500,\"x\":{\"a\":[1,\"}\"]}}", start));
  CHECK(start.type == "start" && start.id == 7 && start.hz == 500 && start.hasHz);
  protocol::Message stop;
  CHECK(protocol::parseMessage("{\"type\":\"stop\",\"id\":2}", stop));
  CHECK(stop.type == "stop" && stop.id == 2 && !stop.hasHz);
  protocol::Message bad;
  CHECK(!protocol::parseMessage("nope", bad));
  CHECK(!protocol::parseMessage("{\"type\":", bad));

  // The Android gate: opt-out wins, then the property, then a Debug run.
  CHECK(!gate::decide("0", "", true).enabled);
  CHECK(gate::decide("1", "", false).enabled);
  CHECK(gate::decide("1", "", false).port == 8089);
  CHECK(gate::decide("", "", true).enabled);
  CHECK(!gate::decide("", "", false).enabled);
  CHECK(!gate::decide("yes", "", false).enabled);
  CHECK(gate::decide("1", "9100", false).port == 9100);
  CHECK(gate::decide("1", "0", false).port == 8089);
  CHECK(gate::decide("1", "70000", false).port == 8089);
  CHECK(gate::decide("1", "80x", false).port == 8089);

  testReattach();

  if (failures == 0) std::puts("ok");
  return failures == 0 ? 0 : 1;
}
