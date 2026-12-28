#pragma once

#ifdef __cplusplus
extern "C" {
#endif

/// Called once by NitroUI when it registers the app's modules, before any JavaScript runs
/// (`nitroUI.ios.appInitializer` in package.json). Starts the profiler link when
/// `TracesiftProfilingEnabled` is true in the Info.plist, and does nothing otherwise. iOS only: Android starts from
/// `nitroUI.android.activityInitializer` (TracesiftProfilerModule.kt).
void TracesiftProfilerStart(void);

/// Whether the link started: `TracesiftProfilerStart` on iOS, the Android module otherwise.
bool TracesiftProfilerIsLinked(void);

#ifdef __cplusplus
}
#endif
