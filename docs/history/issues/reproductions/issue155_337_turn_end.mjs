// Cursor 3.34.8 desktop. Only the audited queue, summary and completion methods run. No application startup.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { recheckLoadedComposers } from "./issue155_recheck.mjs";

const file = process.argv[2] || "/Applications/Cursor.app/Contents/Resources/app/out/vs/workbench/workbench.desktop.main.js";
const source = readFileSync(file, "utf8");
assert.equal(createHash("sha256").update(source).digest("hex"),
  "73c61cde5a858c14234c845a94199acc72ebede1e5049de089a09918513106d9");
function slice(start, end) {
  const a = source.indexOf(start);
  const b = source.indexOf(end, a);
  assert(a > 0 && b > a && b - a < 5500);
  return source.slice(a, b);
}
class Plain {
  constructor(data) { if (data && typeof data === "object") Object.assign(this, data); }
}
const ctx = vm.createContext({
  vUt: () => false, Txg() {}, BMg: () => "", Cl: () => ({}), Fcd: () => false,
  q0: Plain, eS: Plain, Uhi: Plain, qp: Plain, MU: Plain, Moe: Plain, bEe: Plain,
  acr: () => false, li: () => "local-run", gvi: () => [], FAi: () => ({}), Ey() {}, tS: Error,
  a0: () => false, Vn: { SUMMARIZATION: "summary", QUEUING: "queue" },
});
vm.runInContext([
  "globalThis.Owner = class {",
  slice("async _maybeDispatchBackgroundCompletions(", "async _runGoalContinuationAction("),
  slice("_hasLiveTurn(e){", "async runSubscriptionNotificationAction("),
  slice("_dispatchPendingCompletionsOnStatusChange(e){", "_setUpComposerResources("),
  slice("async runIdleHooks(", "cancelIdleHooks(e){"),
  slice("async summarize(e,t){const i=e.composerId,", "_turnRuntimeRecorder(e,t,i){"),
  "}; globalThis.Summary = class {",
  slice("async summarize(e,t){const{composerId:", "createTranscriptBlobStore("),
  "}; globalThis.Command = class {",
  slice("async triggerManualSummarization(e,t){", "notifySummarizationFailure(e){"),
  "}",
].join("\n"), ctx, { timeout: 1000 });

const streams = [];
const turnBindings = {
  Hv: Plain, tse: Plain, Rpe: class extends Error {}, qn: { localMode: false },
  Jk: "host", qC: "view", BA: "context", nc: "log", Gt: "log", g0: "capabilities", J4e: "usage",
  PO: () => ({}), o3a() {}, AbortController, UU: state => state, Qwe: value => value,
  vIt: () => ({ close() {}, async write(event) { streams.push(event); } }),
};
Object.assign(ctx, turnBindings);
vm.runInContext([
  slice("function jpe(", "function SBn("),
  slice("function E5l(", "function pMh("),
  slice("function Iyh(", "function KSl("),
  "globalThis.Adapter = class {",
  slice("handleSummaryCompleted(t,i,n){", "enqueuePostTurnEndedWork(t){"),
  "async event(i) {const d={},l='local';switch(i.message.case){",
  slice('case"userMessageAppended":{const g=', 'case"tokenDelta":break;'),
  slice('case"summaryCompleted":', 'case"stepStarted":'),
  "}}}; globalThis.Manager = class {",
  slice("async submitConversationAction(e){if(!this.acceptsActions)", "async enqueueReplayableConversationAction("),
  slice("markMessageAsProcessed(e){this.unprocessedUserMessages", "async run(e,t){const i=this.clientStream;"),
  "}; globalThis.Runner = class {",
  slice("async processUnprocessedMessages(", "}}});function QFu("),
  "}",
].join("\n"), ctx, { timeout: 1000 });

