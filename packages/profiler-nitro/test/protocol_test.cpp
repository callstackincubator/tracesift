// Host test of the protocol core shared by iOS and Android: `sh test/run.sh`.
#include <TracesiftProfiler/ProfilerLinkCore.hpp>

#include <cstdio>
#include <cstdlib>

using namespace tracesift;

static int failures = 0;
#define CHECK(condition) do { if (!(condition)) { std::fprintf(stderr, "FAILED %s:%d %s\n", __FILE__, __LINE__, #condition); failures++; } } while (0)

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

  if (failures == 0) std::puts("ok");
  return failures == 0 ? 0 : 1;
}
