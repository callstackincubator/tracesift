---
"@callstack/tracesift": minor
"@callstack/tracesift-explore": minor
"@callstack/tracesift-profiler-nitro": minor
---

Record JavaScript profiles from NitroUI (react-nitro) apps on iOS and Android. The new `@callstack/tracesift-profiler-nitro` module streams Hermes samples over the profiler link in debug and release builds, starting by itself in Debug runs. `record --platform nitro` and `profile build --platform nitro` capture and symbolicate them, through the dev server in debug and `main.hbc.map` in release. The app imports the module once, which registers only its own JS runtime with Hermes' sampler, so NitroUI needs no patch. `profile build --platform nitro` adds that one import to the app's entry file, or with `--no-install` prints the line to add.
