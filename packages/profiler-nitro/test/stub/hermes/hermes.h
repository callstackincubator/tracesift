// A stand-in for <hermes/hermes.h> so the protocol core builds on a host without the engine. The runtime and the
// sampler record what the core asks of them, so the host test can check registration order and counts.
#pragma once
#include <ostream>
#include <type_traits>

namespace facebook {
namespace jsi {
class Runtime {
public:
  virtual ~Runtime() = default;
};
} // namespace jsi
namespace hermes {
struct IHermes : jsi::Runtime {
  bool registered = false;
  int registerCalls = 0;
  int unregisterCalls = 0;
  // Real Hermes aborts (`hermes_fatal`) on this; the stub counts it so the test can assert it never happens.
  int badUnregisters = 0;
  void registerForProfiling() { registerCalls++; registered = true; }
  void unregisterForProfiling() {
    unregisterCalls++;
    if (!registered) badUnregisters++;
    registered = false;
  }
};
struct IHermesRootAPI {
  int enableCalls = 0;
  int disableCalls = 0;
  void enableSamplingProfiler(double) { enableCalls++; }
  void disableSamplingProfiler() { disableCalls++; }
  void dumpSampledTraceToStream(std::ostream& out) { out << "{\"samples\":[]}"; }
};
inline IHermesRootAPI* makeHermesRootAPI() {
  static IHermesRootAPI root;
  return &root;
}
} // namespace hermes
namespace jsi {
template <class T, class U> T* castInterface(U* u) {
  if constexpr (std::is_same_v<T, hermes::IHermesRootAPI>) return u;
  else return static_cast<T*>(u);
}
} // namespace jsi
} // namespace facebook
