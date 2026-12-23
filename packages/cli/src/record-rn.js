// Choosing between the two React Native capture routes.
import { defaultMetroOrigin, metroTargets, parseMetroOrigin, selectMetroTarget } from './metro.js';
import { reserveAndroidDevice, reverseAndroidDevices } from './android-devices.js';
import { awaitProfilerApp, DEFAULT_PROFILER_PORT, isAndroidNitroApp, isNitroApp, noAppConnectedMessage, RELEASE_TARGET_PREFIX, releaseSelection } from './rn-profiler-link.js';
import { errorText } from './record-common.js';
import { writeRecordState } from './record-state.js';

// How long to hold the port open for a release build before giving up.
const CONNECT_TIMEOUT_MS = 20_000;

/** Record from whichever React Native app we can reach, or from a NitroUI app, which has no Metro to try. */
export async function runRnAnyRecording(options) {
  const port = options.profilerPort ?? DEFAULT_PROFILER_PORT;
  // A chosen `release:<device>` target is never a Metro target: skip Metro and
  // accept only that device's app.
  const chosen = typeof options.targetId === 'string' && options.targetId.startsWith(RELEASE_TARGET_PREFIX);
  const selection = chosen ? await releaseSelection(options.targetId) : {};
  // NitroUI has no inspector in any build, so it is only ever the in-app link, and only a NitroUI app will do.
  const nitro = options.platform === 'nitro';
  if (nitro) {
    try {
      await selectNitroDevice(options, port, selection);
    } catch (error) {
      await writeFailedState(options, port, nitro, error);
      throw error;
    }
  }

  // The listener goes up first so an app that is already retrying its dial is
  // caught while Metro is still being probed.
  const controller = new AbortController();
  const pending = awaitProfilerApp({ port, signal: controller.signal, ...selection });
  // Nothing awaits this until Metro has been ruled out, and an unobserved
  // rejection in between would take the recorder down with it.
  pending.catch(() => undefined);

  const metroFailure = nitro ? 'NitroUI has no Metro.' : chosen ? 'A release build was chosen.' : await probeMetro(options);
  if (!metroFailure) {
    controller.abort(new Error('Recording over Metro instead.'));
    pending.then((link) => link.close()).catch(() => undefined);
    const { runRnRecording } = await import('./record-rn-session.js');
    return runRnRecording(options);
  }

  let timer;
  const deadline = new Promise((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(noAppConnectedMessage(metroFailure, port, nitro ? 'nitro' : 'rn'))), CONNECT_TIMEOUT_MS);
    timer.unref?.();
  });
  deadline.catch(() => undefined);

  let link;
  try {
    link = await Promise.race([pending, deadline]);
  } catch (error) {
    await writeFailedState(options, port, nitro, error);
    throw error;
  } finally {
    clearTimeout(timer);
    controller.abort(new Error('Gave up waiting for a release build.'));
  }

  const { runRnReleaseRecording } = await import('./rn-release-session.js');
  return runRnReleaseRecording({ ...options, link });
}

/** Narrow a NitroUI recording to NitroUI apps and, when `--device` names an Android device, to that device's app. */
export async function selectNitroDevice(options, port, selection) {
  let android = false;
  if (options.device) {
    // Every Android app reaches this machine as the same loopback connection, so the requested device is told apart
    // by being the only one with the port reversed. False when `--device` is not an Android serial.
    android = await (options.reserveAndroid ?? reserveAndroidDevice)(port, options.device);
    // Not attached over adb: an iOS device, or a device that is gone, whose app no other app may stand in for.
    if (!android) {
      const iosKey = await (options.resolveIosDevice ?? resolveIosDevice)(options.device);
      if (!iosKey) {
        throw new Error(`${options.device} is not an attached Android device, a booted simulator or a connected iPhone. Check \`adb devices\`.`);
      }
      // Narrow to that device's app, so another NitroUI app dialing in first (an Android one, say) is not recorded.
      // A chosen `release:` target already did.
      if (!options.targetId?.startsWith(RELEASE_TARGET_PREFIX)) Object.assign(selection, await (options.releaseSelection ?? releaseSelection)(`${RELEASE_TARGET_PREFIX}${iosKey}`));
    }
  } else {
    // An Android app reaches this machine through `adb reverse`; the profile build set it up, and a device that
    // was unplugged or restarted since has lost it. Redoing it is harmless.
    const reversed = await (options.reverseAndroid ?? reverseAndroidDevices)(port).catch(() => []);
    // `release:android-2` is only a position in a listing; with several devices it would take whichever dials first.
    if (/^release:android(-\d+)?$/.test(options.targetId ?? '') && reversed.length > 1) {
      throw new Error('More than one Android device is attached, and their apps cannot be told apart by target id. Pass --device <serial>.');
    }
  }
  const chosenAccept = selection.accept;
  selection.accept = (hello, origin) => (android ? isAndroidNitroApp(hello, origin) : isNitroApp(hello))
    && (!chosenAccept || chosenAccept(hello, origin));
}

/** The id of the booted simulator (named by id or name) or connected iPhone `device` names, or null. */
async function resolveIosDevice(device) {
  const { listBootedSimulators, listTunnelDevices } = await import('./ios-devices.js');
  const [simulators, phones] = await Promise.all([listBootedSimulators().catch(() => []), listTunnelDevices().catch(() => [])]);
  const simulator = simulators.find((entry) => entry.id === device || entry.name === device);
  if (simulator) return simulator.id;
  return phones.find((phone) => phone.udid === device)?.udid ?? null;
}

/** Neither recorder ever started, so neither has written a record state. Without one `record start` waits out its
 * own budget and reports a timeout in place of the reason collected here. */
function writeFailedState(options, port, nitro, error) {
  return writeRecordState(options.home, {
    apiVersion: 1,
    pid: process.pid,
    mode: 'local',
    state: 'failed',
    startedAt: Date.now(),
    url: `http://127.0.0.1:${port}`,
    targetLabel: nitro ? 'NitroUI app' : 'React Native app',
    error: errorText(error),
  }).catch(() => undefined);
}

/** Is there a debug build on Metro we can attach to? */
async function probeMetro(options) {
  try {
    const origin = parseMetroOrigin(options.metro || defaultMetroOrigin());
    const found = await metroTargets(origin);
    selectMetroTarget(found, {
      app: options.app, device: options.device, targetId: options.targetId, origin,
    });
    return null;
  } catch (error) {
    return errorText(error);
  }
}
