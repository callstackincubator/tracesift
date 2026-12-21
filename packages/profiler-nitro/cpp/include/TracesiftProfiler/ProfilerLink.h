#pragma once

#ifdef __cplusplus
extern "C" {
#endif

/// Called once by NitroUI when it registers the app's modules, before any JavaScript runs
/// (`nitroUI.ios.appInitializer` in package.json). Starts the profiler link when
/// `TracesiftProfilingEnabled` is true in the Info.plist, and does nothing otherwise.
void TracesiftProfilerStart(void);

/// Whether `TracesiftProfilerStart` started the link.
bool TracesiftProfilerIsLinked(void);

#ifdef __cplusplus
}
#endif
