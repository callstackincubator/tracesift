import { test } from 'node:test';
import assert from 'node:assert/strict';
import { basename, join } from 'node:path';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';

import { deviceNitroAbi, reserveAndroidDevice, reverseAndroidDevices } from '../src/android-devices.js';
import { reachableDevServer, symbolicateNitroDevProfile } from '../src/nitro-dev-symbolicate.js';
import { androidGateProperty, profileBuildNitro, readNitroApk, resolveNitroTarget } from '../src/profile-build-nitro.js';
import { isAndroidNitroApp, noAppConnectedMessage } from '../src/rn-profiler-link.js';
import { runRnAnyRecording, selectNitroDevice } from '../src/record-rn.js';

const PACKAGE = 'com.margelo.nitroui.example';

test('the Android accept rule takes a NitroUI app on loopback, and nothing else', () => {
  const hello = { type: 'hello', platform: 'android', framework: 'nitro' };
  assert.equal(isAndroidNitroApp(hello, { route: 'loopback' }), true);
  assert.equal(isAndroidNitroApp(hello, { route: 'tunnel', udid: 'x' }), false);
  assert.equal(isAndroidNitroApp({ ...hello, platform: 'ios' }, { route: 'loopback' }), false);
  assert.equal(isAndroidNitroApp({ ...hello, framework: undefined }, { route: 'loopback' }), false);
});

test('the no-app message names the Android steps for Android, and the iOS ones for iOS', () => {
  const android = noAppConnectedMessage(null, 8089, 'nitro', 'android');
  assert.match(android, /setprop debug\.tracesift\.<package> 1/);
  assert.match(android, /adb reverse tcp:8089 tcp:8089/);
  assert.doesNotMatch(android, /TracesiftProfilingEnabled/);
  const ios = noAppConnectedMessage(null, 8089, 'nitro', 'ios');
  assert.match(ios, /TracesiftProfilingEnabled/);
  assert.doesNotMatch(ios, /setprop/);
  const both = noAppConnectedMessage(null, 9000, 'nitro');
  assert.match(both, /TracesiftProfilingEnabled/);
  assert.match(both, /adb reverse tcp:9000 tcp:9000/);
});

test('an emulator dev server at 10.0.2.2 is reached as localhost, and only for Android', () => {
  assert.equal(reachableDevServer('http://10.0.2.2:8081', 'android'), 'http://localhost:8081');
  assert.equal(reachableDevServer('http://10.0.2.2:8081', 'ios'), 'http://10.0.2.2:8081');
  assert.equal(reachableDevServer('http://192.168.1.5:8081', 'android'), 'http://192.168.1.5:8081');
  assert.equal(reachableDevServer('not a url', 'android'), 'not a url');
});

test('debug symbolication posts to localhost when the emulator reports 10.0.2.2', async () => {
  const profile = { nodes: [{ callFrame: { url: `nitro:///${'ab'.repeat(8)}.js`, lineNumber: 1, columnNumber: 2 } }] };
  const requests = [];
  const fetchImpl = async (url, init) => {
    requests.push(String(url));
    assert.match(init.body, /at f \(nitro:\/\/\/abababababababab\.js:2:3\)/);
    return { ok: true, json: async () => ({ message: '    at f (packages/nitro-ui-renderer/src/a.ts:10:5)' }) };
  };
  const { resolved, warnings } = await symbolicateNitroDevProfile(profile, 'http://10.0.2.2:8081', { fetchImpl, platform: 'android' });
  assert.deepEqual(requests, ['http://localhost:8081/symbolicate']);
  assert.equal(resolved, 1);
  assert.deepEqual(warnings, []);
  assert.equal(profile.nodes[0].callFrame.url, 'packages/nitro-ui-renderer/src/a.ts');
});