function adapter(composer, handle, manager, log = [], gate = false, platform = ctx) {
  const services = {
    host: { isCursorAgentHostEnabled: () => false },
    view: { appendQueuedHumanMessage: () => log.push("bubble") },
    context: { buildComposerSelectedContext: async () => ({}) },
    log: { warn: () => log.push("warning") },
    usage: { refetch() {} },
  };
  return Object.assign(new platform.Adapter(), {
    composerDataService: composer, composerDataHandle: handle, conversationActionManager: manager,
    instantiationService: { invokeFunction: fn => fn({ get: key => services[key] }) },
    getLastInFlightBubble: () => ({ capabilityType: "summary", bubbleId: "summary" }),
    settleTurnText() {}, async maybeSurfaceCanvas() {}, isQueuedPromptNewRequestIdEnabled: () => gate,
  });
}
const ended = { message: { case: "turnEnded", value: {} } };

async function simulate(early, keepBubble, platform = ctx, recheck) {
  const data = { status: "completed", isNAL: true, conversationState: { turns: ["one"] },
    modelConfig: { modelName: "fixture" } };
  const handle = { composerId: "local", data };
  let effect, previous, pending = false, sent = 0, queueAttempts = 0, finish;
  const gate = new Promise(resolve => { finish = resolve; });
  const holds = [];
  const composer = {
    getComposerHandleById: async () => handle, getComposerData: () => data,
    getComposerDataIfLoaded: () => data, getHandleIfLoaded: () => handle,
    getIsBlockingUserDecision: () => false, loadedComposers: { getById: () => data },
    getLastBubble: () => ({ capabilityType: "summary", bubbleId: "summary" }),
    getLastHumanBubbleId() {}, getLastAiBubble() {},
    getComposerCapability: () => ({ getQueueItemsReactive: () => [], isDebugReproWaitingAfterTurnEnds: () => false,
      tryDispatchNextQueueItem() { queueAttempts++; } }),
    updateComposerDataSetStore(_handle, update) {
      update((key, value) => { data[key] = value; });
      const next = effect.deps.map(fn => fn());
      if (next.some((v, i) => previous[i] !== v)) {
        previous = next;
        effect.onChange({ deps: next });
      }
    },
  };
  const summary = Object.assign(new platform.Summary(), {
    composerDataService: composer, storageService: {}, assertConversationOnActiveDeployment() {},
    createCheckpointHandler: () => ({}), modelConfigService: { getSelectedModelsForComposer: () => [] },
    convertModelDetailsToCredentials: () => ({}), instantiationService: {},
    stampIdeClientCapabilities: x => x, getStallDetectorTimeoutConfig: () => ({}),
    _createStallCallback() {}, executeTurn: () => gate, async unregisterCheckpointHandler() {},
  });
  const owner = Object.assign(new platform.Owner(), {
    _composerDataService: composer, _agentService: summary, _getResourceAccessorForTurn: async () => ({}),
    _turnRuntimeRecorder() {}, _idleHooks: () => [], cancelIdleHooks() {},
    _composerUtilsService: { getHasPendingQuestionnaireAwaitingInput: () => false },
    _aiService: { streamingAbortControllers: new Map() },
    _isBackgroundCompletionDispatchReleased: () => false, _ownsBackgroundCompletion: () => true,
    _completionDispatchInFlightComposerIds: new Set(), _pendingAwaitTaskIdsByComposerId: new Map(),
    _backgroundCompletionHoldReasons: new Map(), _holdBackgroundCompletions: (_, reason) => holds.push(reason),
    _backgroundWorkService: {
      hasPendingCompletions: () => pending, nack() {}, ack() { pending = false; },
      pull: () => pending ? [{ id: "job", payload: { taskId: "shell" } }] : [],
    },
    _buildBackgroundTaskCompletionAction: x => x,
    async _runBackgroundTaskCompletionAction() { sent++; return "completed"; },
    async _commitPairedCloudChildInboxCursor() {},
    _reactiveStorageService: { onChangeEffectManuallyDisposed(e) {
      effect = e;
      previous = e.deps.map(fn => fn());
    } },
  });
  owner._dispatchPendingCompletionsOnStatusChange(handle.composerId);
  const command = Object.assign(new platform.Command(), {
    _composerDataService: composer, _composerAgentService: owner, _pendingBehindDaemonRecheck() {},
    _refusesSendBehindDaemonTurn: () => false, isLiveTurnBlockingSummarize: () => false,
    _analyticsService: { trackEvent() {} }, acquirePreGenerationSubmission: async () => () => {},
    _abortControllerFactory: { create: () => new AbortController() }, getAbortControllerSamplingRate() {},
  });
  const run = command.triggerManualSummarization(handle);
  await new Promise(setImmediate);
  assert(data.conversationActionManager);
  pending = true;
  await owner._maybeDispatchBackgroundCompletions(handle.composerId);
  assert.equal(holds.at(-1), "live_turn");
  if (early) {
    const listener = adapter(composer, handle, data.conversationActionManager, [], false, platform);
    if (!keepBubble) {
      await listener.event({ message: { case: "summaryCompleted", value: { failed: false } } });
      assert.equal(data.generatingBubbleIds.length, 0);
      await listener.event(ended);
    } else {
      composer.updateComposerDataSetStore(handle, set => set("status", "completed"));
    }
    assert.equal(holds.length, 2);
  }
  finish();
  await run;
  await new Promise(setImmediate);
  assert.equal(data.manualSummarization, undefined);
  assert.equal(data.conversationActionManager, undefined);
  assert.equal(data.chatGenerationUUID, undefined);
  assert.equal(data.status, "completed");
  assert.equal(sent, early ? 0 : 1);
  assert.equal(pending, early);
  assert.equal(queueAttempts, keepBubble ? 1 : 0);
  if (recheck) await recheck(owner, handle, () => [pending, sent]);
  await owner.runIdleHooks(handle.composerId);
  assert.equal(pending, false);
  assert.equal(sent, 1);
}
await simulate(true, false);
await simulate(true, true);
await simulate(false, true);
await recheckLoadedComposers(Plain, { source, context: ctx }, simulate);
console.log("PASS: two pending completion timings reproduced, late status dispatches, idle retry delivers once");

