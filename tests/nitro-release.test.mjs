import assert from 'node:assert/strict';
import fs from 'node:fs';
import zlib from 'node:zlib';
import { test } from 'node:test';
import { parseTraceryProfile, traceryToCpuProfile } from '../packages/cli/src/hermes-profile.js';
import { coerceCdpProfile } from '../src/lib/js-profile.ts';
import { classifyByRule } from '../src/lib/frame-classes.ts';
import { symbolicateProfile } from '../src/lib/symbolicate.ts';
import { extractTasks } from '../src/lib/tasks.ts';

/** A real capture of react-nitro's example app (NitroUI, Static Hermes, iOS simulator, Release) taken
 * through @callstack/tracesift-profiler-nitro, with the `main.hbc.map` its build wrote. */
const DIRECTORY = new URL('../test-fixtures/nitro-ios-release/', import.meta.url);
const BUNDLE = 'app:///main.hbc';

function load() {
  const text = zlib.gunzipSync(fs.readFileSync(new URL('tracery.json.gz', DIRECTORY))).toString('utf8');
  const profile = traceryToCpuProfile(parseTraceryProfile(text), { bundleUrl: BUNDLE });
  const sourceMap = JSON.parse(fs.readFileSync(new URL('main.hbc.map', DIRECTORY), 'utf8'));
  const info = symbolicateProfile(profile, [{ url: BUNDLE, sourceMapUrl: '', sourceMap }]);
  return { profile, info };
}

test('the capture is a Tracery profile the existing conversion reads', () => {
  const { profile } = load();
  assert.ok(profile.samples.length > 10_000, `${profile.samples.length} samples`);
  assert.equal(JSON.parse(fs.readFileSync(new URL('hello.json', DIRECTORY), 'utf8')).framework, 'nitro');
});

test('app frames resolve through main.hbc.map to the example app\'s own files', () => {
  const { profile, info } = load();
  assert.deepEqual(info.failures, []);
  const urls = new Set(profile.nodes.map(({ callFrame }) => callFrame.url));
  for (const file of ['../src/App.tsx', '../src/index.tsx', '../src/InitialSheetScreen.tsx', '../src/LinearGradientScreen.tsx']) {
    assert.ok(urls.has(file), `no frame in ${file}`);
  }
  const resolved = profile.nodes.find(({ callFrame }) => callFrame.url === '../src/index.tsx');
  // The bytecode position Hermes reported is kept beside the resolved one.
  assert.equal(resolved.callFrame.bundleUrl, BUNDLE);
});

test('partial is the bundler\'s module wrappers, which the map has no original position for', () => {
  const { profile, info } = load();
  assert.equal(info.state, 'partial');
  assert.equal(info.totalMappableFrameCount, 24);
  assert.equal(info.symbolicatedFrameCount, 13);
  const stillBundle = profile.nodes.filter(({ callFrame }) => callFrame.url === BUNDLE).map(({ callFrame }) => callFrame.functionName);
  // `init_<Module>` is the lazy initialiser the bundler wraps every module in, and the two bundle roots.
  assert.deepEqual([...new Set(stillBundle)].sort(), ['', './app.js', 'global', 'init_App', 'init_InitialSheetScreen', 'init_ScrollContentOffsetScreen', 'init_src$3'].sort());
});

test('Nitro host calls and engine natives are native, the app\'s own functions are app', () => {
  const { profile } = load();
  const classOf = (name) => {
    const node = profile.nodes.find(({ callFrame }) => callFrame.functionName === name);
    assert.ok(node, `no frame ${name}`);
    return classifyByRule(node.callFrame);
  };
  assert.equal(classOf('[HostFunction] appendChild'), 'native');
  assert.equal(classOf('[HostFunction] NavigationTabs'), 'native');
  assert.equal(classOf('[Native] objectGetOwnPropertyDescriptor'), 'native');
  assert.equal(classOf('LinearGradientScreen'), 'app');
});

test('the NitroUI renderer is framework internals, wherever its source path lands', () => {
  const frame = (url) => ({ functionName: 'commitUpdate', url, scriptId: '1', lineNumber: 0, columnNumber: 0 });
  assert.equal(classifyByRule(frame('../../../packages/nitro-ui-renderer/src/NitroRendererHostConfig.ts')), 'framework');
  assert.equal(classifyByRule(frame('/node_modules/nitro-ui-renderer/src/NitroRendererHostConfig.ts')), 'framework');
  assert.equal(classifyByRule(frame('../src/Screen.tsx')), 'app');
});

/** A Debug capture of the same app through its dev server, already resolved by `tracesift record`. */
test('a debug capture arrives symbolicated, with React internals told apart from the app', () => {
  const raw = JSON.parse(zlib.gunzipSync(fs.readFileSync(new URL('../test-fixtures/nitro-ios-debug/trace.json.gz', import.meta.url))));
  const profile = coerceCdpProfile(raw);
  const byUrl = (part) => profile.nodes.filter(({ callFrame }) => callFrame.url.includes(part));
  const app = byUrl('src/App.tsx').find(({ callFrame }) => callFrame.functionName === 'onTap');
  assert.ok(app, 'no onTap frame');
  assert.equal(app.callFrame.url, 'src/App.tsx');
  assert.equal(classifyByRule(app.callFrame), 'app');
  assert.equal(classifyByRule(byUrl('react-reconciler.development.js')[0].callFrame), 'framework');
  assert.equal(classifyByRule(byUrl('packages/nitro-ui-renderer/')[0].callFrame), 'framework');
  assert.equal(classifyByRule(byUrl('@react-navigation/core/')[0].callFrame), 'library');
});

test('time the runtime spent waiting is idle, so the recording is cut into tasks instead of one long block', () => {
  const { profile } = load();
  const { tasks } = extractTasks(profile);
  const recordingMs = (profile.timeDeltas.reduce((sum, delta) => sum + delta, 0)) / 1000;
  // Before root-only samples were marked idle this was a single task covering the whole recording.
  assert.ok(tasks.length > 1, `${tasks.length} task`);
  const busyMs = tasks.reduce((sum, task) => sum + task.durationMs, 0);
  assert.ok(busyMs < recordingMs * 0.2, `${busyMs} ms busy of ${recordingMs} ms`);
});
