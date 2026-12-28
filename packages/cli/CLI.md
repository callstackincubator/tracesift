# TraceSift CLI

Managed local AI-assisted CPU profile analysis. Requires macOS or Linux and Node.js ≥22.19.0. npm is needed to install the CLI; Git and build tools are not needed to run it.

```sh
npm install -g @callstack/tracesift
tracesift init
tracesift start
tracesift explore /path/to/analysis.json --task 0
tracesift explore /path/to/react-analysis.json --commit 1.2
tracesift record targets --platform rn
tracesift record start --platform rn
tracesift record start --platform nitro
tracesift record stop
```

`init` downloads the immutable, platform-specific web app archive selected by your CLI release, verifies its size and SHA-256 checksum, and installs it locally. It needs internet access to fetch the release artifact. Supported targets are macOS and Linux on arm64 or x64.

`start` serves the production app on `127.0.0.1:3000`, opens the browser after readiness, and keeps server logs in your terminal. Use `--port 3001` or `--no-open` as needed. Ctrl+C stops the server. Configure the provider, authentication method, and model through **Analysis settings** in the web interface. OpenAI and Callstack use API keys; ChatGPT Codex uses Plus/Pro subscription OAuth; Anthropic supports Claude OAuth or an API key. Codex offers browser or device-code sign-in. PI OAuth is experimental, and Claude extra usage may be billed separately. Model changes apply immediately, without restarting the server. No billable validation request is made; provider availability and account access are checked on the first analysis.

`explore` opens a CPU task or React commit from a compact TraceSift analysis file in the running local web app. Use `--task <index>` for a CPU task, optionally with `--focus <node-id>`, or `--commit <root-id>.<commit-index>` for a React commit. The analysis file carries the measured card and selection metadata; full Explore data remains in the local TraceSift service and does not pass through the invoking integration.

## Recording a React Native profile

Run `tracesift record targets --platform rn` to list apps connected through Metro or the release profiler. Start a recording with `tracesift record start --platform rn`, perform the interaction, then run `tracesift record stop`. Use `--app`, `--device`, or `--target-id` to select a target. `--duration 30s` stops automatically. `record status` reports the current or last recording.

A running TraceSift receives the profile in its capture library. Otherwise the CLI writes a `.json.gz` export under `recordings/` in the TraceSift home; `--out` chooses a different path. `--sink ingest|local` forces one mode. For release builds, `tracesift profile build` prepares and installs a profiler-enabled app; see [the profiler package](../profiler/README.md).

## Recording a NitroUI profile

NitroUI (react-nitro) apps run Static Hermes with no Metro or inspector in any build, so `--platform nitro` skips Metro and listens for the app on the profiler port (`--profiler-port`, default 8089) in debug and release builds. Debug runs (`nitro-ui ios` against the dev server) start the in-app link automatically; set `TracesiftProfilingEnabled` to `false` in Info.plist to opt out, or launch with `-TracesiftProfilingEnabled YES` to force it on. For Release run `tracesift profile build --platform nitro` in the app root to add the profiler module and its one import line, build the Release configuration armed, and install it on the booted simulator or a wired iPhone (`--device`), then `tracesift record start --platform nitro`, interact, and `tracesift record stop`. The release source map is kept at `.nitro/tracesift/<ios|android>/main.hbc.map`; `--source-map` names another. On Android the same commands work with an emulator or USB device: `profile build --platform nitro --device <adb serial>` builds with `nitro-ui android --release --build-only --abi <the device's ABI>`, installs, arms the per-package `debug.tracesift.<package>` property, runs `adb reverse` and launches; pass `--os android|ios` when both kinds of device are attached. With several Android devices attached, `record start --platform nitro --device <adb serial>` records that device's app: the CLI keeps the port reversed on that device only, because every Android app arrives as the same loopback connection. The command adds `import '@callstack/tracesift-profiler-nitro'` to the top of the app's entry file (`entry` in `app.json`, default `src/index.tsx`; `.ts`, `.tsx`, `.js` or `.jsx`) unless it is already there, prints the file, and fails naming the line if it finds no entry file. The import registers the app's JS runtime with Hermes' sampler; NitroUI itself needs no change. With `--no-install` it edits no source and prints the line to add; a debug run needs the same import. See [the NitroUI profiler package](../profiler-nitro/README.md).