// In the same-turn path, the adapter can remove the row before manager acceptance.
async function followup({ aborted = false, gate = false } = {}) {
  const log = [];
  const rows = [{ id: "row", query: "reply once", extras: {} }];
  const manager = Object.assign(new ctx.Manager(), {
    unprocessedUserMessages: [], abortStarted: aborted, clientStream: ctx.vIt(),
  });
  const handle = { data: { status: "generating" } };
  const composer = {
    getLastHumanBubbleId() {}, getLastAiBubble() {},
    getComposerCapability: () => ({
      getQueueItemsReactive: () => rows, isDebugReproWaitingAfterTurnEnds: () => false,
      isHeldForEditSave: () => false, removeFromQueue(id) {
        assert.equal(id, rows[0].id);
        log.push("remove");
        rows.shift();
      },
    }),
    updateComposerDataSetStore(_, update) { update((key, value) => { handle.data[key] = value; }); },
  };
  await adapter(composer, handle, manager, log, gate).event(ended);
  assert.equal(rows.length, gate ? 1 : 0);
  assert.deepEqual(log, gate ? [] : aborted ? ["remove", "bubble", "warning"] : ["remove", "bubble"]);
  assert.equal(manager.hasUnprocessedMessages(), !gate && !aborted);
  assert.equal(streams.length, 0);
  return manager;
}

await followup({ aborted: true });
await followup({ gate: true });
const manager = await followup();
const attempts = [];
const runner = Object.assign(new ctx.Runner(), {
  async runInternal(_, state, message) {
    attempts.push([state, message.action.value.userMessage.text]);
    if (attempts.length === 1) throw Error("fixture failure");
  },
});
const checkpoint = { getLatestCheckpoint: () => undefined };
const resume = completedAfterTurnEnded => runner.processUnprocessedMessages(
  {}, { completedAfterTurnEnded, startState: "start" }, manager, checkpoint,
  ...Array(10).fill(null), { [Symbol.dispose]() {} },
);
await resume(false);
assert.equal(attempts.length, 0);
assert.equal(manager.hasUnprocessedMessages(), true);
await assert.rejects(resume(true), /fixture failure/);
assert.equal(manager.hasUnprocessedMessages(), true);
const latest = { turns: ["current"] };
checkpoint.getLatestCheckpoint = () => latest;
await resume(true);
assert.deepEqual(attempts, [["start", "reply once"], [latest, "reply once"]]);
assert.equal(manager.hasUnprocessedMessages(), false);
console.log("PASS: aborted, new request and accepted handoffs, checkpoint gating, retry and resume");