test('the ABI comes from ro.product.cpu.abi, for the two ABIs NitroUI builds', async () => {
  const reports = (abi) => async (_adb, args) => {
    assert.deepEqual(args, ['-s', 'emulator-5554', 'shell', 'getprop', 'ro.product.cpu.abi']);
    return `${abi}\n`;
  };
  assert.equal(await deviceNitroAbi('emulator-5554', reports('arm64-v8a')), 'arm64-v8a');
  assert.equal(await deviceNitroAbi('emulator-5554', reports('x86_64')), 'x86_64');
  await assert.rejects(deviceNitroAbi('emulator-5554', reports('armeabi-v7a')), /armeabi-v7a.*arm64-v8a and x86_64/);
});

test('adb reverse runs on every ready device, or only the one named', async () => {
  const calls = [];
  const listDevices = async () => [
    { id: 'emulator-5554', note: 'emulator' }, { id: 'R5CT', note: 'USB' }, { id: 'ZZ', note: 'offline — reconnect it' },
  ];
  const execCapture = async (_adb, args) => { calls.push(args.join(' ')); return ''; };
  assert.deepEqual(await reverseAndroidDevices(8089, { execCapture, listDevices }), ['emulator-5554', 'R5CT']);
  assert.deepEqual(calls, ['-s emulator-5554 reverse tcp:8089 tcp:8089', '-s R5CT reverse tcp:8089 tcp:8089']);
  calls.length = 0;
  assert.deepEqual(await reverseAndroidDevices(9000, { device: 'R5CT', execCapture, listDevices }), ['R5CT']);
  assert.deepEqual(calls, ['-s R5CT reverse tcp:9000 tcp:9000']);
});

test('reserving a device reverses the port there and takes it back from every other device', async () => {
  const calls = [];
  const listDevices = async () => [
    { id: 'emulator-5554', note: 'emulator' }, { id: 'R5CT', note: 'USB' }, { id: 'ZZ', note: 'offline — reconnect it' },
  ];
  const execCapture = async (_adb, args) => { calls.push(args.join(' ')); return ''; };
  assert.equal(await reserveAndroidDevice(8089, 'R5CT', { execCapture, listDevices }), true);
  assert.deepEqual(calls, ['-s R5CT reverse tcp:8089 tcp:8089', '-s emulator-5554 reverse --remove tcp:8089']);

  assert.equal(await reserveAndroidDevice(8089, 'iPhone-UDID', { execCapture, listDevices }), false);
  await assert.rejects(reserveAndroidDevice(8089, 'ZZ', { execCapture, listDevices }), /ZZ is not ready: offline/);
  const refuses = async () => { throw new Error('device offline'); };
  await assert.rejects(reserveAndroidDevice(8089, 'R5CT', { execCapture: refuses, listDevices }), /adb reverse tcp:8089 tcp:8089 failed on R5CT: device offline/);
});

test('a NitroUI recording fails, rather than taking another app, when its Android device cannot be reached', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'tracesift-nitro-record-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const reserveAndroid = async () => { throw new Error('emulator-5554 is not ready: offline — reconnect it.'); };
  await assert.rejects(runRnAnyRecording({ home, platform: 'nitro', device: 'emulator-5554', reserveAndroid }), /not ready/);
  assert.match(JSON.parse(await readFile(join(home, 'record.json'), 'utf8')).error, /not ready/);

  // A serial adb no longer lists is not an iOS device either: fail rather than take whichever app dials in.
  await assert.rejects(
    runRnAnyRecording({ home, platform: 'nitro', device: 'emulator-5556', reserveAndroid: async () => false, resolveIosDevice: async () => null }),
    /emulator-5556 is not an attached Android device/,
  );

  const reverseAndroid = async () => ['emulator-5554', 'R5CT'];
  await assert.rejects(
    runRnAnyRecording({ home, platform: 'nitro', targetId: 'release:android-2', reverseAndroid }),
    /More than one Android device.*--device <serial>/,
  );
});

