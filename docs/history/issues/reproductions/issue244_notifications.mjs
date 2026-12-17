// Cursor 3.34.8 Agent Host. Execute the shipped follow-up handler with in-memory dependencies.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createHash } from 'node:crypto';

const source = fs.readFileSync('/Applications/Cursor.app/Contents/Resources/app/extensions/cursor-agent-host/dist/9972.js', 'utf8');
assert.equal(createHash('sha256').update(source).digest('hex'),
  '5407daeec865846a5b4b63194093071b2b23ee68023e03663b01a9747593dd5c');
const code = {};
for (const [key, left, right] of [
  ['id', 'function ID(e){const t=e?.trim();', 'function ED(e)'],
  ['key', 'function AD(e){if(e.kind===Rs.aZc.SUBAGENT', 'function xD(e,t)'],
  ['batch', 'function MQ(e,t){const n=t.consolidatedWake', 'function PQ(e)'],
  ['metadata', 'function WQ(e){const t=function(e){const t=e.map', 'function HQ(e)'],
  ['thread', 'function zQ(e){let t;for(const n of e){const e=n.threadId', 'class GQ extends IJ'],
  ['handler', 'async prepareFollowupTurn(e,t,n,o,s,a){const i=(0,St.gDy)', 'async handle(e,t,n,o,r,s)'],
]) {
  const start = source.indexOf(left);
  const end = source.indexOf(right, start);
  assert(start >= 0 && end > start && end - start < 12000);
  code[key] = source.slice(start, end);
}
const id = value => value;
const noop = () => {};
const context = {
  St: { gDy: id, btc: id }, S: { P$: {}, hr: id }, YA: { RO: id },
  Rs: { aZc: { SUBAGENT: 2 }, xyI: { AGENT: 1 }, c_h: { BACKGROUND_TASK_COMPLETION: 1 },
    RGk: class { constructor(data) { Object.assign(this, data); } } },
  Ft: { U6: { TASK_PROGRESS: 2, WORKER_MESSAGE: 4, TASK_FINISHED: 1 } },
  BQ: noop, jQ: noop, DQ: () => ({}), HQ: noop, NQ: task => task.reason === 2, Yj: noop,
  ax: async ({ maybeRequestContext }) => ({ requestContext: maybeRequestContext }),
  Hj: noop, rQ: noop, qa: { IDE: 'ide' }, bm: () => ({ isRootProject: false }), Nj: class {},
  pc: () => false, eQ: () => 'ack', xQ: task => task.detail, sQ: ([task]) => task.detail,
  RQ: (_, task) => task.taskId, PQ: entry => entry.body, rk: () => ({}), dF: noop,
  mc: { xv: class {} }, fL: noop, r: { L: { userMessageAppended: id } }, XJ: id,
};
const Handler = vm.runInNewContext(
  [code.id, code.key, code.batch, code.metadata, code.thread, '(class { ' + code.handler + ' })'].join('\n'),
  context,
);
const a = { kind: 2, reason: 1, taskId: 'A', threadId: ' alpha ', title: ' A title ', toolCallId: ' tool-A ', detail: 'one' };
const b = { kind: 2, reason: 6, taskId: 'B', threadId: ' beta ', title: 'B title', detail: 'two' };
const hidden = { ...a, recordOnly: true };
const progress = { ...a, reason: 2 };
for (const root of [false, true]) {
  for (const [tasks, expected] of [
    [[a, b, hidden, progress], 'ready'],
    [[b, progress, a], 'ready'],
    [[hidden], 'record_only'],
    [[progress], 'skip'],
  ]) {
    const sent = [], created = [], recorded = [], prompts = [];
    const handler = Object.assign(new Handler(), {
      config: { agentType: 'ide', toolsGenerator: () => ({ getTool: noop }) },
      mergeRequestContextTools: (_, tools) => tools,
      interactionListener: { sendUpdate: (_, user) => sent.push(user) },
    });
    const state = {
      isRootProjectConversation: root, turns: [], ensureSubagentStatesLoaded: noop,
      recordSubagentRunCompletion: task => recorded.push(task), settleVoiceCallTimeTask: noop,
      computeNewStructure: noop, getBlobStore: noop, resolveStepMode: id, promptTimestampTimeZone: noop,
      noteSendToCallToolName: noop, getPrivacyMode: noop,
      createBackgroundTaskCompletionTurn(_, user) { created.push(user); return { turn: user }; },
    };
    const request = { completions: tasks, systemReminder: '  Batch reminder  ', requestContext: { tools: ['lookup'] } };
    const result = await handler.prepareFollowupTurn({}, request, { appendMessages: list => prompts.push(...list) }, state, []);
    assert.equal(result.kind, expected);
    assert.deepEqual(recorded, tasks);
    assert.deepEqual(sent, created);
    assert.equal(prompts.length, sent.length);
    if (expected === 'ready') {
      const visible = tasks.filter(t => !t.recordOnly && t.reason !== 2);
      assert.equal(result.latestTurn, sent.at(-1));
      assert.deepEqual(result.mergedMcpTools, ['lookup']);
      assert.deepEqual(sent.map(u => u.threadId), visible.map(t => t.threadId.trim()));
      assert.deepEqual(sent.map(u => u.simulatedMessageMetadata.toolCallId), visible.map(t => t.toolCallId?.trim()));
      assert.deepEqual(sent.map(u => u.simulatedMessageMetadata.taskId), visible.map(t => t.taskId));
      assert.deepEqual(sent.map(u => u.subagentSystemReminder), [undefined, 'Batch reminder']);
    } else {
      assert.equal(sent.length, 0);
    }
    console.log(root ? 'root' : 'ordinary', result.kind, sent.map(u => u.threadId));
  }
}

