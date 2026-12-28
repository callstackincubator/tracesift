# @callstack/tracesift-profiler-nitro

Record a Hermes CPU profile from a [NitroUI](https://github.com/callstackincubator/react-nitro) (react-nitro) app, with tracesift, on iOS and Android.

NitroUI runs JavaScript on Static Hermes with no React Native and no Chrome DevTools protocol in any build, so neither of tracesift's React Native routes (Metro/CDP, `@callstack/tracesift-profiler`) can reach it. This package is a NitroUI native module that drives Hermes' sampling profiler directly and dials the tracesift CLI over the same in-app TCP link, in debug and release builds alike.

## Setup: import the module once

`tracesift profile build --platform nitro` adds this line to the top of the app's entry file (`entry` in `app.json`, default `src/index.tsx`) unless it is there, and prints the file it changed. With `--no-install` it edits nothing and tells you the line. For a debug run from the dev server, add it yourself:

```ts
import '@callstack/tracesift-profiler-nitro'
```

The import runs `TracesiftProfiler.attach()`, which hands the app's JS runtime to the profiler link. If a different runtime attaches later (a reload, an OTA fallback), the next recording uses it; one already running ends on the runtime it registered. A recording registers that runtime with Hermes (`IHermes::registerForProfiling()`) on its own JS thread when it starts and unregisters it when it stops, so only this runtime is sampled. NitroUI needs no patch and no runtime-wide `withEnableSampleProfiling` flag. Without the import, `record start` fails with "The app's JavaScript has not attached the profiler". The runtime must be Hermes.

## Use it

From the root of your NitroUI app:

```bash
npx tracesift profile build --platform nitro   # Release build, armed, installed on the booted simulator, launched
npx tracesift record start --platform nitro
# interact with the app
npx tracesift record stop
```

`profile build --platform nitro` adds this package as a dependency, runs `nitro-ui ios --release --build-only`, keeps the build's `main.hbc.map` at `.nitro/tracesift/<ios|android>/main.hbc.map`, arms the **built app's** Info.plist and installs it. The only change to your project is the one import line above, added to the entry file. Pass `--device <udid|name>` for a booted simulator or a wired iPhone.

The link starts itself at launch through NitroUI's `nitroUI.ios.appInitializer`; the import above only hands it the runtime.

## Android

Same commands, from the app root, with an emulator or a USB device attached:

```bash
npx tracesift profile build --platform nitro --device <adb serial>   # Release build, armed, installed, launched
npx tracesift record start --platform nitro --device <adb serial>
npx tracesift record stop
```

`profile build` runs `nitro-ui android --release --build-only --abi <abi>` (the ABI the device reports in `ro.product.cpu.abi`: `arm64-v8a` or `x86_64`), keeps the build's `main.hbc.map` at `.nitro/tracesift/<ios|android>/main.hbc.map`, installs the APK, arms the link, runs `adb reverse tcp:8089 tcp:8089` and launches the app. With an iOS simulator and an Android device both attached, pass `--os android` or `--device <serial>`.

The module starts itself at launch through NitroUI's `nitroUI.android.activityInitializer`. NitroUI calls that for every Activity, so the link starts once per process and keeps its socket open when an Activity is recreated, for example on rotation.

**The gate (Android).** First match wins:

1. `debug.tracesift.<package>` = `0` → **off**.
2. `debug.tracesift.<package>` = `1` → on. The port is in `debug.tracesift.<package>.port` (default 8089). `profile build` sets both:
   `adb shell setprop debug.tracesift.com.example.app 1`
3. A Debug run → on: a debuggable app (a Release APK is never debuggable).

The property is per package, so it never turns on another app's link, and it lasts until the device reboots. A plain Release build has none of these and opens no socket. `adb logcat -s TracesiftProfiler` names the rule that applied.

**Keep the app in the foreground.** Android freezes a backgrounded process, and a frozen app cannot answer `record stop`. Leaving the app (for example the back key on the first screen) during a recording ends it with "The app did not finish sending the profile in time".

**Debug symbolication.** An emulator reports the dev server as `10.0.2.2`; the CLI rewrites it to `localhost` before calling `/symbolicate`.

**Checks.** `npm test` in this package runs a host test of the shared C++ protocol core (`test/run.sh`). On a device, after `profile build`, confirm: `adb logcat -s TracesiftProfiler` shows `profiling enabled`, `tracesift record targets --platform nitro` lists the app, and a recording that spans a rotation still stops with a profile.

## Debug

No setup: start the dev server, run the app, record.

```bash
bun run start
bun run ios                                  # nitro-ui ios
npx tracesift record start --platform nitro
npx tracesift record stop
```

## The gate

The link starts when, checked in this order (first match wins):

1. Info.plist `TracesiftProfilingEnabled = false` → **off** (opt-out always wins).
2. Launch argument `-TracesiftProfilingEnabled YES` → on (e.g. `xcrun simctl launch <udid> <bundle-id> -TracesiftProfilingEnabled YES`; no re-sign needed).
3. Info.plist `TracesiftProfilingEnabled = true` → on. `profile build` sets it in the built Release app only.
4. A Debug run → on: no embedded `main.hbc` and `-NitroUIDevServerURL` set, which `nitro-ui ios` passes in Debug only.

A plain Release build (`nitro-ui ios --release`) has none of these and opens no socket. (Android has its own gate, below.) The log line `[TracesiftProfiler] profiling enabled by …` names the rule.

## Symbolication

| Build | Where the map comes from |
|---|---|
| Release | `main.hbc.map`, written by NitroUI's Xcode phase. `profile build` keeps a copy at `.nitro/tracesift/<ios|android>/main.hbc.map`; otherwise pass `--source-map <path>`. |
| Debug | The dev server (`nitro-ui start`) holds the maps in memory; frames are resolved by POSTing them to its `/symbolicate` route. |

Release frames are reported by Hermes at bytecode positions in `app:///main.hbc` on iOS and `main.js` on Android and resolved through the map. The bundler's module-initialiser wrappers (`init_<Module>`) have no original position and stay as bytecode offsets, so a release capture is `partial` by design.

## What a profile contains

- Hermes' sampler state is process-wide, but only registered runtimes are sampled and dumped. This link registers one runtime per recording, so an idle background runtime cannot take the dump. Sentry profiling or a second link registering other runtimes would still mix into the dump.
- The sampler covers the thread the attached runtime runs on. Native UI work is not in the profile, same as React Native.
- React, the renderer and NitroUI core are compiled to native code with `shermes` in release, so they do not appear as JS frames; time spent in them is attributed to the calling app function or to `[HostFunction] <name>`, a Nitro native call.
- `[HostFunction] …` and `[Native] …` frames are classified as native.

## Limits

- iOS simulator, wired iPhone, Android emulator and Android device over USB.
- NitroUI is pre-1.0 and `nitro-core` ships nightlies. Tested against NitroUI `main`, with no runtime patch.
- A Debug build run from Xcode without the dev server ships plain `main.js` and no map; it records, but frames cannot be symbolicated.
