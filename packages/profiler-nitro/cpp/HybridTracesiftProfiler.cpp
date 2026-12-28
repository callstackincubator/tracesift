#include <NitroModules/Dispatcher.hpp>
#include <TracesiftProfiler/HybridTracesiftProfiler.hpp>
#include <TracesiftProfiler/ProfilerLink.h>
#include <TracesiftProfiler/ProfilerLinkCore.hpp>

#include <memory>
#include <stdexcept>

namespace margelo::nitro::tracesift {

const std::shared_ptr<const HybridClass>& HybridTracesiftProfiler::Class::get() {
  static const auto hybridClass = HybridClass::create<Class>([](HybridClass& clazz) {
    clazz.registerRawHybridMethod("attach", 0, &HybridTracesiftProfiler::attachRaw);
  });
  return hybridClass;
}

bool HybridTracesiftProfiler::isLinked() {
  return TracesiftProfilerIsLinked();
}

void HybridTracesiftProfiler::attach() {
  throw std::runtime_error("TracesiftProfiler.attach must be called through its raw JSI method");
}

jsi::Value HybridTracesiftProfiler::attachRaw(jsi::Runtime& runtime, const jsi::Value&, const jsi::Value*, size_t) {
  std::shared_ptr<Dispatcher> dispatcher = Dispatcher::getRuntimeGlobalDispatcher(runtime);
  if (dispatcher == nullptr) throw jsi::JSError(runtime, "TracesiftProfiler.attach found no dispatcher for this runtime");
  // A weak reference: the executor must not keep a torn-down runtime's dispatcher alive, and fails once it is gone.
  ::tracesift::ProfilerLinkCore::attachRuntime(
      [weak = std::weak_ptr<Dispatcher>(dispatcher), runtimePtr = &runtime](const std::function<void(jsi::Runtime&)>& work) {
        auto strong = weak.lock();
        if (strong == nullptr) return false;
        strong->runSync([&] { work(*runtimePtr); });
        return true;
      });
  return jsi::Value::undefined();
}

} // namespace margelo::nitro::tracesift
