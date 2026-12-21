#pragma once

#include <TracesiftProfiler/HybridTracesiftProfilerSpec.hpp>

namespace margelo::nitro::tracesift {

class HybridTracesiftProfiler final : public HybridTracesiftProfilerSpec {
public:
  bool isLinked() override;
};

} // namespace margelo::nitro::tracesift
