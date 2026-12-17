// Current shipped consumer, extracted unchanged; only dependencies are simulated.
import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
const bundle = '/Applications/Cursor.app/Contents/Resources/app/out/vs/workbench/workbench.desktop.main.js';
const source = fs.readFileSync(bundle, 'utf8');
const digest = createHash('sha256').update(source).digest('hex');
assert.equal(digest, 'a19a1f5bec005619293fd0d5eccc3539fb7e8dd0a0532b0dc24ff59cab85c962');
const start = source.indexOf('async getResources_AllAgentChangesFromConversationState(');
const end = source.indexOf('async getResources_AllAgentChangesFromWorktreeGitDiff(', start);
assert(start >= 0 && end > start);
const method = source.slice(start, end);
const uri = value => ({ path: value, toString: () => `file://${value}`, with: change => ({ path: value, ...change }) });
const context = vm.createContext({
  TextDecoder, DOMException, Ll: () => ({}), x9: x => x, Iw: x => x,
  bO: () => false, RPt: () => false, y1e: () => false, RVe: x => x.replaceAll('\r\n', '\n'),
  _f: class { queue(fn) { return fn(); } }, Wfg: 4,
  Zg: { create: () => ({ elapsed: () => 0 }) }, p8: setImmediate,
  c1: { generateScheme: () => 'probe-content' },
  s7: class { constructor(options) { Object.assign(this, options); } },
});
const Review = vm.runInContext(`(class { ${method} })`, context);
async function inspect(fileStatesV2, disk) {
  const blobs = new Map([['before', Buffer.from('old\n')], ['after', Buffer.from('new\n')]]);
  const review = new Review();
  Object.assign(review, {
    createAllAgentChangesBlobReader: () => ({ getBlob: async (_ctx, key) => blobs.get(key) }),
    composerDataService: { getHandleIfLoaded: () => ({}), getComposerData: () => ({ conversationState: { fileStatesV2 } }) },
    pathService: { userHome: () => uri('/home/probe'), fileURI: async value => uri(value) },
    environmentService: {}, workspaceContextService: {},
    composerUtilsService: { getFileContents: async () => disk ?? null },
    fileService: { exists: async () => disk !== undefined },
  });
  return (await review.getResources_AllAgentChangesFromConversationState({ composerId: 'probe' })).resources;
}
const results = [];
for (const [name, state, disk, expected] of [
  ['empty checkpoint hides modified file', {}, 'new\n', undefined],
  ['tracked modification', { initialContent: 'before', content: 'after' }, 'new\n', 'modified'],
  ['new file', { content: 'after' }, 'new\n', 'added'],
  ['deleted file', { initialContent: 'before' }, undefined, 'deleted'],
  ['reverted file disappears', { initialContent: 'before', content: 'after' }, 'old\n', undefined],
]) {
  const states = name.startsWith('empty') ? {} : { '/isolated/history.txt': state };
  const resources = await inspect(states, disk);
  assert.equal(resources.length, expected ? 1 : 0);
  if (expected) assert.equal(resources[0].status, expected);
  results.push({ name, resources: resources.length, status: resources[0]?.status });
}
console.log(JSON.stringify({ bundleSha256: digest, methodSha256: createHash('sha256').update(method).digest('hex'), scope: 'unmodified method in VM with simulated services; no UI or application state changes', results }, null, 2));
