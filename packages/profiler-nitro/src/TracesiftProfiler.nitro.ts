import { Android, iOS, type HybridObject } from 'nitro-core'

export * from '#nitro/TracesiftProfiler'

/**
 * Handle on the tracesift profiler link. The link starts on its own at launch when profiling is enabled for the app
 * (iOS: Info.plist `TracesiftProfilingEnabled`; Android: the `debug.tracesift.<package>` system property); this object
 * only reports on it.
 */
@iOS({
  language: 'c++',
  implementation: {
    className: 'HybridTracesiftProfiler',
    include: '<TracesiftProfiler/HybridTracesiftProfiler.hpp>',
  },
})
@Android({
  language: 'c++',
  implementation: {
    className: 'HybridTracesiftProfiler',
    include: '<TracesiftProfiler/HybridTracesiftProfiler.hpp>',
  },
})
export declare class TracesiftProfiler extends HybridObject {
  public constructor()

  /**
   * Hands this runtime to the profiler link, so a recording samples only this runtime. Call it once, on the JS thread
   * of the runtime to profile; importing the package does it for the default runtime.
   */
  attach(): void

  /** True when this build started the profiler link, that is, profiling is enabled for this app. */
  isLinked(): boolean
}
