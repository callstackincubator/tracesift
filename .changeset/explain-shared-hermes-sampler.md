---
"@callstack/tracesift": patch
---

An empty React Native release recording now explains that Hermes has one sampling profiler per app, so another library driving it (for example an error-monitoring SDK with JS profiling on) can reset or collect its samples mid-recording, instead of only suggesting a longer recording.
