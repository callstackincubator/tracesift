Captured 2026-12-22 from react-nitro's example app (`com.margelo.nitroui.example`, react-nitro 77846d1f7 plus the
sampling-profiler patch), a Release build, on an arm64-v8a emulator (Pixel 10 Pro, Android API 36), through
`@callstack/tracesift-profiler-nitro`. 30 s at 1000 Hz: tab switches, a list screen, a scroll and a rotation (two
Activity recreations, one process). `main.hbc.map` is the map that build wrote. Release frames are mostly native: the
dump holds one resolvable JS frame (`App.tsx`), the rest are `[HostFunction]`, `[Native]` and idle.
