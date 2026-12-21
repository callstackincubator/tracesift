#include <TracesiftProfiler/HybridTracesiftProfiler.hpp>
#include <TracesiftProfiler/ProfilerLink.h>

namespace margelo::nitro::tracesift {

bool HybridTracesiftProfiler::isLinked() {
  return TracesiftProfilerIsLinked();
}

} // namespace margelo::nitro::tracesift
