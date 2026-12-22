// Regenerates trace.json.gz from a real Hermes release export (the .json.gz that `tracesift record stop`
// writes): a NitroUI demo app where Hermes inlined `tracesiftHeavyComputation`, the prime sieve and the
// long-list helpers into the `onTap` arrows, so the sampled frames are anonymous but keep their source
// position. Only the two heavy tasks (windows below, in ms from the profile start) are kept, and the
// capture's machine details are dropped.
//
//   node test-fixtures/release-hermes-inlined/make-fixture.mjs <export.json.gz>
import fs from 'node:fs';
import zlib from 'node:zlib';

const WINDOWS = [[4600, 4900], [7500, 8700]];

const raw = JSON.parse(zlib.gunzipSync(fs.readFileSync(process.argv[2])));
const nodes = [];
const samples = [];
const deltas = [];
for (const event of raw.traceEvents) {
  const data = event.args?.data ?? {};
  nodes.push(...(data.cpuProfile?.nodes ?? []));
  samples.push(...(data.cpuProfile?.samples ?? []));
  deltas.push(...(data.timeDeltas ?? []));
}
const idle = nodes.find((n) => n.callFrame.functionName === '(idle)')?.id;

const keptSamples = [];
const keptDeltas = [];
let at = 0;
let lastKept = 0;
samples.forEach((id, index) => {
  at += deltas[index];
  const ms = at / 1000;
  if (!WINDOWS.some(([from, to]) => ms >= from && ms < to)) return;
  keptSamples.push(id);
  keptDeltas.push(at - lastKept);
  lastKept = at;
});
// A closing idle sample, so the last task has an end the idle-gap rule can see.
keptSamples.push(idle);
keptDeltas.push(deltas[0]);

const usedIds = new Set(keptSamples);
const byId = new Map(nodes.map((n) => [n.id, n]));
const keepIds = new Set();
for (const id of usedIds) for (let n = byId.get(id); n; n = byId.get(n.parent)) keepIds.add(n.id);
const trimmed = nodes.filter((n) => keepIds.has(n.id)).map((n) => ({ ...n, children: (n.children ?? []).filter((c) => keepIds.has(c)) }));

const [entry] = raw.metadata.sourceMaps;
const out = {
  metadata: {
    enhancedTraceVersion: 1,
    sourceMaps: [{ url: entry.url, sourceMapUrl: 'main.hbc.map', sourceMap: entry.sourceMap }],
  },
  traceEvents: [
    { name: 'Profile', cat: 'disabled-by-default-v8.cpu_profiler', ph: 'P', pid: 1, tid: 1, ts: 0, id: '0x1', args: { data: { startTime: 0 } } },
    { name: 'ProfileChunk', cat: 'disabled-by-default-v8.cpu_profiler', ph: 'P', pid: 1, tid: 1, ts: 0, id: '0x1', args: { data: { cpuProfile: { nodes: trimmed, samples: keptSamples }, timeDeltas: keptDeltas } } },
  ],
};
fs.writeFileSync(new URL('./trace.json.gz', import.meta.url), zlib.gzipSync(JSON.stringify(out)));
