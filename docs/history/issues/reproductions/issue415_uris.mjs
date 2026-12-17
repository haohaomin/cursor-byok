// Cursor 3.34.8 Desktop Customize. Capture editor calls without opening files or connecting to SSH.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path/posix';
import vm from 'node:vm';
import { createHash } from 'node:crypto';

const source = fs.readFileSync('/Applications/Cursor.app/Contents/Resources/app/out/vs/workbench/workbench.desktop.main.js', 'utf8');
assert.equal(createHash('sha256').update(source).digest('hex'),
  '73c61cde5a858c14234c845a94199acc72ebede1e5049de089a09918513106d9');
const code = {};
for (const [name, left, right] of [
  ['paths', 'function oVr(e){', 'function mad(e,t){'],
  ['map', 'mapRuleToDescriptor(e,t){', 'mapTeamRuleToDescriptor(e){'],
  ['find', 'findDescriptor(e,t){', 'optimisticallyRemoveDescriptor(e,t,i){'],
  ['open', 'async openPrimitiveDescriptor(e,t){', 'async deletePrimitiveDescriptor(e,t){'],
  ['uri', 'async openUri(e){if(this.workbenchEnvironmentService.isGlass)', '};lVr=F('],
]) {
  const start = source.indexOf(left);
  const end = source.indexOf(right, start);
  assert(start >= 0 && end > start && end - start < 12000);
  code[name] = source.slice(start, end);
}

// Only POSIX paths are covered. Supply the URI operations and record both editor dispatches.
function uri(scheme, authority, value) {
  return {
    scheme, authority, path: value, fsPath: value,
    with(change) { return uri(change.scheme ?? scheme, change.authority ?? authority, change.path ?? value); },
    toJSON: () => ({ scheme, authority, path: value }),
  };
}
const te = {
  file: value => uri('file', '', value),
  joinPath: (root, ...parts) => root.with({ path: path.join(root.path, ...parts) }),
};
const Descriptor = vm.runInNewContext(
  code.paths + '\n(class { ' + [code.map, code.find, code.open, code.uri].join('\n') + ' })',
  { te, xe: { file: 'file' }, qll: rule => rule.name, euh: () => false },
);
const remote = (host, root) => uri('vscode-remote', 'ssh-remote+' + host, root);
const a = remote('a', '/work/a');
const b = remote('b', '/work/b');
const local = te.file('/work/local');
const user = '/Users/demo/.cursor/skills/demo/SKILL.md';
const other = '/home/demo/.cursor/skills/demo/SKILL.md';
for (const isGlass of [false, true]) {
  for (const [name, roots, fullPath, label, target] of [
    ['no root', [], user, 'User', te.file(user)],
    ['local user', [local], user, 'User', te.file(user)],
    ['local project', [local], '/work/local/.cursor/skills/demo/SKILL.md', 'Project', local],
    ['outside remote root', [a], user, 'User', a],
    ['remote home', [a], other, 'User', a],
    ['remote project', [a], '/work/a/.cursor/skills/demo/SKILL.md', 'Project', a],
    ['second matching root', [a, b], '/work/b/.cursor/skills/demo/SKILL.md', 'Project', b],
    ['outside both roots', [b, a], user, 'User', b],
    ['missing path', [a], '', 'User', undefined],
  ]) {
    const calls = [];
    const service = Object.assign(new Descriptor(), {
      workspaceContextService: { getWorkspace: () => ({ folders: roots.map(uri => ({ uri })) }) },
      workbenchEnvironmentService: { isGlass },
      editorService: {
        openEditor({ resource, options }) {
          assert.equal(isGlass, false);
          assert.equal(options.pinned, true);
          calls.push(resource.toJSON());
        },
      },
      commandService: {
        executeCommand(command, { uri }) {
          assert.equal(isGlass, true);
          assert.equal(command, 'glass.openFileInStableTab');
          calls.push(uri);
        },
      },
    });
    const item = service.mapRuleToDescriptor({
      name: 'demo', filename: 'SKILL.md', description: 'demo skill', fullPath,
    }, 'skill');
    assert.equal(item.sourceLabel, label);
    assert.equal(item.filePath, fullPath);
    item.id = 'demo';
    service.descriptorsByKind = { skill: [item] };
    await service.openPrimitiveDescriptor(item.id, 'skill');
    assert.deepEqual(calls, target ? [{ scheme: target.scheme, authority: target.authority, path: fullPath }] : []);
    console.log(isGlass ? 'Glass branch' : 'Desktop', name, label, JSON.stringify(calls));
  }
}
