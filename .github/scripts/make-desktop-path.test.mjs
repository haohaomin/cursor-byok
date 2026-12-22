import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { realpathSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

function checkout(t) {
  const root = mkdtempSync(join(tmpdir(), 'make-desktop-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cwd = join(realpathSync(root), 'project with spaces');
  mkdirSync(join(cwd, '.tauri'), { recursive: true });
  copyFileSync(new URL('../../Makefile', import.meta.url), join(cwd, 'Makefile'));
  const key = join(cwd, '.tauri', 'cursor-byok.local.key');
  return { cwd, key };
}

test('build-desktop reuses the existing local key in a checkout with spaces', { skip: process.platform === 'win32' }, t => {
  const { cwd, key } = checkout(t);
  writeFileSync(key, 'fixture');
  // Exercise make and its recipe, stopping at the real package-builder boundary.
  const bin = join(cwd, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'npm'), [
    '#!/bin/sh', 'set -eu',
    '[ "$*" = "--prefix apps/desktop run tauri:build" ]',
    '[ "$TAURI_SIGNING_PRIVATE_KEY" = "$EXPECTED_KEY" ]',
    '[ "$(cat "$TAURI_SIGNING_PRIVATE_KEY")" = fixture ]',
  ].join('\n') + '\n', { mode: 0o755 });
  execFileSync('make', ['--no-print-directory', 'OS=Unix', 'build-desktop'], {
    cwd, env: { ...process.env, PATH: bin + ':' + process.env.PATH, EXPECTED_KEY: key },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
});

test('Windows recipe generates only missing keys and passes the full path to the bundler', { skip: process.platform === 'win32' }, t => {
  const { cwd, key } = checkout(t);
  const plan = () => execFileSync('make', ['--no-print-directory', '-n', 'OS=Windows_NT', 'build-desktop'], {
    cwd, encoding: 'utf8',
  });
  assert.equal(plan().match(/signer generate/g)?.length, 1);
  writeFileSync(key, 'fixture');
  const warm = plan();
  assert.doesNotMatch(warm, /signer generate/);
  assert.ok(warm.includes('".tauri/cursor-byok.local.key"'));
  // PowerShell is unnecessary for a warm build. Exercise the actual Node wrapper
  // with a stub CLI that checks its argv, cwd and the path handed to the signer.
  const cli = join(cwd, 'apps', 'desktop', 'node_modules', '@tauri-apps', 'cli');
  mkdirSync(cli, { recursive: true });
  writeFileSync(join(cli, 'tauri.js'), [
    "const assert = require('node:assert/strict');",
    "assert.deepEqual(process.argv.slice(2), ['build', '--bundles', 'nsis']);",
    "assert.equal(process.env.TAURI_SIGNING_PRIVATE_KEY, process.env.EXPECTED_KEY);",
    "assert.equal(process.cwd(), require('node:path').join(process.env.EXPECTED_ROOT, 'apps', 'desktop'));",
  ].join('\n'));
  execFileSync('make', ['--no-print-directory', 'OS=Windows_NT', 'build-desktop'], {
    cwd, env: { ...process.env, EXPECTED_KEY: key, EXPECTED_ROOT: cwd },
  });
});
