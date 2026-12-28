import { test } from 'node:test';
import assert from 'node:assert/strict';
import { connect, createServer } from 'node:net';
import { mkdir, mkdtemp, rm, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';

import { loadReleaseSourceMap, runRnReleaseRecording } from '../src/rn-release-session.js';
import { awaitProfilerApp } from '../src/rn-profiler-link.js';
import { readRecordState } from '../src/record-state.js';

async function temporaryDirectory(t) {
  const directory = await mkdtemp(join(tmpdir(), 'tracesift-rn-release-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

/** An unlikely-to-collide loopback port per test, since each opens a listener. */
let nextPort = 18_900;
function freePort() {
  nextPort += 1;
  return nextPort;
}

const PROFILE = {
  traceEvents: [],
  samples: [
    { cpu: '-1', name: '', ts: '500000', pid: 42, tid: '3', weight: '1', sf: 3 },
    { cpu: '-1', name: '', ts: '500250', pid: 42, tid: '3', weight: '1', sf: 3 },
    { cpu: '-1', name: '', ts: '500500', pid: 42, tid: '3', weight: '1', sf: 2 },
  ],
  stackFrames: {
    1: { name: '[root]', category: 'root' },
    2: { name: 'App', category: 'JavaScript', parent: 1, funcVirtAddr: '512', offset: '4' },
    3: { name: 'fibonacci', category: 'JavaScript', parent: 2, funcVirtAddr: '1024', offset: '8' },
  },
};

/** A release build carrying the profiler package: dials in, says hello, and answers `stop` with a
 * chunked base64 Tracery dump. */
function fakeApp(t, { port, chunks = 1, hello, onStop }) {
  const received = [];
  const socket = connect(port, '127.0.0.1');
  t.after(() => socket.destroy());
  socket.setEncoding('utf8');
  const send = (message) => socket.write(`${JSON.stringify(message)}\n`);

  socket.on('connect', () => send(hello ?? {
    type: 'hello', app: 'com.example.spike', platform: 'android', bundle: 'index.android.bundle', device: 'Pixel_10_Pro',
  }));

  let buffer = '';
  socket.on('data', (chunk) => {
    buffer += chunk;
    let index = buffer.indexOf('\n');
    while (index !== -1) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      if (line) {
        const message = JSON.parse(line);
        received.push(message);
        if (message.type === 'stop') {
          if (onStop) onStop(send, message);
          else {
            const base64 = Buffer.from(JSON.stringify(PROFILE), 'utf8').toString('base64');
            const size = Math.ceil(base64.length / chunks);
            for (let seq = 0; seq < chunks; seq += 1) {
              send({
                type: 'profile', id: message.id, seq,
                data: base64.slice(seq * size, (seq + 1) * size),
                last: seq === chunks - 1,
              });
            }
          }
        }
      }
      index = buffer.indexOf('\n');
    }
  });
  socket.on('error', () => undefined);
  return { received };
}

async function readExport(path) {
  return JSON.parse(gunzipSync(await readFile(path)).toString('utf8'));
}

async function record(t, home, overrides = {}) {
  const port = overrides.profilerPort ?? freePort();
  const pending = runRnReleaseRecording({
    home, sink: 'local', sourceMaps: false, duration: 50, profilerPort: port, ...overrides,
  });
  // Nothing is listening until the recorder binds, which it does immediately;
  // the app's own retry loop is what covers this in the real world.
  await new Promise((resolve) => setTimeout(resolve, 150));
  const app = fakeApp(t, { port, ...overrides });
  return { result: await pending, app, port };
}

test('a release recording is exported in the enhanced-trace envelope', async (t) => {
  const home = await temporaryDirectory(t);
  const { result, app } = await record(t, home);

  const document = await readExport(result.path);
  assert.equal(document.metadata.enhancedTraceVersion, 1);
  const { target } = document.metadata.traceSift;
  assert.equal(target.platform, 'react-native');
  assert.equal(target.appId, 'com.example.spike');
  assert.equal(target.deviceName, 'Pixel_10_Pro');
  assert.match(target.title, /com\.example\.spike \(Android, release\)/);

  const chunk = document.traceEvents.find((event) => event.name === 'ProfileChunk');
  assert.ok(document.traceEvents.some((event) => event.name === 'Profile'));
  assert.deepEqual(chunk.args.data.cpuProfile.samples, [3, 3, 2]);
  assert.deepEqual(chunk.args.data.timeDeltas, [0, 250, 250]);
  const fib = chunk.args.data.cpuProfile.nodes.find((node) => node.callFrame.functionName === 'fibonacci');
  assert.equal(fib.callFrame.url, 'index.android.bundle');
  assert.equal(fib.callFrame.columnNumber, 1024 + 8);

  assert.equal(app.received.filter((message) => message.type === 'start').length, 1);
  assert.equal(app.received.find((message) => message.type === 'start').hz, 1000);
  assert.equal((await readRecordState(home)).state, 'captured');
});

test('a profile split across chunks is reassembled', async (t) => {
  const home = await temporaryDirectory(t);
  const { result } = await record(t, home, { chunks: 7 });

  const document = await readExport(result.path);
  const chunk = document.traceEvents.find((event) => event.name === 'ProfileChunk');
  assert.deepEqual(chunk.args.data.cpuProfile.samples, [3, 3, 2]);
});

test('an out-of-order chunk fails the recording rather than truncating it', async (t) => {
  const home = await temporaryDirectory(t);
  await assert.rejects(
    record(t, home, {
      onStop: (send, message) => {
        send({ type: 'profile', id: message.id, seq: 0, data: 'eyJ=', last: false });
        send({ type: 'profile', id: message.id, seq: 4, data: 'eyJ=', last: true });
      },
    }),
    /chunk 4 where 1 was expected/,
  );
  const state = await readRecordState(home);
  assert.equal(state.state, 'failed');
});

test('an error from the app is reported with its reason', async (t) => {
  const home = await temporaryDirectory(t);
  await assert.rejects(
    record(t, home, {
      onStop: (send, message) => send({ type: 'error', id: message.id, message: 'sampling profiler unavailable' }),
    }),
    /sampling profiler unavailable/,
  );
});

test('an empty dump says what an empty dump means', async (t) => {
  const home = await temporaryDirectory(t);
  await assert.rejects(
    record(t, home, {
      onStop: (send, message) => send({ type: 'profile', id: message.id, seq: 0, data: '', last: true }),
    }),
    /no runtime has the sampling profiler registered/,
  );
});

test('a connection that does not introduce itself is turned away', async (t) => {
  const port = freePort();
  const link = awaitProfilerApp({ port });
  await new Promise((resolve) => setTimeout(resolve, 100));

  const socket = connect(port, '127.0.0.1');
  t.after(() => socket.destroy());
  socket.on('error', () => undefined);
  socket.on('connect', () => socket.write('{"type":"something-else"}\n'));

  await assert.rejects(link, /did not identify itself as a React Native app/);
});

test('a port somebody else holds is reported as such', async (t) => {
  const port = freePort();
  const held = await new Promise((resolve) => {
    const server = createServer();
    server.listen(port, '127.0.0.1', () => resolve(server));
  });
  t.after(() => held.close());

  await assert.rejects(awaitProfilerApp({ port }), /already in use/);
});

test('the source map is registered under the same url the frames carry', async (t) => {
  const directory = await temporaryDirectory(t);
  const path = join(directory, 'index.android.bundle.map');
  await writeFile(path, JSON.stringify({ version: 3, sources: ['App.tsx'], names: [], mappings: '', sourcesContent: ['x'] }));

  const { retained, warnings } = await loadReleaseSourceMap({ bundleUrl: 'index.android.bundle', sourceMapPath: path });
  assert.equal(warnings.length, 0);
  assert.equal(retained[0].url, 'index.android.bundle', 'symbolication matches by exact string');
  assert.equal(retained[0].sourceMap.sourcesContent, undefined, 'the authored sources are dropped');
});

test('a missing source map warns instead of failing the capture', async (t) => {
  const directory = await temporaryDirectory(t);
  const { retained, warnings } = await loadReleaseSourceMap({
    bundleUrl: 'index.android.bundle', sourceMapPath: join(directory, 'nope.map'),
  });
  assert.deepEqual(retained, []);
  assert.ok(warnings.some((warning) => /Could not read the source map/.test(warning)));
  assert.ok(warnings.some((warning) => /no source map was found/.test(warning)));
});

test('an iOS capture never takes the Android map that sits beside it on disk', async (t) => {
  const directory = await temporaryDirectory(t);
  const map = JSON.stringify({ version: 3, sources: ['App.tsx'], names: [], mappings: '' });
  await mkdir(join(directory, 'android/app/build/generated/sourcemaps/react/release'), { recursive: true });
  await writeFile(join(directory, 'android/app/build/generated/sourcemaps/react/release/index.android.bundle.map'), map);
  await writeFile(join(directory, 'main.jsbundle.map'), map);

  const ios = await loadReleaseSourceMap({ bundleUrl: 'main.jsbundle', platform: 'ios', cwd: directory });
  assert.match(ios.retained[0].sourceMapUrl, /main\.jsbundle\.map$/);

  const android = await loadReleaseSourceMap({ bundleUrl: 'index.android.bundle', platform: 'android', cwd: directory });
  assert.match(android.retained[0].sourceMapUrl, /index\.android\.bundle\.map$/);
});

test('a NitroUI capture takes the map built for its own platform', async (t) => {
  const directory = await temporaryDirectory(t);
  const androidDir = join(directory, '.nitro/android/runtime-build/generated/nitroUI/sourcemaps/release');
  await mkdir(androidDir, { recursive: true });
  await mkdir(join(directory, '.nitro/tracesift/ios'), { recursive: true });
  await mkdir(join(directory, '.nitro/tracesift/android'), { recursive: true });
  const androidMap = JSON.stringify({ version: 3, sources: ['android.ts'], names: [], mappings: '' });
  const iosMap = JSON.stringify({ version: 3, sources: ['ios.ts'], names: [], mappings: '' });
  await writeFile(join(androidDir, 'main.hbc.map'), androidMap);
  await writeFile(join(directory, '.nitro/tracesift/ios/main.hbc.map'), iosMap);

  const android = await loadReleaseSourceMap({ bundleUrl: 'main.js', platform: 'android', framework: 'nitro', cwd: directory });
  assert.deepEqual(android.retained[0].sourceMap.sources, ['android.ts']);
  const ios = await loadReleaseSourceMap({ bundleUrl: 'app:///main.hbc', platform: 'ios', framework: 'nitro', cwd: directory });
  assert.deepEqual(ios.retained[0].sourceMap.sources, ['ios.ts']);

  // Android falls back to its own retained copy when Gradle's output is gone, never to the iOS one.
  await rm(join(androidDir, 'main.hbc.map'));
  const noGradle = await loadReleaseSourceMap({ bundleUrl: 'main.js', platform: 'android', framework: 'nitro', cwd: directory });
  assert.deepEqual(noGradle.retained, []);
  assert.match(noGradle.warnings.join('\n'), /no source map was found/);
  await writeFile(join(directory, '.nitro/tracesift/android/main.hbc.map'), androidMap);
  const copy = await loadReleaseSourceMap({ bundleUrl: 'main.js', platform: 'android', framework: 'nitro', cwd: directory });
  assert.deepEqual(copy.retained[0].sourceMap.sources, ['android.ts']);

  // An iOS recording with no iOS map gets none, rather than the Android copy.
  await rm(join(directory, '.nitro/tracesift/ios/main.hbc.map'));
  const stale = await loadReleaseSourceMap({ bundleUrl: 'app:///main.hbc', platform: 'ios', framework: 'nitro', cwd: directory });
  assert.deepEqual(stale.retained, []);
  assert.match(stale.warnings.join('\n'), /no source map was found/);
});

const NITRO_HELLO = { type: 'hello', app: 'com.example.nitro', platform: 'ios', bundle: 'app:///main.hbc', framework: 'nitro', device: 'iPhone 17 Pro' };

test('a NitroUI app is recorded as a NitroUI target and its map is read from --source-map', async (t) => {
  const home = await temporaryDirectory(t);
  const mapPath = join(home, 'main.hbc.map');
  await writeFile(mapPath, JSON.stringify({
    version: 3, sources: ['../src/App.tsx'], names: [], mappings: 'AAAA', sourcesContent: ['secret'],
  }));
  const { result } = await record(t, home, { hello: NITRO_HELLO, platform: 'nitro', sourceMaps: true, sourceMapPath: mapPath });

  const document = await readExport(result.path);
  const { target, sourceMaps } = document.metadata.traceSift;
  assert.equal(target.platform, 'nitro');
  assert.equal(target.appId, 'com.example.nitro');
  assert.match(target.title, /com\.example\.nitro \(iOS/);
  const retained = document.metadata.sourceMaps ?? sourceMaps;
  assert.equal(retained.length, 1);
  assert.equal(retained[0].url, 'app:///main.hbc');
  assert.equal(retained[0].sourceMap.sourcesContent, undefined);
});

test('a hello that says nitro wins over the platform asked for', async (t) => {
  const home = await temporaryDirectory(t);
  const { result } = await record(t, home, { hello: NITRO_HELLO, platform: 'rn' });
  assert.equal((await readExport(result.path)).metadata.traceSift.target.platform, 'nitro');
});

test('a NitroUI build without a map says what is missing, and an empty dump points at the profiler import', async (t) => {
  const missing = await loadReleaseSourceMap({ bundleUrl: 'app:///main.hbc', framework: 'nitro', cwd: await temporaryDirectory(t) });
  assert.deepEqual(missing.retained, []);
  assert.match(missing.warnings.join('\n'), /profile build --platform nitro/);

  const home = await temporaryDirectory(t);
  await assert.rejects(
    record(t, home, {
      hello: NITRO_HELLO,
      onStop: (send, message) => send({ type: 'profile', id: message.id, seq: 0, data: '', last: true }),
    }),
    /import @callstack\/tracesift-profiler-nitro/,
  );
});

test('a NitroUI debug build is symbolicated through its dev server and keeps its bundle positions', async (t) => {
  const { symbolicateNitroDevProfile, isLocalOrigin } = await import('../src/nitro-dev-symbolicate.js');
  const url = `nitro:///${'a'.repeat(64)}.js`;
  const profile = {
    nodes: [
      { id: 1, callFrame: { functionName: '(root)', url: '', lineNumber: -1, columnNumber: -1 } },
      { id: 2, callFrame: { functionName: 'App', url, lineNumber: 12, columnNumber: 4 } },
      { id: 3, callFrame: { functionName: 'App', url, lineNumber: 12, columnNumber: 4 } },
      { id: 4, callFrame: { functionName: 'gone', url, lineNumber: 99, columnNumber: 0 } },
      { id: 5, callFrame: { functionName: 'connect', url: 'http://localhost:8081/client.js', lineNumber: 5, columnNumber: 3 } },
    ],
  };
  let posted;
  const fetchImpl = async (target, init) => {
    posted = { target: String(target), body: init.body };
    // The real server leaves a location it has no map for as it was.
    const message = init.body.split('\n').map((line) => (line.includes(':100:1)') ? line : '    at f (src/App.tsx:20:7)')).join('\n');
    return { ok: true, json: async () => ({ message }) };
  };
  const result = await symbolicateNitroDevProfile(profile, 'http://localhost:8081', { fetchImpl });
  assert.equal(posted.target, 'http://localhost:8081/symbolicate');
  assert.equal(posted.body.split('\n').length, 2);
  assert.equal(result.resolved, 2);
  assert.deepEqual(result.warnings, []);
  const app = profile.nodes[1].callFrame;
  assert.deepEqual([app.url, app.lineNumber, app.columnNumber], ['src/App.tsx', 19, 6]);
  assert.deepEqual([app.bundleUrl, app.bundleLineNumber, app.bundleColumnNumber], [url, 12, 4]);
  assert.equal(profile.nodes[3].callFrame.url, url);
  assert.equal(profile.nodes[4].callFrame.url, 'http://localhost:8081/client.js');

  assert.equal(isLocalOrigin('http://192.168.1.5:8081'), true);
  assert.equal(isLocalOrigin('http://my-mac.local:8081'), true);
  assert.equal(isLocalOrigin('http://example.com:8081'), false);
  assert.equal(isLocalOrigin('https://localhost'), false);
});

test('an unreachable dev server warns and leaves the frames alone', async () => {
  const { symbolicateNitroDevProfile } = await import('../src/nitro-dev-symbolicate.js');
  const url = `nitro:///${'b'.repeat(64)}.js`;
  const profile = { nodes: [{ id: 2, callFrame: { functionName: 'App', url, lineNumber: 1, columnNumber: 1 } }] };
  const result = await symbolicateNitroDevProfile(profile, 'http://localhost:8081', { fetchImpl: async () => { throw new Error('connection refused'); } });
  assert.equal(result.resolved, 0);
  assert.match(result.warnings[0], /could not symbolicate.*connection refused/);
  assert.equal(profile.nodes[0].callFrame.url, url);
});
