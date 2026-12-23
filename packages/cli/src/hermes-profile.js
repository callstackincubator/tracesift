// Hermes "Tracery" sampling profiles, converted to the CDP profile shape the rest of the pipeline
// already speaks.

// Hermes' id generator starts at 1 and the first node it allocates is the
// root, which is also the only node emitted without a `parent`.
const ROOT_FRAME_ID = 1;

/** `funcName(file:line:column)`, the name Hermes builds when debug info exists. */
const NAMED_LOCATION = /^(.*)\((.+):(\d+):(\d+)\)$/;

/** Hermes spells the root `[root]`; the analyzer's idle/root handling wants `(root)`. */
const ROOT_FUNCTION_NAME = '(root)';

/** What the analyzer calls time the thread spent running nothing; it is what ends a task. */
const IDLE_FUNCTION_NAME = '(idle)';

/** Parse the bytes a Hermes dump produced. */
export function parseTraceryProfile(text, { framework } = {}) {
  const trimmed = typeof text === 'string' ? text.trim() : '';
  if (trimmed === '') {
    const nitro = framework === 'nitro'
      ? ' NitroUI creates its Hermes runtime without the sampler unless react-nitro enables sample profiling (`.withEnableSampleProfiling(true)` in createHermesRuntime); see the README of @callstack/tracesift-profiler-nitro.'
      : '';
    throw new Error(`The app returned an empty profile. Hermes writes nothing when no runtime has the sampling profiler registered — reload the app and record again.${nitro}`);
  }
  let raw;
  try {
    raw = JSON.parse(trimmed);
  } catch (error) {
    throw new Error(`The app returned a profile that is not JSON: ${error.message}`);
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('The app returned a profile that is not a Hermes sampling profile.');
  }
  return raw;
}

/** The thread that did the most sampling. */
function busiestThread(samples) {
  const counts = new Map();
  for (const sample of samples) {
    const tid = String(sample.tid ?? '');
    counts.set(tid, (counts.get(tid) ?? 0) + 1);
  }
  let best = '';
  let bestCount = -1;
  for (const [tid, count] of counts) {
    if (count > bestCount) { best = tid; bestCount = count; }
  }
  return best;
}

/** Build a CDP `callFrame` from one Tracery stack frame. */
function callFrameFor(frame, bundleUrl) {
  const name = typeof frame.name === 'string' ? frame.name : '';
  const category = typeof frame.category === 'string' ? frame.category : '';

  if (category === 'root') {
    return { functionName: ROOT_FUNCTION_NAME, scriptId: '0', url: '', lineNumber: -1, columnNumber: -1 };
  }

  if (category !== 'JavaScript') {
    // `[Native] fn`, `[HostFunction] fn`, `[<gc reason>]`, `[multiple]`. The
    // names are already bracketed the way the analyzer's frame naming expects,
    // so they are passed through whole.
    return { functionName: name, scriptId: '0', url: '', lineNumber: -1, columnNumber: -1 };
  }

  // Debug info present: Hermes bakes the location into the name and repeats it
  // in `line`/`column`, both as strings and both one-based.
  if (frame.line !== undefined && frame.column !== undefined) {
    const line = Number(frame.line);
    const column = Number(frame.column);
    const match = NAMED_LOCATION.exec(name);
    return {
      functionName: match ? match[1] : name,
      scriptId: '1',
      url: match ? match[2] : bundleUrl,
      lineNumber: Number.isFinite(line) ? Math.max(-1, line - 1) : -1,
      columnNumber: Number.isFinite(column) ? Math.max(-1, column - 1) : -1,
    };
  }

  const funcVirtAddr = Number(frame.funcVirtAddr);
  const offset = Number(frame.offset);
  const position = (Number.isFinite(funcVirtAddr) ? funcVirtAddr : 0) + (Number.isFinite(offset) ? offset : 0);
  return {
    functionName: name,
    scriptId: '1',
    url: bundleUrl,
    lineNumber: 0,
    columnNumber: position,
  };
}

