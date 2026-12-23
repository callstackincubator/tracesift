// `tracesift profile build --platform nitro`: a profiling build of a NitroUI app on the iOS simulator, a wired
// iPhone, or an Android emulator or device. NitroUI builds through `nitro-ui ios` or `nitro-ui android`, which are
// asked only to build; the app is then armed, installed and launched here, the way profile-build.js does it for
// React Native.
import { access, copyFile, mkdir, readdir, readFile, rm, stat } from 'node:fs/promises';
import { constants } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

import { deviceNitroAbi, listAndroidDevices, resolveAdb, reverseAdbPort } from './android-devices.js';
import { capture, listPhysicalIosDevices, matchPhysicalDevice } from './ios-devices.js';
import {
  detectPackageManager, mapIsStale, PROFILER_PLIST_KEY, PROFILER_PLIST_PORT_KEY,
  PROFILER_PLIST_TRANSPORT_KEY, signingIdentityFrom,
} from './profile-build.js';
import { DEFAULT_PROFILER_PORT } from './rn-profiler-link.js';

export const NITRO_PROFILER_PACKAGE = '@callstack/tracesift-profiler-nitro';
/** Where the built app's source map is kept, under the app root. `.nitro/` is NitroUI's own, git-ignored output. */
// One copy per platform: Hermes positions differ between them, so a shared path would let one build's map be
// attached to the other platform's recording.
export const NITRO_IOS_SOURCE_MAP_PATH = join('.nitro', 'tracesift', 'ios', 'main.hbc.map');
export const NITRO_ANDROID_SOURCE_MAP_PATH = join('.nitro', 'tracesift', 'android', 'main.hbc.map');
/** NitroUI's Android build and what it leaves behind, under the app root. */
export const NITRO_ANDROID_APK_METADATA = join('.nitro', 'android', 'apks', 'release.json');
export const NITRO_ANDROID_SOURCE_MAP = join('.nitro', 'android', 'runtime-build', 'generated', 'nitroUI', 'sourcemaps', 'release', 'main.hbc.map');

/** The system property that arms the profiler link in one Android app. Per package, so it never turns on another app's. */
export function androidGateProperty(applicationId) {
  return `debug.tracesift.${applicationId}`;
}

async function exists(path) {
  try { await access(path, constants.F_OK); return true; } catch { return false; }
}

/** The argv that adds the profiler as a dependency. It is a runtime dependency, not a dev one: NitroUI links only the
 * native modules in `dependencies`, and the link is dormant unless the Info.plist arms it. */
export function nitroInstallArgs(manager) {
  switch (manager) {
    case 'yarn': return ['add', NITRO_PROFILER_PACKAGE];
    case 'pnpm': return ['add', NITRO_PROFILER_PACKAGE];
    case 'bun': return ['add', NITRO_PROFILER_PACKAGE];
    default: return ['install', '--save', NITRO_PROFILER_PACKAGE];
  }
}

/** Every file called `name` under `directory`, newest first. A Release build's `main.hbc.map` is in Xcode's
 * DERIVED_FILE_DIR, which is somewhere inside the derived data NitroUI keeps under `.nitro/build`. */
