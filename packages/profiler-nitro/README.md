# @callstack/tracesift-profiler-nitro

Record a CPU profile from a [Nitro UI](https://github.com/callstackincubator/react-nitro) app on iOS and Android, and open it in tracesift.

## Profiling a Release build

Run these from the root of your Nitro UI app. `profile build` makes a Release build with profiling turned on, installs it and launches it.

### iOS

```bash
npx tracesift profile build --platform nitro
npx tracesift record start --platform nitro
# use the app
npx tracesift record stop
```

This uses the booted simulator. To pick a specific simulator or a wired iPhone, add `--device <udid|name>` to each command.

### Android

Attach an emulator or a USB device, then pass its serial (`adb devices`):

```bash
npx tracesift profile build --platform nitro --device <adb serial>
npx tracesift record start --platform nitro --device <adb serial>
# use the app
npx tracesift record stop
```

Keep the app in the foreground while recording. Android freezes a backgrounded app, so the recording fails with "The app did not finish sending the profile in time".

If an iOS simulator and an Android device are both attached, pass `--os android` or `--device <serial>`.

### What `profile build` changes

It adds this package to your `package.json` and one import line to your entry file (the `entry` in `app.json`, default `src/index.tsx`):

```ts
import '@callstack/tracesift-profiler-nitro'
```

Pass `--no-install` to skip both edits and add them yourself.

## Profiling a Debug build

Add the import above, start the dev server, run the app and record:

```bash
bun run start
bun run ios
npx tracesift record start --platform nitro
npx tracesift record stop
```

## Function names

Tracesift needs a source map to show your original function names.

- **Release:** `profile build` saves the map to `.nitro/tracesift/<ios|android>/main.hbc.map`. For a build you made yourself, pass `--source-map <path>`.
- **Debug:** the dev server provides it automatically.

Code inside React, the renderer and Nitro UI itself is compiled to native code in Release, so it won't show as JavaScript. Its time is attributed to the app function that called it, or to a `[HostFunction] <name>` frame for a native call.

## Troubleshooting

| Problem | Fix |
|---|---|
| `The app's JavaScript has not attached the profiler` | Add `import '@callstack/tracesift-profiler-nitro'` to your entry file. |
| No app listed by `tracesift record targets --platform nitro` | Rebuild with `profile build`. A plain Release build has profiling off on purpose. |
| Frames show as bytecode offsets | Pass `--source-map <path>` to `record start`. |
| Android: no connection | Check `adb logcat -s TracesiftProfiler`; it says whether profiling is on and why. |

## Good to know

- Profiling is **off in plain Release builds** and opens no socket. Only `profile build` turns it on.
- The profile covers JavaScript. Native UI work isn't included.
- The app must run on Hermes.
- Nitro UI is pre-1.0. This package is tested against Nitro UI `main`.