/**
 * Hermes has one sampling profiler per process, shared by everything in the app. A profile with no
 * samples has two usual causes: nothing ran, or something else in the app reset or collected the
 * sampler while this recording was open (each dump empties Hermes' buffer). The second looks the same
 * from here and is easy to miss, so the message names it.
 */
export const EMPTY_PROFILE_MESSAGE =
  'The app returned a profile with no samples. Hermes has one sampling profiler per app, so either nothing ran ' +
  '(record for longer, keep the app in the foreground) or something else in the app drove that profiler during ' +
  'the recording and reset or collected its samples — for example an error-monitoring SDK with JS profiling on ' +
  "(such as Sentry's profilesSampleRate) or another profiling library. Turn that off in the build you record, then record again.";

/** Convert a parsed Hermes Tracery profile into the CDP profile shape `cpuProfileToTraceEvents` takes. */
export function traceryToCpuProfile(raw, { bundleUrl = '' } = {}) {
  const stackFrames = raw.stackFrames && typeof raw.stackFrames === 'object' ? raw.stackFrames : null;
  const rawSamples = Array.isArray(raw.samples) ? raw.samples : null;
  if (!stackFrames || !rawSamples) {
    throw new Error('The app returned a profile with no stackFrames or samples. This is not a Hermes sampling profile.');
  }
  if (rawSamples.length === 0) {
    throw new Error(EMPTY_PROFILE_MESSAGE);
  }

  // Every thread shares the frame tree, so the whole table is carried over and
  // the samples decide which of it is reachable. The root goes first, which is
  // what a CDP profile's consumers expect.
  const nodes = [];
  for (const [key, frame] of Object.entries(stackFrames)) {
    if (!frame || typeof frame !== 'object') continue;
    const id = Number(key);
    if (!Number.isFinite(id)) continue;
    const parent = typeof frame.parent === 'number' ? frame.parent : Number(frame.parent);
    nodes.push({
      id,
      callFrame: callFrameFor(frame, bundleUrl),
      ...(Number.isFinite(parent) ? { parent } : {}),
    });
  }
  if (nodes.length === 0) throw new Error('The app returned a profile with an empty stack frame table.');
  nodes.sort((a, b) => (a.id === ROOT_FRAME_ID ? -1 : b.id === ROOT_FRAME_ID ? 1 : a.id - b.id));

  const tid = busiestThread(rawSamples);
  const samples = [];
  const timestamps = [];
  for (const sample of rawSamples) {
    if (String(sample.tid ?? '') !== tid) continue;
    // `sf` is a number while the stackFrames keys are decimal strings; the
    // node ids above are numbers, so this needs no translation beyond Number.
    const sf = Number(sample.sf);
    const ts = Number(sample.ts);
    if (!Number.isFinite(sf) || !Number.isFinite(ts)) continue;
    samples.push(sf);
    timestamps.push(ts);
  }
  if (samples.length === 0) {
    throw new Error('The app returned a profile whose samples carry no usable stack frame ids.');
  }

  // A sample whose whole stack is the root is the runtime thread sitting in its event loop (or in native code
  // outside the VM): no JS ran. The analyzer finds task boundaries and the busy share from `(idle)`, and a root
  // sample is not one, so a recording that is 80 % waiting read as a single task of "uninterrupted work".
  if (samples.includes(ROOT_FRAME_ID)) {
    const idleId = nodes.reduce((max, node) => Math.max(max, node.id), 0) + 1;
    nodes.push({
      id: idleId,
      callFrame: { functionName: IDLE_FUNCTION_NAME, scriptId: '0', url: '', lineNumber: -1, columnNumber: -1 },
      parent: ROOT_FRAME_ID,
    });
    for (let index = 0; index < samples.length; index += 1) if (samples[index] === ROOT_FRAME_ID) samples[index] = idleId;
  }

  const startTime = timestamps[0];
  const timeDeltas = timestamps.map((ts, index) => (index === 0 ? 0 : Math.max(0, ts - timestamps[index - 1])));

  return { nodes, samples, timeDeltas, startTime };
}
