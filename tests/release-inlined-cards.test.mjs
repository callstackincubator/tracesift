import assert from 'node:assert/strict';
import fs from 'node:fs';
import zlib from 'node:zlib';
import { test } from 'node:test';
import { taskBreakdownSlices } from '../src/lib/contribution.ts';
import { ruleClassTable } from '../src/lib/frame-classes.ts';
import { coerceCdpProfile } from '../src/lib/js-profile.ts';
import { selectTaskCards } from '../src/lib/task-cards.ts';
import { collectRetainedSourceMaps, symbolicateProfile } from '../src/lib/symbolicate.ts';
import { extractTasks } from '../src/lib/tasks.ts';

/**
 * A Hermes release build of a NitroUI demo app, trimmed to its two heavy taps. Hermes inlined the
 * named helpers (`tracesiftHeavyComputation`, `tracesiftBuildLongListRows`, …) into the `onTap`
 * arrows, so the frames that ran are anonymous but keep their `src/…` position through the map.
 * Regenerate with `test-fixtures/release-hermes-inlined/make-fixture.mjs`.
 */
const FIXTURE = new URL('../test-fixtures/release-hermes-inlined/trace.json.gz', import.meta.url);

function cards() {
  const raw = JSON.parse(zlib.gunzipSync(fs.readFileSync(FIXTURE)));
  const profile = coerceCdpProfile(raw);
  symbolicateProfile(profile, collectRetainedSourceMaps(raw));
  const durationMs = (profile.endTime - profile.startTime) / 1000;
  const table = ruleClassTable(profile.nodes.map((node) => node.callFrame));
  return selectTaskCards(profile, durationMs, extractTasks(profile), table).cards;
}

const byDuration = (all, min, max) => all.find((card) => card.durationMs >= min && card.durationMs < max);

test('the inlined handler is the feature, not time that never entered your code', () => {
  const card = byDuration(cards(), 200, 230);
  assert.ok(card, 'no ~212 ms task');
  assert.equal(card.outsideBoundariesMs, 0);
  assert.ok(card.boundaryFrames.some((frame) => frame.name === 'ComputeScreen.tsx:9' && frame.totalMs > 120));
  assert.equal(taskBreakdownSlices(card).some((slice) => slice.kind === 'outside'), false);
  assert.match(card.shapeline, /% in ComputeScreen\.tsx:9/);
});

test('the long-list handler\'s ~888 ms counts as your code and gets a band', () => {
  const card = byDuration(cards(), 950, 1050);
  assert.ok(card, 'no ~1 s task');
  const handler = card.boundaryFrames.find((frame) => frame.name === 'LongListScreen.tsx:29');
  assert.ok(handler && handler.totalMs > 880 && handler.totalMs < 900, `handler is ${handler?.totalMs} ms`);
  assert.ok(taskBreakdownSlices(card).some((slice) => slice.kind === 'boundary' && slice.name === 'LongListScreen.tsx:29'));
  // The renderer's own time after the handler is still reported as outside your code.
  assert.ok(card.outsideBoundariesMs > 0 && card.outsideBoundariesMs < 100);
});

test('no headline share exceeds 100%', () => {
  const all = cards();
  assert.equal(all.length, 2);
  for (const card of all) {
    for (const [, share] of card.shapeline.matchAll(/(\d+)%/g)) assert.ok(Number(share) <= 100, card.shapeline);
  }
});
