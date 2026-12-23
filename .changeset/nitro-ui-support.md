---
"@callstack/tracesift": minor
"@callstack/tracesift-profiler-nitro": minor
---

Record JavaScript profiles from NitroUI (react-nitro) apps on iOS and Android. The new `@callstack/tracesift-profiler-nitro` module streams Hermes samples over the profiler link in debug and release builds, starting by itself in Debug runs. `record --platform nitro` and `profile build --platform nitro` capture and symbolicate them, through the dev server in debug and `main.hbc.map` in release. NitroUI needs a one-line runtime patch until sampling support lands upstream.