/** A NitroUI app root with the files `nitro-ui android --release --build-only` leaves behind. */
async function fixtureApp(t, { elements } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'tracesift-nitro-android-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'node_modules', '.bin'), { recursive: true });
  await mkdir(join(root, 'node_modules', '@callstack', 'tracesift-profiler-nitro'), { recursive: true });
  await writeFile(join(root, 'node_modules', '.bin', 'nitro-ui'), '');
  await writeFile(join(root, 'package.json'), '{}');
  await writeFile(join(root, 'app.json'), '{}');
  await mkdir(join(root, 'src'), { recursive: true });
  await writeFile(join(root, 'src', 'index.tsx'), "import '@callstack/tracesift-profiler-nitro'\n");
  const apks = join(root, '.nitro', 'android', 'apks');
  await mkdir(apks, { recursive: true });
  await writeFile(join(apks, 'release.json'), JSON.stringify({
    applicationId: PACKAGE,
    elements: elements ?? [
      { outputFile: 'arm64.apk', filters: [{ type: 'ABI', identifier: 'arm64-v8a' }] },
      { outputFile: 'x86_64.apk', filters: [{ type: 'ABI', identifier: 'x86_64' }] },
    ],
  }));
  const maps = join(root, '.nitro', 'android', 'runtime-build', 'generated', 'nitroUI', 'sourcemaps', 'release');
  await mkdir(maps, { recursive: true });
  await writeFile(join(maps, 'main.hbc.map'), '{"version":3}');
  for (const name of ['arm64.apk', 'x86_64.apk']) await writeFile(join(apks, name), '');
  return root;
}

const BUILT_MAP = ['.nitro', 'android', 'runtime-build', 'generated', 'nitroUI', 'sourcemaps', 'release'];
async function writeBuiltMap(root, text) {
  await mkdir(join(root, ...BUILT_MAP), { recursive: true });
  await writeFile(join(root, ...BUILT_MAP, 'main.hbc.map'), text);
}

/** Fakes adb for one device; every command is recorded as `[command, ...args]` with the adb path reduced to `adb`. */
function fakeAdb({ abi = 'arm64-v8a', serial = 'emulator-5554', simulators = [], extraDevices = [], buildWritesMapFor = null } = {}) {
  const run = [];
  const exec = async (command, args) => {
    // `nitro-ui android --build-only` writes the source map; nothing else does.
    if (buildWritesMapFor && basename(command) === 'nitro-ui') await writeBuiltMap(buildWritesMapFor, '{"version":3}');
    run.push([basename(command) === 'adb' || basename(command).startsWith('adb') ? 'adb' : command, ...args]);
  };
  const execCapture = async (command, args) => {
    if (command === 'xcrun') return JSON.stringify({ devices: { runtime: simulators } });
    const joined = args.join(' ');
    if (joined === 'devices -l') return ['List of devices attached', `${serial}\tdevice product:sdk model:sdk_gphone64`, ...extraDevices, ''].join('\n');
    if (joined.endsWith('getprop ro.product.cpu.abi')) return `${abi}\n`;
    if (joined.includes('getprop')) return 'Pixel_10\n';
    if (joined.includes('resolve-activity')) return `priority=0 preferredOrder=0\n${PACKAGE}/com.margelo.nitroui.example.MainActivity\n`;
    throw new Error(`unexpected capture: ${command} ${joined}`);
  };
  return { run, exec, execCapture };
}

test('profile build for Android runs the whole adb sequence, with the per-package property', async (t) => {
  const root = await fixtureApp(t);
  const { run, exec, execCapture } = fakeAdb({ abi: 'x86_64', buildWritesMapFor: root });
  t.mock.method(console, 'log', () => undefined);
  const result = await profileBuildNitro({ projectRoot: root, exec, execCapture, os: 'android', device: 'emulator-5554' });

  const cli = join(root, 'node_modules', '.bin', 'nitro-ui');
  assert.deepEqual(run.map(([command, ...args]) => [command === cli ? 'nitro-ui' : command, ...args]), [
    ['nitro-ui', 'android', '--release', '--build-only', '--abi', 'x86_64'],
    ['adb', '-s', 'emulator-5554', 'install', '-r', join(root, '.nitro', 'android', 'apks', 'x86_64.apk')],
    ['adb', '-s', 'emulator-5554', 'shell', 'setprop', `debug.tracesift.${PACKAGE}`, '1'],
    ['adb', '-s', 'emulator-5554', 'shell', 'setprop', `debug.tracesift.${PACKAGE}.port`, '""'],
    ['adb', '-s', 'emulator-5554', 'reverse', 'tcp:8089', 'tcp:8089'],
    ['adb', '-s', 'emulator-5554', 'shell', 'am', 'start', '-n', `${PACKAGE}/com.margelo.nitroui.example.MainActivity`],
  ]);
  assert.equal(await readFile(join(root, '.nitro', 'tracesift', 'android', 'main.hbc.map'), 'utf8'), '{"version":3}');
  assert.equal(result.applicationId, PACKAGE);
  assert.equal(result.target, 'android');
  assert.equal(result.abi, 'x86_64');
});

