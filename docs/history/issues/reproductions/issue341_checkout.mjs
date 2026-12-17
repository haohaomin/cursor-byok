// Cursor 3.34.8 local renderer checkout. Only in-memory models are editable.
// Input comes from issue296_recovery.py after a real server restart.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync('/Applications/Cursor.app/Contents/Resources/app/out/vs/workbench/workbench.desktop.main.js', 'utf8');
const sha = text => createHash('sha256').update(text).digest('hex');
assert.equal(sha(source), '73c61cde5a858c14234c845a94199acc72ebede1e5049de089a09918513106d9');
function part(first, next) {
  const start = source.indexOf(first);
  const end = source.indexOf(next, start);
  assert(start >= 0 && end > start);
  return source.slice(start, end);
}
const uri = { path: '/probe/history.txt', scheme: 'file', toString: () => 'file:///probe/history.txt' };
const key = uri.toString();
const lines = text => text.split(/\r?\n/);
const context = vm.createContext({
  te: { parse(value) { assert.equal(value, key); return uri; } },
  xe: { vscodeNotebookCell: 'vscodeNotebookCell' }, Vn: { TOOL_FORMER: 'tool' },
  af: class { queue(fn) { return fn(); } dispose() {} }, LRi: 4, ng: lines,
  eOe: () => false, kLe: 'checkout', setTimeout: fn => fn(),
  eli: async () => {}, KF: () => undefined,
  YDt: class extends Error { constructor({ failures }) { super('checkout error'); this.failures = failures; } },
});
const Checkout = vm.runInContext('(class { ' +
  part('async validateCheckpointContent(', 'async getFileContentsGivenCheckpoint(') +
  part('async createCheckoutCallback(e,t,i,n){', 'async checkoutToCheckpoint(') + ' })', context);
const Diff = vm.runInContext('(class { ' +
  part('applyDiffToLines(e,t){', 'async registerNewCodeBlock(') + ' })', context);

const sample = JSON.parse(fs.readFileSync(0, 'utf8'));
assert.equal(sample.disk, sample.after);
assert.notEqual(sample.disk, sample.before);
const before = lines(sample.before);
async function run({ registered = true, checkpoint = true, intermediate = false,
                     rejectSave = false, target = before, choice = 'continue' }) {
  const previous = { bubbleId: 'previous', checkpointId: checkpoint ? 'base' : undefined };
  const headers = [previous, { bubbleId: 'middle', checkpointId: 'mid' }, { bubbleId: 'current' }];
  const data = {
    composerId: 'probe', isNAL: true, currentBubbleId: 'current',
    fullConversationHeadersOnly: headers, conversationMap: { previous },
    originalFileStates: registered ? { [key]: { content: sample.before } } : {},
    conversationState: { fileStatesV2: { [uri.path]: {
      initialContent: sha(sample.before), content: sha(sample.after),
    } } },
  };
  const handle = { data };
  const change = target === before ? [] : [{
    original: { startLineNumber: 1, endLineNumberExclusive: before.length + 1 }, modified: target,
  }];
  const file = { uri, isNewlyCreated: false, originalModelDiffWrtV0: change };
  let disk = sample.disk, model = disk, saved = 0, prompts = 0, reverted = 0;
  const diffs = new Diff();
  const service = new Checkout();
  Object.assign(service, {
    _daemonCheckpoints: { resolveDispositionForOperation: () => ({ disposition: 'not-daemon' }) },
    _composerDataService: {
      getComposerData: () => data, loadConversationFromBubble() {},
      getLoadedConversation: () => headers, getComposerCapability: () => undefined,
      getOrLoadOfsContent: (_id, path) => data.originalFileStates[path]?.content,
      updateComposerData: (_handle, patch) => Object.assign(data, patch),
    },
    _composerCheckpointStorageService: {
      retrieveCheckpoint: (_id, ref) => ({
        files: ref === (intermediate ? 'mid' : 'base') ? [file] : [],
        activeInlineDiffs: [], nonExistentFiles: [], newlyCreatedFolders: [],
        inlineDiffNewlyCreatedResources: { files: [], folders: [] },
      }),
    },
    _composerCodeBlockService: Object.assign(diffs, {
      getCodeBlockV0ModelLines: () => before,
      getCodeBlockLinesByDiff: (_handle, _uri, diff) => diffs.applyDiffToLines(before, diff),
    }),
    getCurrentFilesContent: () => new Map([[key, lines(disk)]]),
    _composerFileService: {
      exists: () => true, createNewFileAndMaybeFolder() {},
      saveFile() { if (rejectSave) return false; disk = model; saved++; return true; },
      revertFile() { model = disk; reverted++; },
    },
    composerTextModelService: { createModelReference: () => ({
      dispose() {}, object: { textEditorModel: {
        getLinesContent: () => lines(model), setValue: value => { model = value; },
      } },
    }) },
    _inlineDiffService: { inlineDiffs: { nonReactive: () => [] } },
    _composerLogService: { info() {}, error(...args) { if (!rejectSave) assert.fail(String(args)); } },
    _commandService: { executeCommand() {} }, _analyticsService: { trackEvent() {} },
    _prettyDialogService: { openDialog() { prompts++; return choice; } },
    _composerViewsService: { getPrevEditingBubbleInputDelegate: () => ({ focus() {} }) },
  });
  const action = await service.createCheckoutCallback(handle, 'previous');
  if (action && rejectSave) {
    await assert.rejects(action, error => error.failures?.[0]?.cause.message === 'The file could not be saved');
  } else if (action) {
    await action();
  }
  assert.equal(model, disk);
  return [disk, saved, prompts, reverted, data.currentBubbleId];
}
assert.deepEqual(await run({}), [before.join('\n'), 1, 1, 0, 'previous']);
assert.deepEqual(await run({ intermediate: true }), [before.join('\n'), 1, 1, 0, 'previous']);
let restored;
if (sample.prior !== undefined) {
  const result = await run({ target: lines(sample.prior) });
  assert.deepEqual(result, [sample.prior, 1, 1, 0, 'previous']);
  restored = result[0];
}
for (const args of [{ registered: false }, { checkpoint: false }]) {
  assert.deepEqual(await run(args), [sample.disk, 0, 0, 0, 'previous']);
}
assert.deepEqual(await run({ choice: 'cancel' }), [sample.disk, 0, 1, 0, 'current']);
assert.deepEqual(await run({ rejectSave: true }), [sample.disk, 0, 1, 1, 'previous']);
console.error('renderer restore', sample.name, sample.prior === undefined ? 6 : 7, 'checks passed');
console.log(JSON.stringify({ restored }));
