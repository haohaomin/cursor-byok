// Cursor Desktop 3.34.8. Run the shipped method and its newline helper in an isolated VM.
import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

const source = fs.readFileSync('/Applications/Cursor.app/Contents/Resources/app/out/vs/workbench/workbench.desktop.main.js', 'utf8');
const sha = s => createHash('sha256').update(s).digest('hex');
assert.equal(sha(source), '73c61cde5a858c14234c845a94199acc72ebede1e5049de089a09918513106d9');
function extract(first, next, digest) {
  const start = source.indexOf(first);
  const end = source.indexOf(next, start);
  assert(start >= 0 && end > start);
  const code = source.slice(start, end);
  assert.equal(sha(code), digest);
  return code;
}
const method = extract('async getResources_AllAgentChangesFromConversationState(',
  'async getResources_AllAgentChangesFromWorktreeGitDiff(',
  '9a7f59c4cf2fdc059ff0f49be6b072c84c6af75130f28e4b5e4ad850130f3195');
const helper = extract('function FVe(', 'function uAs(',
  '5a832af84f2d163555c76e33c788031e82cc5b1086ec7ae62a503824cd4ad42d');
const uri = path => ({ path, toString: () => 'file://' + path, with: change => ({ path, ...change }) });
const context = vm.createContext({
  TextDecoder, DOMException, Cl: () => ({}), WU: x => x, M0: x => x,
  uL: () => false, gDt: () => false, Mke: () => false,
  af: class { queue(fn) { return fn(); } }, MAg: 4,
  Nf: { create: () => ({ elapsed: () => 0 }) }, gF: setImmediate,
  ak: { generateScheme: () => 'probe-content' },
  pB: class { constructor(options) { Object.assign(this, options); } },
});
const Review = vm.runInContext(helper + '\n(class { ' + method + ' })', context);
async function inspect(name, before, after, disk, expected) {
  const blobs = new Map();
  function store(text) {
    if (text === undefined) return undefined;
    const key = sha(text);
    blobs.set(key, Buffer.from(text));
    return key;
  }
  const fileStatesV2 = { '/isolated/history.txt': { initialContent: store(before), content: store(after) } };
  const review = new Review();
  Object.assign(review, {
    createAllAgentChangesBlobReader: () => ({ getBlob: async (_ctx, key) => blobs.get(key) }),
    composerDataService: { getHandleIfLoaded: () => ({}), getComposerData: () => ({ conversationState: { fileStatesV2 } }) },
    pathService: { userHome: () => uri('/home/probe'), fileURI: async value => uri(value) },
    environmentService: {}, workspaceContextService: {},
    composerUtilsService: { getFileContents: async () => disk ?? null },
    fileService: { exists: async () => disk !== undefined },
  });
  const { resources } = await review.getResources_AllAgentChangesFromConversationState({ composerId: 'probe' });
  assert.equal(resources.length, expected ? 1 : 0, name);
  if (expected) {
    assert.equal(resources[0].status, expected, name);
    assert.equal(resources[0].originalContents, before);
    assert.equal(resources[0].modifiedContents, disk ?? after);
  }
  console.log(name, expected ?? 'hidden');
}
if (process.argv.includes('--stdin')) {
  const { name, before, after, disk, expected } = JSON.parse(fs.readFileSync(0, 'utf8'));
  await inspect(name, before, after, disk, expected);
  await inspect(name + ' restored', before, after, before);
} else {
  for (const [name, before, after, expected] of [
    ['mixed EOL', 'first\n第二行\nthird\n', 'first\r\n第二行\rthird\r\n'],
    ['edit', 'same\r\nold\r\n', 'same\nnew\n', 'modified'],
    ['final newline added', 'a', 'a\r\n', 'modified'],
    ['final newline removed', 'a\r', 'a', 'modified'],
    ['trailing space', 'a\r\n', 'a \n', 'modified'],
    ['empty added', undefined, '', 'added'],
    ['empty deleted', '', undefined, 'deleted'],
  ]) await inspect(name, before, after, after, expected);
  await inspect('restored', 'old\r\n', 'new\n', 'old\r\n');
}
