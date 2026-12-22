import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { prepareAutoRelease, versionFiles } from './prepare-auto-release.mjs';

function fixture(t, files = {}) {
  const root = mkdtempSync(join(tmpdir(), 'cursor-byok-release-paths-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cwd = join(root, 'repo');
  mkdirSync(cwd);
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const write = (path, data) => {
    const output = join(cwd, path);
    mkdirSync(dirname(output), { recursive: true });
    writeFileSync(output, data);
  };
  const commit = message => { git('add', '.'); git('commit', '-m', message); return git('rev-parse', 'HEAD'); };
  git('init', '-b', 'main');
  git('config', 'user.name', 'Local test');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'commit.gpgsign', 'false');
  git('config', 'tag.gpgsign', 'false');
  git('config', 'core.quotePath', 'true');
  git('config', 'diff.renames', 'true');
  const version = '1.2.65';
  const [pkg, lock, app, cargo, cargoLock] = versionFiles;
  write(pkg, JSON.stringify({ version }));
  write(lock, JSON.stringify({ version, packages: { '': { version } } }));
  write(app, JSON.stringify({ version }));
  write(cargo, '[package]\nname = "cursor-byok-desktop"\nversion = "' + version + '"\n');
  write(cargoLock, '[[package]]\nname = "cursor-byok-desktop"\nversion = "' + version + '"\n');
  for (const [path, value] of Object.entries(files)) write(path, value);
  commit('baseline');
  git('tag', 'v' + version);
  const remote = join(root, 'remote.git');
  git('init', '--bare', '-b', 'main', remote);
  git('remote', 'add', 'origin', remote);
  const run = expectedSha => {
    git('push', 'origin', 'main', '--tags');
    return prepareAutoRelease({ cwd, expectedSha, runId: '80001' });
  };
  return { cwd, git, write, commit, run };
}

function assertNoRelease(f, head) {
  assert.equal(f.run(head).should_publish, 'false');
  assert.equal(f.git('ls-remote', 'origin', 'refs/heads/main').split(/\s/)[0], head);
  assert.equal(f.git('ls-remote', 'origin', 'refs/tags/v1.2.66'), '');
}

test('quoted non-ASCII documentation paths do not create an automatic release', t => {
  const f = fixture(t);
  f.write('docs/maintenance.md', 'ASCII documentation');
  f.write('docs/维护说明.md', 'Chinese documentation');
  f.write('docs/English notes #1.md', 'documentation with spaces and punctuation');
  assertNoRelease(f, f.commit('documentation only'));
});

test('whitespace inside a documentation filename cannot create a false application path', t => {
  if (process.platform === 'win32') return t.skip('the fixture filenames require POSIX filename rules');
  const f = fixture(t);
  f.write('docs/line\nserver.txt', 'newline remains inside the docs path');
  f.write('docs/tab\tquoted".md', 'tab and quote remain inside the docs path');
  assertNoRelease(f, f.commit('documentation only'));
});

test('Unicode application paths and root paths beginning with whitespace still trigger a release', t => {
  for (const path of ['server/分支/配置.txt', ' docs/not-a-docs-directory.md']) {
    const f = fixture(t);
    f.write(path, 'app or build change');
    const result = f.run(f.commit('build input'));
    assert.equal(result.should_publish, 'true', path);
    assert.equal(result.version, '1.2.66');
  }
});

test('only moving within docs skips a release, not moving an application file out of its directory', t => {
  const docs = fixture(t, { 'docs/before.md': 'same text' });
  docs.git('mv', 'docs/before.md', 'docs/之后.md');
  assertNoRelease(docs, docs.commit('reorganize docs'));

  const app = fixture(t, { 'server/input.txt': 'same text' });
  mkdirSync(join(app.cwd, 'docs'));
  app.git('mv', 'server/input.txt', 'docs/归档.md');
  assert.equal(app.run(app.commit('remove app input')).should_publish, 'true');
});