vm.runInContext([
  slice("function h4u(", "function p4u("),
  slice("function pUt(", "var g2g="),
  slice("function pkh(", "function vor("),
  "globalThis.Queue = class {",
  slice("applyContextInjectionAck(e,t){", "getSteerItemByMessageId(e){"),
  slice("getSteerItemByMessageId(e){", "markSteerDeliveryConfirmed(e){"),
  slice("async dispatchQueueItemKeepingRowUntilOwned(", "async submitFirstQueueItem("),
  slice("async trySubmitQueuedItem(", "async trySubmitBackgroundMessage("),
  "}",
].join("\n"), ctx, { timeout: 1000 });

const item = { id: "queued", query: "reply once" };
const idle = { composerStatus: "completed", queueItems: [item] };
for (const change of [
  { queueItems: [] }, { composerStatus: "generating" }, { editingQueueItemId: item.id },
  { heldForEditSaveItemIds: new Set([item.id]) }, { debugReproWaitingForUser: true },
  { queueItems: [{ ...item, delivery: { kind: "dispatching", hostLock: true } }] },
]) assert.equal(ctx.Nld({ ...idle, ...change }).shouldDispatch, false);
assert.equal(ctx.Nld(idle).item, item);
const finish = { shouldFinalizeTurn: true, activeGenerationUUID: "turn", turnGenerationUUID: "turn",
  status: "generating", errored: false, isAborted: false };
assert.equal(ctx.pkh(finish), true);
assert.equal(ctx.pkh({ ...finish, activeGenerationUUID: "replacement" }), false);
assert.equal(ctx.pkh({ ...finish, isAborted: true }), false);

for (const mode of ["early-return", "throw-before-render", "throw-after-render", "success"]) {
  const queue = new ctx.Queue();
  const rows = new Map([[item.id, { ...item }]]);
  let options;
  Object.assign(queue, {
    composerId: "local", inFlightDispatchItemIds: new Set(), composerChatService: queue,
    structuredLogService: { warn() {} },
    getQueueItems: () => [...rows.values()],
    setItemDelivery: (id, delivery) => { rows.get(id).delivery = delivery; },
    removeFromQueue: id => rows.delete(id),
    async submitChatMaybeAbortCurrent(id, query, extras) {
      options = { id, query, extras };
      if (mode === "early-return") return;
      if (mode === "throw-before-render") throw Error("before");
      extras._internalOnMessageRendered();
      if (mode === "throw-after-render") throw Error("after");
    },
  });
  const rendered = mode === "throw-after-render" || mode === "success";
  const result = await queue.dispatchQueueItemKeepingRowUntilOwned(item);
  assert.equal(options.id, queue.composerId);
  assert.equal(options.query, item.query);
  assert.equal(options.extras.forceBubbleId, item.id);
  assert.equal(options.extras.isAutoQueuedDispatch, true);
  assert.equal(result, rendered);
  assert.equal(rows.has(item.id), !rendered);
  assert.equal(queue.inFlightDispatchItemIds.size, 0);
  if (!rendered) assert.equal(ctx.Nld({ ...idle, queueItems: queue.getQueueItems() }).shouldDispatch, true);
}
console.log("PASS: seven queue decisions, three finalization cases, four render/submit orderings");

