import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('./generate-legacy-update.mjs', import.meta.url));
const version = '1.2.3';
const assets = Object.fromEntries(Object.entries({
  'macos-arm64': '.tar.gz', 'macos-amd64': '.tar.gz',
  'windows-amd64': '.zip', 'linux-amd64': '.tar.gz',
}).map(([platform, suffix]) => [platform, `cursor-byok-${version}-${platform}${suffix}`]));

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'legacy-assets-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const name of Object.values(assets)) await writeFile(join(dir, name), `sample:${name}`);
  const output = join(dir, 'update.json');
  const run = () => spawnSync(process.execPath, [cli, '--version', version, '--repository', 'example/demo',
    '--assets-dir', dir, '--output', output], { encoding: 'utf8' });
  return { dir, output, run };
}

test('records the exact positive byte length of every required platform asset', async (t) => {
  const { dir, output, run } = await fixture(t);
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  const { platforms } = JSON.parse(await readFile(output, 'utf8'));
  for (const [platform, name] of Object.entries(assets)) {
    assert.equal(platforms[platform].size, (await stat(join(dir, name))).size);
  }
});

test('does not write the update manifest if any required platform is a zero-byte file', async (t) => {
  const { dir, output, run } = await fixture(t);
  await writeFile(output, 'previous manifest');
  for (const name of Object.values(assets)) {
    const path = join(dir, name);
    await writeFile(path, '');
    const result = run();
    assert.equal(result.status, 1, name);
    assert.ok(result.stderr.includes(name), result.stderr);
    assert.match(result.stderr, /empty/i);
    assert.equal(await readFile(output, 'utf8'), 'previous manifest');
    await writeFile(path, `sample:${name}`);
  }
});