export async function findNewest(directory, name, depth = 8) {
  const found = [];
  async function walk(current, remaining) {
    let entries;
    try { entries = await readdir(current, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const path = join(current, entry.name);
      if (entry.isDirectory()) {
        if (remaining > 0) await walk(path, remaining - 1);
      } else if (entry.name === name) {
        found.push({ path, mtimeMs: (await stat(path)).mtimeMs });
      }
    }
  }
  await walk(directory, depth);
  return found.sort((a, b) => b.mtimeMs - a.mtimeMs).map((entry) => entry.path);
}

/** The .app NitroUI just built for the sdk; the only one in the products directory unless the project has extensions. */
async function builtApps(root, configuration, sdk) {
  const products = join(root, '.nitro', 'build', 'Build', 'Products', `${configuration}-${sdk}`);
  let entries;
  try { entries = (await readdir(products)).filter((entry) => entry.endsWith('.app')); } catch { entries = []; }
  return entries.map((entry) => join(products, entry));
}

/** The one ABI-matching APK in NitroUI's `release.json`, and the application id it names. A universal APK has no ABI
 * filter and matches any device. */
export async function readNitroApk(root, abi) {
  const path = join(root, NITRO_ANDROID_APK_METADATA);
  let metadata;
  try {
    metadata = JSON.parse(await readFile(path, 'utf8'));
  } catch (error) {
    throw new Error(`The build finished but left no APK metadata at ${path}: ${error.message}`);
  }
  const matches = (Array.isArray(metadata.elements) ? metadata.elements : []).filter((element) => element.outputFile
    && (element.filters ?? []).every((filter) => filter.type === 'ABI' && filter.identifier === abi));
  if (!metadata.applicationId || matches.length !== 1) {
    throw new Error(`${path} must name an applicationId and exactly one APK for ${abi}.`);
  }
  return { applicationId: metadata.applicationId, apkPath: resolve(dirname(path), matches[0].outputFile) };
}

/** Where a build goes: an Android device, or iOS. `--os` settles it; otherwise the device named, or what is attached. */
export async function resolveNitroTarget(options, execCapture) {
  const android = async () => (await listAndroidDevices(execCapture)).filter((entry) => entry.note === 'emulator' || entry.note === 'USB');
  const simulators = async () => {
    try {
      const booted = JSON.parse(await execCapture('xcrun', ['simctl', 'list', 'devices', 'booted', '--json']));
      return Object.values(booted.devices ?? {}).flat();
    } catch {
      return [];
    }
  };
  if (options.os && options.os !== 'android' && options.os !== 'ios') throw new Error('--os must be android or ios.');
  if (options.os === 'ios') return { os: 'ios' };
  if (options.os === 'android' || options.device) {
    const devices = await android();
    if (options.device) {
      if (devices.some((entry) => entry.id === options.device)) return { os: 'android', serial: options.device };
      if (options.os === 'android') throw new Error(`${options.device} is not an attached Android device. Run adb devices.`);
      return { os: 'ios' };
    }
    if (devices.length !== 1) {
      throw new Error(devices.length === 0 ? 'No Android device or emulator is attached. Start one, or pass --device <serial>.' : 'More than one Android device is attached. Pass --device <serial>.');
    }
    return { os: 'android', serial: devices[0].id };
  }
  const devices = await android();
  if (devices.length === 0) return { os: 'ios' };
  if ((await simulators()).length > 0) {
    throw new Error('An iOS simulator and an Android device are both attached. Pass --os android or --os ios, or --device <udid|serial>.');
  }
  if (devices.length > 1) throw new Error('More than one Android device is attached. Pass --device <serial>.');
  return { os: 'android', serial: devices[0].id };
}

/** Build, arm, install and launch a profiling build of a NitroUI app on an Android emulator or device. */
async function profileBuildAndroid({ options, root, cli, serial, port, exec, execCapture }) {
  const abi = await deviceNitroAbi(serial, execCapture);
  // The map is written early in a build and the APK minutes later, so its age says nothing. Removing the previous one
  // before building makes its existence mean this build wrote it.
  await rm(join(root, NITRO_ANDROID_SOURCE_MAP), { force: true });
  console.log(`Building the app (Release, ${abi}) for ${serial} with nitro-ui.`);
  await exec(cli, ['android', '--release', '--build-only', '--abi', abi], { cwd: root });

  const { applicationId, apkPath } = await readNitroApk(root, abi);

  // Checked before anything is installed: without the map every frame is a bytecode offset.
  const builtMap = join(root, NITRO_ANDROID_SOURCE_MAP);
  if (!await exists(builtMap)) {
    throw new Error(`The build left no main.hbc.map at ${builtMap}. Without it every frame in a profile is a bytecode offset.`);
  }
  const sourceMap = join(root, NITRO_ANDROID_SOURCE_MAP_PATH);
  await mkdir(join(sourceMap, '..'), { recursive: true });
  await copyFile(builtMap, sourceMap);

  // Not plain `adb`: started by the desktop app we have launchd's PATH, which has no platform-tools on it.
  const adb = await resolveAdb();
  const device = ['-s', serial];
  console.log(`Installing ${applicationId}.`);
  await exec(adb, [...device, 'install', '-r', apkPath]);

  // Per package, so no other app's link turns on. The port is always written: a custom one from an earlier run would
  // otherwise outlive it.
  const property = androidGateProperty(applicationId);
  await exec(adb, [...device, 'shell', 'setprop', property, '1']);
  await exec(adb, [...device, 'shell', 'setprop', `${property}.port`, port === DEFAULT_PROFILER_PORT ? '""' : String(port)]);
  console.log(`Armed ${property} on the device; your project is unchanged. It lasts until the device reboots.`);

  // Without this the app's localhost is the device's own, and it dials into nothing.
  await reverseAdbPort(serial, port, exec);
  console.log(`Reversed port ${port}, so the app reaches this machine on localhost.`);

  if (options.launch !== false) {
    const resolved = await execCapture(adb, [...device, 'shell', 'cmd', 'package', 'resolve-activity', '--brief', applicationId]);
    const component = resolved.trim().split('\n').map((line) => line.trim()).filter((line) => line.includes('/')).pop();
    if (component) {
      await exec(adb, [...device, 'shell', 'am', 'start', '-n', component]);
      console.log(`Launched ${component}.`);
    }
  }

  console.log('');
  console.log('Ready. Record it with:');
  console.log(`  tracesift record start --platform nitro --device ${serial}${portFlag(port)}`);
  return { applicationId, apkPath, sourceMap, staleMap: false, port, target: 'android', serial, abi };
}

/** The flag that points `record start` at a custom profiler port; empty for the default. */
function portFlag(port) {
  return port === DEFAULT_PROFILER_PORT ? '' : ` --profiler-port ${port}`;
}

/** Build, arm, install and launch a profiling build of a NitroUI app. */
export async function profileBuildNitro(options) {
  const exec = options.exec;
  const execCapture = options.execCapture ?? capture;
  const root = resolve(options.projectRoot ?? process.cwd());
  const port = options.profilerPort ?? DEFAULT_PROFILER_PORT;
  const variant = options.variant ?? 'release';
  if (variant !== 'release') {
    throw new Error('tracesift profile build --platform nitro builds the Release configuration. A Debug build has no embedded bytecode or source map; run it with the dev server and record it with `tracesift record start --platform nitro`.');
  }
  const configuration = 'Release';

  if (!await exists(join(root, 'package.json')) || !await exists(join(root, 'app.json'))) {
    throw new Error(`There is no package.json and app.json in ${root}. Run this from the root of a NitroUI app.`);
  }
  const cli = join(root, 'node_modules', '.bin', 'nitro-ui');
  if (!await exists(cli)) {
    throw new Error(`nitro-ui is not installed in ${root}. Install the app's dependencies first.`);
  }

  if (!await exists(join(root, 'node_modules', ...NITRO_PROFILER_PACKAGE.split('/')))) {
    if (options.install === false) {
      throw new Error(`${NITRO_PROFILER_PACKAGE} is not installed, and --no-install was given. Add it to the app's dependencies.`);
    }
    const manager = await detectPackageManager(root);
    console.log(`Adding ${NITRO_PROFILER_PACKAGE} as a dependency with ${manager}.`);
    await exec(manager, nitroInstallArgs(manager), { cwd: root });
  }

  const target = await resolveNitroTarget(options, execCapture);
  if (target.os === 'android') {
    return profileBuildAndroid({ options, root, cli, serial: target.serial, port, exec, execCapture });
  }

  // The target decides the sdk and the destination: the booted simulator unless a device is named.
  const physical = options.device ? matchPhysicalDevice(await listPhysicalIosDevices(execCapture), options.device) : null;
  let device = options.device;
  if (physical) {
    device = physical.udid;
    if (!physical.available) throw new Error(`${physical.name} is not paired. Unlock it, tap Trust, and enable Developer Mode.`);
  } else if (!device) {
    const booted = JSON.parse(await execCapture('xcrun', ['simctl', 'list', 'devices', 'booted', '--json']));
    const first = Object.values(booted.devices ?? {}).flat()[0];
    if (!first) throw new Error('No booted simulator. Boot one, or pass --device <udid>.');
    device = first.udid;
  }
  const sdk = physical ? 'iphoneos' : 'iphonesimulator';

  console.log(`Building the app (${configuration}) for ${physical ? physical.name : 'the simulator'} with nitro-ui.`);
  await exec(cli, ['ios', '--release', '--build-only', '--device', device], { cwd: root });

  const apps = await builtApps(root, configuration, sdk);
  if (apps.length !== 1) {
    throw new Error(`Expected one built app under ${join(root, '.nitro', 'build', 'Build', 'Products')}, found ${apps.length}.`);
  }
  const [appPath] = apps;
  const plist = join(appPath, 'Info.plist');
  const bundleId = (await execCapture('plutil', ['-extract', 'CFBundleIdentifier', 'raw', '-o', '-', plist])).trim();
  if (!bundleId) throw new Error(`${plist} names no CFBundleIdentifier.`);

  // Checked before anything is installed: without the map every frame is a bytecode offset.
  const intermediates = join(root, '.nitro', 'build', 'Build', 'Intermediates.noindex');
  const builtBundle = join(appPath, 'main.hbc');
  const maps = await findNewest(intermediates, 'main.hbc.map');
  const [builtMap] = maps;
  if (!builtMap) {
    throw new Error(`The build left no main.hbc.map under ${intermediates}. Without it every frame in a profile is a bytecode offset.`);
  }
  const stale = await mapIsStale(builtMap, builtBundle);
  if (stale) {
    console.warn(`\nWarning: ${builtMap} (${stale.mapMtime.toISOString()}) is older than the bundle it should describe (${builtBundle}). It may be left over from an earlier build.`);
  }
  const sourceMap = join(root, NITRO_IOS_SOURCE_MAP_PATH);
  await mkdir(join(sourceMap, '..'), { recursive: true });
  await copyFile(builtMap, sourceMap);

  await exec('plutil', ['-replace', PROFILER_PLIST_KEY, '-bool', 'true', plist]);
  await exec('plutil', ['-replace', PROFILER_PLIST_PORT_KEY, '-integer', String(port), plist]);
  if (physical) await exec('plutil', ['-replace', PROFILER_PLIST_TRANSPORT_KEY, '-string', 'listen', plist]);
  // Editing the plist breaks the signature; see profile-build.js.
  if (physical) {
    const details = await execCapture('codesign', ['-dvv', appPath], { includeStderr: true }).catch(() => '');
    const identity = signingIdentityFrom(details);
    if (!identity) throw new Error(`${bundleId} was not code signed, so it cannot be installed on a device. Set a development team for the target in Xcode, then run this again.`);
    await exec('codesign', ['--force', '--sign', identity, '--preserve-metadata=identifier,entitlements,flags', appPath]);
  } else {
    await exec('codesign', ['--force', '--sign', '-', '--preserve-metadata=entitlements', appPath]);
  }
  console.log(`Armed ${PROFILER_PLIST_KEY} in the built app only; your project is unchanged.`);

  console.log(`Installing ${bundleId}.`);
  if (physical) {
    await exec('xcrun', ['devicectl', 'device', 'install', 'app', '--device', device, appPath]);
    if (options.launch !== false) {
      await exec('xcrun', ['devicectl', 'device', 'process', 'launch', '--device', device, '--terminate-existing', bundleId]);
      console.log(`Launched ${bundleId}. Keep the phone unlocked: the profiler starts once the app is running.`);
    }
  } else {
    await exec('xcrun', ['simctl', 'install', device, appPath]);
    if (options.launch !== false) {
      await exec('xcrun', ['simctl', 'launch', '--terminate-running-process', device, bundleId]);
      console.log(`Launched ${bundleId}.`);
    }
  }

  console.log('');
  console.log('Ready. Record it with:');
  console.log(`  tracesift record start --platform nitro${portFlag(port)}`);
  return { applicationId: bundleId, appPath, sourceMap, staleMap: Boolean(stale), port, target: physical ? 'device' : 'simulator' };
}