// Only exercise the two state functions. Protobuf construction and cloning are stubs.
const start = source.indexOf('function ID(e){const t=e?.trim();');
const end = source.indexOf('function RD(e){return"kickoff"', start);
assert(start >= 0 && end > start && end - start < 4500);
const { MD: apply, OD: preserve } = vm.runInNewContext(
  source.slice(start, end) + '({ MD, OD })',
  {
    Rs: {
      aZc: { SUBAGENT: 2 },
      lq6: { UNSPECIFIED: 0, RUNNING: 1, BACKGROUNDED: 2, SUCCESS: 3, ERROR: 4, ABORTED: 5 },
      uHL: { UNSPECIFIED: 0, SUCCESS: 1, ERROR: 2, ABORTED: 3 },
      ayE: class { constructor(data) { Object.assign(this, data); } clone() { return { ...this }; } },
    },
    Ft: { dU: { UNSPECIFIED: 0 }, U6: { UNSPECIFIED: 0, TASK_PROGRESS: 2, WORKER_MESSAGE: 4 } },
  },
);
const completion = { kind: 2, taskId: 'worker', toolCallId: 'call', status: 1, reason: 1, completedAtMs: 300n };
const existingRun = apply({ completion });
const change = fields => apply({ existingRun, completion: { ...completion, status: 2, ...fields } });
assert.equal(existingRun.status, 3);
assert.equal(change({ completedAtMs: 299n }), undefined);
const corrected = change({ detail: 'corrected' });
assert.equal(corrected.status, 4);
assert.equal(change({ completedAtMs: 301n }).completedTimestampMs, 301n);
const attention = change({ completedAtMs: undefined, status: 0, reason: 5, detail: 'waiting' });
assert.equal(attention.status, 3);
assert.equal(attention.detail, 'waiting');
assert.equal(attention.completedTimestampMs, 300n);
const state = call => ({ subagentRunsByParentToolCallId: { call } });
for (const [time, expected] of [[299n, 4], [300n, 3], [301n, 3]]) {
  const replacement = state({ ...existingRun, completedTimestampMs: time });
  preserve({ persisted: state(corrected), replacement });
  assert.equal(replacement.subagentRunsByParentToolCallId.call.status, expected);
}
console.log('Agent Host: 4 notification cases, 3 replacement cases matched');
