// Cursor 3.34.8 Agent Host. Execute the shipped queued-message method with in-memory dependencies.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createHash } from 'node:crypto';

const source = fs.readFileSync('/Applications/Cursor.app/Contents/Resources/app/extensions/cursor-agent-host/dist/9972.js', 'utf8');
assert.equal(createHash('sha256').update(source).digest('hex'),
  '5407daeec865846a5b4b63194093071b2b23ee68023e03663b01a9747593dd5c');

const start = source.indexOf('async consumeQueuedUserMessagesAndMaybeCreateNewTurns(e,t,n,o,r)');
const end = source.indexOf('async shouldInjectCliReflectGeneralFollowUp(', start);
const method = source.slice(start, end);
assert.equal(createHash('sha256').update(method).digest('hex'),
  'dfe5f54c4fb9f249d6bfec40ecd6c7550d4965f8bc81c832344aaef670e4dce0');
const copy = item => ({ ...item });
const noop = () => {};
const Queue = vm.runInNewContext('(class { ' + method + ' })', {
  St: { Pj2: copy, S$T: copy }, YA: { RO: copy }, S: { P$: {} }, oK: { info: noop },
  fL: noop, ZZ: noop, Kj: { P: { userMessageAppended: copy } },
});

async function check(items, expected) {
  const handler = new Queue();
  const pending = items.map(([messageId, claimed]) => ({
    claimed, action: { case: 'userMessageAction', value: { userMessage: { messageId }, requestContext: {} } },
  }));
  const created = [], published = [], checkpoints = [];
  const turn = message => ({ userMessage: { get: async () => message } });
  const track = message => [message.messageId, message.turnSteer];
  handler.conversationActionReceiver = {
    peek: async () => pending[0], pop: async () => pending.shift(),
    peekIsClaimedInjection: () => pending[0].claimed,
  };
  handler.interactionListener = { sendUpdate: async (_, message) => published.push(track(message)) };
  handler.config = { immediatelyUpdateStateOnNewTurn: true };
  handler.mergeRequestContextTools = tools => tools;
  const state = {
    getPrivacyMode: noop, applyTurnThreadId: noop, resolveTurnMode: noop, setMode: noop,
    createAgentTurn: async (_, message) => { created.push(track(message)); return turn(message); },
    computeNewStructure: async () => created.length,
  };
  const result = await handler.consumeQueuedUserMessagesAndMaybeCreateNewTurns(
    {}, state, turn({ messageId: 'start' }), [], (_, n) => checkpoints.push(n),
  );
  assert.deepEqual(created, expected);
  assert.deepEqual(published, expected);
  assert.deepEqual(checkpoints, expected.map((_, i) => i + 1));
  assert.equal(result.hasQueuedMessages, expected.length > 0);
}
await check([['start', false]], []);
await check([['one', false]], [['one', undefined]]);
await check([['injected', true]], [['injected', true]]);
await check([['one', false], ['one', false], ['two', true], ['three', false]],
  [['one', undefined], ['two', true], ['three', undefined]]);
await check([['same', true], ['same', false]], [['same', true]]);
await check([['same', false], ['same', true]], [['same', undefined]]);
console.log('6 queued-turn checks passed');
