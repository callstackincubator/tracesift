// `tracesift profile build --platform nitro`: a profiling build of a NitroUI app on the iOS simulator
// or a wired iPhone. NitroUI builds through `nitro-ui ios`, which is asked only to build; the app is
// then armed, installed and launched here, the way profile-build.js does it for React Native.
import { access, copyFile, mkdir, readdir, stat } from 'node:fs/promises';
import { constants } from 'node:fs';
import { join, resolve } from 'node:path';

import { capture, listPhysicalIosDevices, matchPhysicalDevice } from './ios-devices.js';
import {
  detectPackageManager, mapIsStale, PROFILER_PLIST_KEY, PROFILER_PLIST_PORT_KEY,
  PROFILER_PLIST_TRANSPORT_KEY, signingIdentityFrom,
} from './profile-build.js';
import { DEFAULT_PROFILER_PORT } from './rn-profiler-link.js';

export const NITRO_PROFILER_PACKAGE = '@callstack/tracesift-profiler-nitro';
/** Where the built app's source map is kept, under the app root. `.nitro/` is NitroUI's own, git-ignored output. */
export const NITRO_SOURCE_MAP_PATH = join('.nitro', 'tracesift', 'main.hbc.map');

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
  const sourceMap = join(root, NITRO_SOURCE_MAP_PATH);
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
  console.log('  tracesift record start --platform nitro');
  return { applicationId: bundleId, appPath, sourceMap, staleMap: Boolean(stale), port, target: physical ? 'device' : 'simulator' };
}
