import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { findNewest, nitroInstallArgs, profileBuildNitro } from '../src/profile-build-nitro.js';
import { profileBuild } from '../src/profile-build.js';

test('the profiler is added as a runtime dependency, which is what NitroUI links', () => {
  assert.deepEqual(nitroInstallArgs('npm'), ['install', '--save', '@callstack/tracesift-profiler-nitro']);
  assert.deepEqual(nitroInstallArgs('bun'), ['add', '@callstack/tracesift-profiler-nitro']);
});

test('the newest main.hbc.map under the build products wins', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'tracesift-nitro-build-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const [directory, seconds] of [['a/Debug', 1000], ['b/Release', 2000]]) {
    await mkdir(join(root, directory), { recursive: true });
    const path = join(root, directory, 'main.hbc.map');
    await writeFile(path, '{}');
    await utimes(path, seconds, seconds);
  }
  assert.deepEqual(await findNewest(root, 'main.hbc.map'), [join(root, 'b/Release/main.hbc.map'), join(root, 'a/Debug/main.hbc.map')]);
});

test('a debug build is refused with the way to record one, and the platform is routed', async (t) => {
  await assert.rejects(profileBuildNitro({ variant: 'debug', exec: async () => undefined }), /Release configuration.*record start --platform nitro/s);
  const root = await mkdtemp(join(tmpdir(), 'tracesift-nitro-app-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await assert.rejects(profileBuild({ platform: 'nitro', projectRoot: root }), /root of a NitroUI app/);
});
