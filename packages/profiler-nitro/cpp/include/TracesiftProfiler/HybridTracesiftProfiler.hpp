#pragma once

#include <NitroModules/HybridClass.hpp>
#include <TracesiftProfiler/HybridTracesiftProfilerSpec.hpp>
#include <jsi/jsi.h>

namespace margelo::nitro::tracesift {

namespace jsi = facebook::jsi;

/**
 * `attach` needs the calling `jsi::Runtime`, which typed Nitro methods do not receive, so it is a raw JSI method that
 * shadows the generated one on this class's own prototype.
 */
class HybridTracesiftProfiler final : public HybridTracesiftProfilerSpec {
public:
  struct Class {
    using Base = HybridTracesiftProfilerSpec::Class;
    static constexpr const char* name = "TracesiftProfiler";
    static const std::shared_ptr<const HybridClass>& get();
  };

  HybridTracesiftProfiler() : HybridObject() {}

  bool isLinked() override;
  // Unreachable from JS: the raw method below shadows it.
  void attach() override;

  jsi::Value attachRaw(jsi::Runtime& runtime, const jsi::Value& thisValue, const jsi::Value* args, size_t count);

protected:
  const std::shared_ptr<const HybridClass>& getHybridClass() override {
    return Class::get();
  }
};

} // namespace margelo::nitro::tracesift
