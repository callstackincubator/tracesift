import assert from 'node:assert/strict';
import fs from 'node:fs';
import zlib from 'node:zlib';
import { test } from 'node:test';
import { parseTraceryProfile, traceryToCpuProfile } from '../packages/cli/src/hermes-profile.js';
import { coerceCdpProfile } from '../src/lib/js-profile.ts';
import { classifyByRule } from '../src/lib/frame-classes.ts';
import { symbolicateProfile } from '../src/lib/symbolicate.ts';
import { extractTasks } from '../src/lib/tasks.ts';

/** A real capture of react-nitro's example app on an Android emulator (Release), taken through
 * @callstack/tracesift-profiler-nitro with the `main.hbc.map` its build wrote. See the README beside it. */
const RELEASE = new URL('../test-fixtures/nitro-android-release/', import.meta.url);
/** On Android Release the bundle asset is `main.js`, not iOS's `app:///main.hbc`. */
const BUNDLE = 'main.js';

function load() {
  const text = zlib.gunzipSync(fs.readFileSync(new URL('tracery.json.gz', RELEASE))).toString('utf8');
  const profile = traceryToCpuProfile(parseTraceryProfile(text), { bundleUrl: BUNDLE });
  const sourceMap = JSON.parse(fs.readFileSync(new URL('main.hbc.map', RELEASE), 'utf8'));
  const info = symbolicateProfile(profile, [{ url: BUNDLE, sourceMapUrl: '', sourceMap }]);
  return { profile, info };
}

test('the Android capture is a Tracery profile the existing conversion reads', () => {
  const hello = JSON.parse(fs.readFileSync(new URL('hello.json', RELEASE), 'utf8'));
  assert.equal(hello.framework, 'nitro');
  assert.equal(hello.platform, 'android');
  assert.equal(hello.bundle, BUNDLE);
  const { profile } = load();
  assert.ok(profile.samples.length > 10_000, `${profile.samples.length} samples`);
});

test('the app frame resolves through main.hbc.map to the example app\'s own file', () => {
  const { profile, info } = load();
  assert.equal(info.state, 'full');
  assert.deepEqual(info.failures, []);
  assert.equal(info.totalMappableFrameCount, 1);
  assert.equal(info.symbolicatedFrameCount, 1);
  const resolved = profile.nodes.find(({ callFrame }) => callFrame.url === '../src/App.tsx');
  assert.ok(resolved, 'no frame in ../src/App.tsx');
  // An unnamed arrow function in the app, so the classifier calls it anonymous rather than native or framework.
  assert.equal(classifyByRule(resolved.callFrame), 'anonymous');
  // The bytecode position Hermes reported is kept beside the resolved one.
  assert.equal(resolved.callFrame.bundleUrl, BUNDLE);
});

test('Nitro host calls and engine natives are native', () => {
  const { profile } = load();
  const classOf = (name) => {
    const node = profile.nodes.find(({ callFrame }) => callFrame.functionName === name);
    assert.ok(node, `no frame ${name}`);
    return classifyByRule(node.callFrame);
  };
  assert.equal(classOf('[HostFunction] appendChild'), 'native');
  assert.equal(classOf('[HostFunction] NavigationStack'), 'native');
  assert.equal(classOf('[HostFunction] addOnSizeChangedListener'), 'native');
  assert.equal(classOf('[Native] functionPrototypeApply'), 'native');
});

test('idle time cuts the recording into tasks instead of one long block', () => {
  const { profile } = load();
  const { tasks } = extractTasks(profile);
  const recordingMs = profile.timeDeltas.reduce((sum, delta) => sum + delta, 0) / 1000;
  assert.ok(tasks.length > 1, `${tasks.length} task`);
  const busyMs = tasks.reduce((sum, task) => sum + task.durationMs, 0);
  assert.ok(busyMs < recordingMs * 0.2, `${busyMs} ms busy of ${recordingMs} ms`);
});

/** A Debug capture through the dev server, which the emulator reaches as 10.0.2.2 and the CLI queried as localhost. */
test('an Android debug capture arrives symbolicated, with React internals told apart from the app', () => {
  const raw = JSON.parse(zlib.gunzipSync(fs.readFileSync(new URL('../test-fixtures/nitro-android-debug/trace.json.gz', import.meta.url))));
  assert.equal(raw.metadata.traceSift.target.platform, 'nitro');
  assert.match(raw.metadata.traceSift.target.title, /Android/);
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
