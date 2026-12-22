// Symbolication for a NitroUI debug build. Its dev server (`nitro-ui start`) keeps every bundle's source map in
// memory under `nitro:///<sha256>.js` and offers no way to fetch one, only POST /symbolicate, which rewrites the
// `nitro:///…js:line:column` locations inside a stack-trace text. So the profile's frames are sent as one batch of
// fake stack lines and read back.
import { isIP } from 'node:net';

const FRAMES_PER_REQUEST = 2_000;
const REQUEST_TIMEOUT_MS = 10_000;
const NITRO_URL = /^nitro:\/\/\/[0-9a-f]+\.js$/;

/** The dev server runs on the developer's machine or network; a hello naming anything else is not trusted with a POST. */
export function isLocalOrigin(origin) {
  let url;
  try { url = new URL(origin); } catch { return false; }
  if (url.protocol !== 'http:') return false;
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.localhost')) return true;
  switch (isIP(host)) {
    case 4: {
      const [a, b] = host.split('.').map(Number);
      return a === 127 || a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || (a === 169 && b === 254);
    }
    case 6: return host === '::1' || /^f[cd]/i.test(host) || /^fe80:/i.test(host);
    default: return false;
  }
}

/** The address the CLI reaches the dev server at. An Android emulator reports the host as `10.0.2.2`, which only the
 * emulator can route; from this machine the same server is `localhost`. */
export function reachableDevServer(devServer, platform) {
  if (platform !== 'android') return devServer;
  let url;
  try { url = new URL(devServer); } catch { return devServer; }
  if (url.hostname !== '10.0.2.2') return devServer;
  url.hostname = 'localhost';
  return url.origin;
}

/** `file:line:column` out of the server's rewritten stack line, or null when it left the frame alone. */
function resolvedLocation(line) {
  const match = /\((.+):(\d+):(\d+)\)$/.exec(line);
  if (!match || match[1].startsWith('nitro:///')) return null;
  return { url: match[1], line: Number(match[2]), column: Number(match[3]) };
}

/**
 * Resolve the `nitro:///…` frames of a CDP profile in place, through the dev server. The position Hermes reported is
 * kept as `bundleUrl`/`bundleLineNumber`/`bundleColumnNumber`, as the analyzer's own symbolication does.
 * Returns how many frames resolved, and a warning when the server could not be used.
 */
export async function symbolicateNitroDevProfile(profile, reportedDevServer, { fetchImpl = fetch, platform } = {}) {
  const devServer = reachableDevServer(reportedDevServer, platform);
  const frames = new Map();
  for (const { callFrame } of profile.nodes) {
    if (!NITRO_URL.test(callFrame.url) || callFrame.lineNumber < 0 || callFrame.columnNumber < 0) continue;
    const key = `${callFrame.url}:${callFrame.lineNumber + 1}:${callFrame.columnNumber + 1}`;
    if (!frames.has(key)) frames.set(key, []);
    frames.get(key).push(callFrame);
  }
  if (frames.size === 0) return { resolved: 0, warnings: [] };
  if (!isLocalOrigin(devServer)) {
    return { resolved: 0, warnings: [`The app reported the dev server ${devServer}, which is not a local address, so its frames were left unsymbolicated.`] };
  }

  const keys = [...frames.keys()];
  let resolved = 0;
  try {
    for (let start = 0; start < keys.length; start += FRAMES_PER_REQUEST) {
      const batch = keys.slice(start, start + FRAMES_PER_REQUEST);
      const response = await fetchImpl(new URL('/symbolicate', devServer), {
        method: 'POST',
        redirect: 'error',
        body: batch.map((key) => `    at f (${key})`).join('\n'),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (!response.ok) throw new Error(`answered ${response.status}`);
      const { message } = await response.json();
      const lines = typeof message === 'string' ? message.split('\n') : [];
      if (lines.length !== batch.length) throw new Error('returned a different number of frames than it was sent');
      batch.forEach((key, index) => {
        const location = resolvedLocation(lines[index]);
        if (!location) return;
        for (const callFrame of frames.get(key)) {
          callFrame.bundleUrl = callFrame.url;
          callFrame.bundleLineNumber = callFrame.lineNumber;
          callFrame.bundleColumnNumber = callFrame.columnNumber;
          callFrame.url = location.url;
          callFrame.lineNumber = location.line - 1;
          callFrame.columnNumber = location.column - 1;
        }
        resolved += frames.get(key).length;
      });
    }
  } catch (error) {
    return { resolved, warnings: [`The NitroUI dev server at ${devServer} could not symbolicate the profile (${error?.message ?? error}); keep it running while you record. Frames are left as bundle positions.`] };
  }
  return { resolved, warnings: [] };
}
