import assert from 'node:assert/strict';
import fs from 'node:fs';
import zlib from 'node:zlib';
import { test } from 'node:test';
import { ruleClassTable } from '../src/lib/frame-classes.ts';
import { coerceCdpProfile } from '../src/lib/js-profile.ts';
import { selectTaskCards } from '../src/lib/task-cards.ts';
import { extractTasks } from '../src/lib/tasks.ts';

/**
 * The debug build of the demo app behind `release-hermes-inlined`, trimmed to the same two taps. Here
 * the `onTap` arrows are anonymous but the helpers keep their names, so named features sit under an
 * unnamed handler and must stay the boundaries. Regenerate with
 * `test-fixtures/debug-hermes-named/make-fixture.mjs`.
 */
const FIXTURE = new URL('../test-fixtures/debug-hermes-named/trace.json.gz', import.meta.url);

function cards() {
  const profile = coerceCdpProfile(JSON.parse(zlib.gunzipSync(fs.readFileSync(FIXTURE))));
  const durationMs = (profile.endTime - profile.startTime) / 1000;
  const table = ruleClassTable(profile.nodes.map((node) => node.callFrame));
  return selectTaskCards(profile, durationMs, extractTasks(profile), table).cards;
}

const names = (card) => card.boundaryFrames.map((frame) => frame.name);

test('the compute card is divided by the named features, not swallowed by the anonymous handler', () => {
  const card = cards().find((c) => c.durationMs > 380 && c.durationMs < 430);
  assert.ok(card, 'no ~406 ms task');
  assert.deepEqual(names(card), ['tracesiftHeavyComputation', 'tracesiftHeavyComputation']);
  assert.ok(!names(card).some((name) => name.includes('ComputeScreen.tsx')));
  assert.ok(card.outsideBoundariesMs < 5);

  // The fib and sieve work is reported under those named boundaries.
  const reported = new Set(card.boundaryFrames.flatMap((frame) => [
    ...frame.culprits.map((culprit) => culprit.name),
    ...(frame.inside ?? []).map((band) => band.name),
  ]));
  assert.ok(reported.has('tracesiftFibonacciHotspot'), [...reported].join());
  assert.ok(reported.has('tracesiftPrimeSieveHotspot'), [...reported].join());
});

test('the long-list card keeps its named builder as the feature', () => {
  const card = cards().find((c) => c.durationMs > 1100 && c.durationMs < 1200);
  assert.ok(card, 'no ~1.1 s task');
  assert.ok(names(card).includes('tracesiftBuildLongListRows'));
  for (const [, share] of card.shapeline.matchAll(/(\d+)%/g)) assert.ok(Number(share) <= 100, card.shapeline);
});
