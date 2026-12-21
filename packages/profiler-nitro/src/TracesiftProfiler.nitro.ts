import { iOS, type HybridObject } from 'nitro-core'

export * from '#nitro/TracesiftProfiler'

/**
 * Handle on the tracesift profiler link. The link starts on its own at launch when the app's
 * Info.plist sets `TracesiftProfilingEnabled`; this object only reports on it.
 */
@iOS({
  language: 'c++',
  implementation: {
    className: 'HybridTracesiftProfiler',
    include: '<TracesiftProfiler/HybridTracesiftProfiler.hpp>',
  },
})
export declare class TracesiftProfiler extends HybridObject {
  public constructor()

  /** True when this build started the profiler link, that is, profiling is enabled in the Info.plist. */
  isLinked(): boolean
}