test('profile build picks arm64-v8a from the device, and a custom port goes into the property and the reverse', async (t) => {
  const root = await fixtureApp(t);
  const { run, exec, execCapture } = fakeAdb({ abi: 'arm64-v8a', buildWritesMapFor: root });
  t.mock.method(console, 'log', () => undefined);
  await profileBuildNitro({ projectRoot: root, exec, execCapture, device: 'emulator-5554', profilerPort: 9100, launch: false });
  assert.ok(run[0].includes('arm64-v8a'));
  assert.ok(run.some((args) => args.join(' ') === `adb -s emulator-5554 install -r ${join(root, '.nitro', 'android', 'apks', 'arm64.apk')}`));
  assert.ok(run.some((args) => args.join(' ') === `adb -s emulator-5554 shell setprop debug.tracesift.${PACKAGE}.port 9100`));
  assert.ok(run.some((args) => args.join(' ') === 'adb -s emulator-5554 reverse tcp:9100 tcp:9100'));
  assert.ok(!run.some((args) => args.includes('am')), '--no-launch starts nothing');
});

test('an unsupported ABI stops the build before nitro-ui runs', async (t) => {
  const root = await fixtureApp(t);
  const { run, exec, execCapture } = fakeAdb({ abi: 'armeabi-v7a' });
  await assert.rejects(profileBuildNitro({ projectRoot: root, exec, execCapture, device: 'emulator-5554' }), /armeabi-v7a/);
  assert.deepEqual(run, []);
});

test('a missing source map stops the build before anything is installed', async (t) => {
  const root = await fixtureApp(t);
  await rm(join(root, '.nitro', 'android', 'runtime-build'), { recursive: true });
  const { run, exec, execCapture } = fakeAdb();
  t.mock.method(console, 'log', () => undefined);
  await assert.rejects(profileBuildNitro({ projectRoot: root, exec, execCapture, device: 'emulator-5554' }), /no main\.hbc\.map/);
  assert.ok(!run.some((args) => args.includes('install')));
});

test('a source map left by an earlier build is removed first, and a fresh one is never called stale', async (t) => {
  const root = await fixtureApp(t);
  await writeBuiltMap(root, '{"version":3,"old":true}');
  const warnings = [];
  t.mock.method(console, 'log', () => undefined);
  t.mock.method(console, 'warn', (message) => warnings.push(message));
  // The build fails to write a map: the earlier one must not be taken for it.
  const none = fakeAdb();
  await assert.rejects(profileBuildNitro({ projectRoot: root, exec: none.exec, execCapture: none.execCapture, device: 'emulator-5554' }), /no main\.hbc\.map/);
  // The map is older than the APK, as it is in every real build (it is written first, the native build follows).
  const built = fakeAdb({ buildWritesMapFor: root });
  await profileBuildNitro({ projectRoot: root, exec: built.exec, execCapture: built.execCapture, device: 'emulator-5554' });
  assert.equal(await readFile(join(root, '.nitro', 'tracesift', 'android', 'main.hbc.map'), 'utf8'), '{"version":3}');
  assert.deepEqual(warnings, []);
});