## Local integrations

After the server is ready, `start` writes `service.json` in the TraceSift home. The mode-`0600` descriptor advertises the loopback base URL, TraceSift and integration API versions, owning process IDs, process instance, start time, and a random bearer token. It is removed when that server stops. Local integrations should validate the version and live process, authenticate every request with the bearer token, and treat an unreachable endpoint as a stale descriptor.

Integration API v1 provides authenticated health, profile analysis, per-card handoff, and React commit-timeline endpoints below `/api/integration/v1`. Analysis accepts a multipart `profile` plus an optional `profileType` of `auto`, `cpu`, or `react`; it returns the same ordered measured cards used by the web app. Handoff accepts an `analysisId` and `cardId` and returns the same deterministic investigation handoff as the matching web card. `GET /api/integration/v1/react-explore?analysisId=...` returns the full React drill-down for an analyzed React profile — `explore`, every commit against the clock with the tree each rendered, plus the `cards` behind them — the same data the web Explore view reads. It is not part of the analysis response because the timeline runs to several megabytes on a real recording; request it only when a reader opens the drill-down, and expect a 404 for an analysis that carries no timeline. Responses grow additively within a version: new fields may appear, existing ones keep their meaning. The API remains loopback-only and the raw upload is not included in the descriptor or response.

## Local files

The default home is `~/.tracesift`; set `TRACE_SIFT_HOME` to an absolute alternate directory to isolate an installation. `app/` contains the installed standalone web app, `config.json` stores the selected provider/model, authentication method, and API keys, `auth.json` stores TraceSift OAuth credentials, `process.json` is the active operation lock, `service.json` is the active local-integration descriptor, `record.json` and `record.log` belong to `record`, `recordings/` holds traces captured with no TraceSift running. Credentials are plaintext at rest with mode `0600` inside a `0700` home. Keys and tokens are submitted only to the local server, are never returned to the browser, and are not logged. TraceSift never reads `~/.pi/agent/auth.json`. Clearing all credentials removes TraceSift's selected model, API keys, and OAuth connections.

Replacing an installation requires its server to be stopped. Download and verification run in a staging directory; failures preserve the existing app and configuration. Repeating `init` for a complete matching release does nothing. Updating the globally installed CLI does not update the app until you run `init` again.

## Troubleshooting

- Missing/incomplete installation or version mismatch: run `tracesift init`.
- Missing model or rejected authentication: open **Analysis settings** and save a supported model with an API key or connected subscription.
- Occupied port: choose another with `--port`.
- Browser did not open: use the URL printed in the terminal.
- Active operation: stop the existing CLI/server first. Dead process locks recover automatically; if a lock is malformed, stop all TraceSift processes before manually removing `process.json`.
- Install failure: fix the prerequisite, download, or verification error printed above and rerun `init`.

## Releases

The published CLI contains `release.json` with its app version, immutable source revision, GitHub release tag, and the URL, SHA-256, and size of each supported platform archive. The release workflow builds and tests four native archives (`darwin`/`linux` × `arm64`/`x64`), uploads them to a draft GitHub Release, publishes the CLI with npm OIDC trusted publishing, then makes the release public. Changesets opens the version PR after a committed Changeset reaches `main`. To test the complete packaged flow locally without publishing or pushing a commit, run `npm run test:release:local` from the repository root. Add `-- --keep-open` to inspect the installed app in a browser and run a manual analysis. See [Contributing](../../CONTRIBUTING.md) for release setup, checks, and retry instructions.
