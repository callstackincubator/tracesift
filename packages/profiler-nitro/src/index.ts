import { TracesiftProfiler } from './TracesiftProfiler.nitro'

export { TracesiftProfiler } from './TracesiftProfiler.nitro'

// Importing the package hands this runtime to the profiler link. Hermes' sampler is bound to the thread that
// registers, so only this runtime is sampled and the app needs no runtime-wide sampler flag.
new TracesiftProfiler().attach()