test('the APK lookup takes the one matching the ABI, or a universal one', async (t) => {
  const root = await fixtureApp(t);
  assert.equal((await readNitroApk(root, 'x86_64')).apkPath, join(root, '.nitro', 'android', 'apks', 'x86_64.apk'));
  const universal = await fixtureApp(t, { elements: [{ outputFile: 'app.apk', filters: [] }] });
  assert.equal((await readNitroApk(universal, 'arm64-v8a')).apkPath, join(universal, '.nitro', 'android', 'apks', 'app.apk'));
  await assert.rejects(readNitroApk(root, 'x86'), /exactly one APK for x86/);
});

test('the target is Android when --device is an adb serial, and iOS otherwise', async () => {
  const { execCapture } = fakeAdb({ serial: 'emulator-5554' });
  assert.deepEqual(await resolveNitroTarget({ device: 'emulator-5554' }, execCapture), { os: 'android', serial: 'emulator-5554' });
  assert.deepEqual(await resolveNitroTarget({ device: '1234-ABCD' }, execCapture), { os: 'ios' });
  assert.deepEqual(await resolveNitroTarget({ os: 'ios', device: 'emulator-5554' }, execCapture), { os: 'ios' });
  assert.deepEqual(await resolveNitroTarget({ os: 'android' }, execCapture), { os: 'android', serial: 'emulator-5554' });
  assert.deepEqual(await resolveNitroTarget({}, execCapture), { os: 'android', serial: 'emulator-5554' });
});

test('an iOS simulator beside an Android device needs --os or --device', async () => {
  const { execCapture } = fakeAdb({ simulators: [{ udid: 'SIM', name: 'iPhone' }] });
  await assert.rejects(resolveNitroTarget({}, execCapture), /--os android or --os ios/);
  assert.deepEqual(await resolveNitroTarget({ os: 'android' }, execCapture), { os: 'android', serial: 'emulator-5554' });
});

test('two Android devices need --device', async () => {
  const { execCapture } = fakeAdb({ extraDevices: ['R5CT\tdevice model:SM_S908E'] });
  await assert.rejects(resolveNitroTarget({ os: 'android' }, execCapture), /More than one Android device/);
});

test('no Android device means iOS, as before', async () => {
  const execCapture = async (command, args) => {
    if (command === 'xcrun') return JSON.stringify({ devices: {} });
    if (args.join(' ') === 'devices -l') return 'List of devices attached\n';
    throw new Error('unexpected');
  };
  assert.deepEqual(await resolveNitroTarget({}, execCapture), { os: 'ios' });
});

test('the gate property is the package name under debug.tracesift', () => {
  assert.equal(androidGateProperty('com.a.b'), 'debug.tracesift.com.a.b');
});

test('an iOS --device narrows a NitroUI recording to that device, so another NitroUI app cannot take its place', async () => {
  const hello = (platform, device) => ({ type: 'hello', app: 'com.example.nitro', platform, framework: 'nitro', device });
  const loopback = { route: 'loopback' };
  const asked = [];
  const options = {
    device: 'SIM-1',
    reserveAndroid: async () => false,
    resolveIosDevice: async () => 'SIM-1',
    releaseSelection: async (targetId) => {
      asked.push(targetId);
      return { usb: false, accept: (app, origin) => origin.route === 'loopback' && app.platform === 'ios' && app.device === 'iPhone 17 Pro' };
    },
  };
  const selection = {};
  await selectNitroDevice(options, 8089, selection);
  assert.deepEqual(asked, ['release:SIM-1']);
  assert.equal(selection.usb, false);
  assert.equal(selection.accept(hello('ios', 'iPhone 17 Pro'), loopback), true);
  // An Android NitroUI app, or another simulator's, dialing in first is not the requested device.
  assert.equal(selection.accept(hello('android', 'Pixel'), loopback), false);
  assert.equal(selection.accept(hello('ios', 'iPhone 16'), loopback), false);

  // A chosen release target already carries its own filters, so the device does not replace them.
  const chosen = { accept: () => true };
  asked.length = 0;
  await selectNitroDevice({ ...options, targetId: 'release:SIM-1' }, 8089, chosen);
  assert.deepEqual(asked, []);
});