// Ordinary live input is tracked by the action manager, separately from the steering queue.
async function checkReceipts(id, events, expectedRetries, loaded = true) {
  const manager = Object.assign(new ctx.Manager(), {
    unprocessedUserMessages: [], acceptsActions: true, clientStream: ctx.vIt(),
  });
  const userMessage = { messageId: id, text: "reply once" };
  await manager.submitConversationAction({ action: { case: "userMessageAction", value: { userMessage } } });
  assert.equal(manager.hasUnprocessedMessages(), true);
  const log = [], bubble = { isOptimistic: true };
  const composer = {
    getComposerCapability: () => Object.assign(new ctx.Queue(), { getQueueItems: () => [] }),
    getComposerBubbleUntracked: (_, key) => loaded && key === id ? bubble : undefined,
    updateComposerBubbleSetStore(_, key, update) {
      assert.equal(key, id);
      update((name, value) => { bubble[name] = value; });
    },
  };
  const client = adapter(composer, { data: { conversationState: latest } }, manager, log);
  client.stampBubbleTiming = () => {};
  for (const [kind, key, state = "delivered"] of events) {
    assert.ok(["userMessageAppended", "contextInjectionState"].includes(kind));
    const value = kind === "userMessageAppended" ? { userMessage: { messageId: key } } :
      { injectionId: key, state: { state: { case: state } } };
    await client.event({ message: { case: kind, value } });
  }
  const retried = [];
  await Object.assign(new ctx.Runner(), {
    async runInternal(_, state, message) { retried.push(message.action.value.userMessage.messageId); },
  }).processUnprocessedMessages({}, { completedAfterTurnEnded: true }, manager, checkpoint,
    ...Array(10).fill(null), { [Symbol.dispose]() {} });
  assert.deepEqual(retried, expectedRetries ? [id] : [], "ordinary input resubmitted at turn end");
  assert.ok(!log.includes("bubble"), "duplicate bubble");
  if (loaded && !expectedRetries) assert.equal(bubble.isOptimistic, false);
}

const ack = ["contextInjectionState", "user-message:queued"];
const confirmation = ["userMessageAppended", "queued"];
await checkReceipts("queued", [ack], 1);
await checkReceipts("queued", [ack, ["userMessageAppended", "other"]], 1);
await checkReceipts("queued", [ack, confirmation], 0);
await checkReceipts("queued", [ack, confirmation], 0, false);
await checkReceipts("queued", [confirmation], 0);
if (process.argv[3]) {
  const { id, events, rejectedClaim } = JSON.parse(process.argv[3]);
  await checkReceipts(id, events, rejectedClaim ? 1 : 0);
  if (rejectedClaim) {
    // A rejected steer must return to the queue without marking an ordinary input sent.
    const removed = [];
    const row = { ...item, delivery: { kind: "steer", state: "queued", injectionId: rejectedClaim,
      messageId: "stop-injected", expectedRunId: "stopped" } };
    const composer = {
      getComposerCapability: () => queue,
      getComposerBubble: (_, key) => key === row.delivery?.messageId ? {} : undefined,
      deleteComposerBubbles: (_, ids) => removed.push(...ids),
    };
    const queue = Object.assign(new ctx.Queue(), {
      composerDataService: composer, getComposerHandleIfLoaded: () => ({}),
      getQueueItems: () => [row],
      setItemDelivery(key, delivery) { assert.equal(key, row.id); row.delivery = delivery; },
    });
    const client = adapter(composer, { data: {} }, {});
    for (const [kind, key, state] of events) {
      const value = { injectionId: key, state: { state: { case: state } } };
      await client.event({ message: { case: kind, value } });
    }
    assert.deepEqual(removed, ["stop-injected"]);
    assert.equal(row.delivery, undefined);
    assert.equal(ctx.Nld({ ...idle, queueItems: [row] }).item, row);
    assert.equal(ctx.Nld({ ...idle, composerStatus: "generating", queueItems: [row] }).shouldDispatch, false);
    console.log("PASS: rejected steer retained for idle dispatch and ordinary input still pending");
  }
}
console.log("PASS: ordinary delivery, unrelated message, loaded and unloaded bubbles");
