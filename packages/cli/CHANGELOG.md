# @callstack/tracesift

## 0.8.0

### Minor Changes

- 01fa7c9: Record JavaScript profiles from NitroUI (react-nitro) apps on iOS and Android. The new `@callstack/tracesift-profiler-nitro` module streams Hermes samples over the profiler link in debug and release builds, starting by itself in Debug runs. `record --platform nitro` and `profile build --platform nitro` capture and symbolicate them, through the dev server in debug and `main.hbc.map` in release. The app imports the module once, which registers only its own JS runtime with Hermes' sampler, so NitroUI needs no patch. `profile build --platform nitro` adds that one import to the app's entry file, or with `--no-install` prints the line to add.

## 0.7.1

### Patch Changes

- 0b4ed47: An empty React Native release recording now explains that Hermes has one sampling profiler per app, so another library driving it (for example an error-monitoring SDK with JS profiling on) can reset or collect its samples mid-recording, instead of only suggesting a longer recording.

## 0.7.0

### Minor Changes

- 64dedfa: Record React Native JavaScript profiles from debug and release builds. The CLI discovers running Metro targets and profiler-enabled release apps, records Hermes samples, and exports an enhanced trace to a running TraceSift service or a local `.json.gz` file. `profile build` prepares, installs, and launches profiler-enabled Android and iOS builds, including connected devices. Captures retain source maps and symbolicated frame names for analysis.

## 0.6.0

### Minor Changes

- 3e998d5: feat: expose explore package with UI and APIs

## 0.5.0

### Minor Changes

- c035706: Add `tracesift explore <analysis-path>` with task and function-focus selection for local integrations.

## 0.4.1

### Patch Changes

- 624c272: pick the busiest CPU profile in multi-thread traces instead of an idle one
- b982268: add across the profile, "what it called" views

## 0.4.0

### Minor Changes

- b620953: Add Explore View with Timeline, Flame graph, Call tree and culprits

## 0.3.1

### Patch Changes

- 391ff5a: bundle dynamically imported pi files

## 0.3.0

### Minor Changes

- 4742119: configure using subscription from existing harnesses

## 0.2.2

### Patch Changes

- c185fe8: Use the main TraceSift README on the npm package page and include the MIT license.

## 0.2.1

### Patch Changes

- 67da2f4: reserve logs only for development builds

## 0.2.0

### Minor Changes

- 0581de2: Install platform-specific prebuilt TraceSift app artifacts instead of cloning and building the app locally.
