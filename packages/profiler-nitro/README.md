# @callstack/tracesift-profiler-nitro

Record a Hermes CPU profile from a [NitroUI](https://github.com/callstackincubator/react-nitro) (react-nitro) app, with tracesift. **iOS only for now.**

NitroUI runs JavaScript on Static Hermes with no React Native and no Chrome DevTools protocol in any build, so neither of tracesift's React Native routes (Metro/CDP, `@callstack/tracesift-profiler`) can reach it. This package is a NitroUI native module that drives Hermes' sampling profiler directly and dials the tracesift CLI over the same in-app TCP link, in debug and release builds alike.

## Requirement: a NitroUI patch (until it lands upstream)

NitroUI creates its Hermes runtime without the sampling profiler registered, so Hermes dumps an empty profile. The runtime needs `.withEnableSampleProfiling(true)` in `createHermesRuntime`. The change is kept here as a patch against the react-nitro repository:

```bash
cd /path/to/react-nitro
git apply /path/to/tracesift/packages/profiler-nitro/patches/nitro-ui-runtime-enable-sample-profiling.patch
```

It is one line per platform (`JSRuntime.cpp` for iOS, `AndroidRuntime.cpp` for the Android follow-up). Without it, `tracesift record` fails with "returned an empty profile".

## Use it

From the root of your NitroUI app:

```bash
npx tracesift profile build --platform nitro   # Release build, armed, installed on the booted simulator, launched
npx tracesift record start --platform nitro
# interact with the app
npx tracesift record stop
```

`profile build --platform nitro` adds this package as a dependency, runs `nitro-ui ios --release --build-only`, keeps the build's `main.hbc.map` at `.nitro/tracesift/main.hbc.map`, arms the **built app's** Info.plist (your project is unchanged) and installs it. Pass `--device <udid|name>` for a booted simulator or a wired iPhone.

The module starts itself at launch through NitroUI's `nitroUI.ios.appInitializer`; there is nothing to import.

## The gate

The link is **off unless the build is armed**: the Info.plist key `TracesiftProfilingEnabled` must be `true` (the same key as the React Native package). `profile build` sets it in the built app only. An unarmed app opens no socket.

## Symbolication

| Build | Where the map comes from |
|---|---|
| Release | `main.hbc.map`, written by NitroUI's Xcode phase. `profile build` keeps a copy at `.nitro/tracesift/main.hbc.map`; otherwise pass `--source-map <path>`. |
| Debug | The dev server (`nitro-ui start`) holds the maps in memory; frames are resolved by POSTing them to its `/symbolicate` route. |

Release frames are reported by Hermes at bytecode positions in `app:///main.hbc` and resolved through the map. The bundler's module-initialiser wrappers (`init_<Module>`) have no original position and stay as bytecode offsets, so a release capture is `partial` by design.

## What a profile contains

- The sampler covers the thread NitroUI's JS runs on: the main thread. Native UI work is not in the profile, same as React Native.
- React, the renderer and NitroUI core are compiled to native code with `shermes` in release, so they do not appear as JS frames; time spent in them is attributed to the calling app function or to `[HostFunction] <name>`, a Nitro native call.
- `[HostFunction] …` and `[Native] …` frames are classified as native.

## Limits

- iOS simulator and wired iPhone only; Android is a follow-up (the patch already covers the runtime side).
- NitroUI is pre-1.0 and `nitro-core` ships nightlies. Tested against NitroUI 0.7.0 on `main` with the patch above.
- A Debug build run from Xcode without the dev server ships plain `main.js` and no map; it records, but frames cannot be symbolicated.
