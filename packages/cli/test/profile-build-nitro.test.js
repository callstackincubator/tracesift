import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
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

const IMPORT = "import '@callstack/tracesift-profiler-nitro'";

// A NitroUI app with the profiler installed. The build stops at the first command, which is after the import step.
async function nitroApp(t, { entry, files = { 'src/index.tsx': "import { App } from './App'\nrenderRoot(App)\n" }, appJson = { name: 'Demo' } } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'tracesift-nitro-entry-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'node_modules', '.bin'), { recursive: true });
  await mkdir(join(root, 'node_modules', '@callstack', 'tracesift-profiler-nitro'), { recursive: true });
  await writeFile(join(root, 'node_modules', '.bin', 'nitro-ui'), '');
  await writeFile(join(root, 'package.json'), '{}');
  await writeFile(join(root, 'app.json'), JSON.stringify(entry ? { ...appJson, entry } : appJson));
  for (const [name, text] of Object.entries(files)) {
    await mkdir(join(root, name, '..'), { recursive: true });
    await writeFile(join(root, name), text);
  }
  return root;
}

async function runBuild(root, extra = {}) {
  const logs = [];
  const log = console.log;
  console.log = (...args) => logs.push(args.join(' '));
  try {
    await profileBuildNitro({
      projectRoot: root, os: 'ios', device: 'SIM', exec: async () => { throw new Error('STOP'); },
      execCapture: async () => '[]', ...extra,
    });
  } catch (error) {
    if (error.message !== 'STOP') throw error;
  } finally {
    console.log = log;
  }
  return logs.join('\n');
}

test('the profiler import is inserted once at the top of the entry file, and not again on a rerun', async (t) => {
  const root = await nitroApp(t);
  const entry = join(root, 'src/index.tsx');
  const logs = await runBuild(root);
  assert.equal(await readFile(entry, 'utf8'), `${IMPORT}\nimport { App } from './App'\nrenderRoot(App)\n`);
  assert.match(logs, new RegExp(`Added .* to ${entry.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
  const again = await runBuild(root);
  assert.equal((await readFile(entry, 'utf8')).split(IMPORT).length, 2);
  assert.match(again, /already imports/);
});

test('app.json names the entry, whatever its extension; line endings and a shebang survive', async (t) => {
  const root = await nitroApp(t, { entry: 'app/main.js', files: { 'app/main.js': '#!/usr/bin/env node\r\nrun()\r\n' } });
  await runBuild(root);
  assert.equal(await readFile(join(root, 'app/main.js'), 'utf8'), `#!/usr/bin/env node\r\n${IMPORT}\r\nrun()\r\n`);
  const ts = await nitroApp(t, { entry: 'src/main', files: { 'src/main.ts': 'run()\n' } });
  await runBuild(ts);
  assert.equal(await readFile(join(ts, 'src/main.ts'), 'utf8'), `${IMPORT}\nrun()\n`);
});

test('an existing import or require of the package, in either quote style, is left alone', async (t) => {
  for (const text of ['import "@callstack/tracesift-profiler-nitro";\nrun()\n', "const p = require('@callstack/tracesift-profiler-nitro')\n", "import { TracesiftProfiler } from '@callstack/tracesift-profiler-nitro'\n"]) {
    const root = await nitroApp(t, { files: { 'src/index.tsx': text } });
    await runBuild(root);
    assert.equal(await readFile(join(root, 'src/index.tsx'), 'utf8'), text);
  }
});

test('a missing entry file fails before any build, naming the line to add', async (t) => {
  const root = await nitroApp(t, { files: {} });
  await assert.rejects(runBuild(root), (error) => /no JS entry file/.test(error.message) && error.message.includes(IMPORT));
});

test('--no-install leaves the source alone and says which line to add', async (t) => {
  const root = await nitroApp(t);
  const logs = await runBuild(root, { install: false });
  assert.equal(await readFile(join(root, 'src/index.tsx'), 'utf8'), "import { App } from './App'\nrenderRoot(App)\n");
  assert.match(logs, /--no-install: not editing your source/);
  assert.ok(logs.includes(IMPORT));
});
