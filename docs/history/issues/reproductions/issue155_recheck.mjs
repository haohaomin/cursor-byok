// Cursor 3.34.8. Isolate the loaded-composer callback alongside the summary lifecycle.
// No application initialization, live queue, installed DB or real dispatch.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import vm from "node:vm";

function glassMethods(Plain) {
  const source = readFileSync("/Applications/Cursor.app/Contents/Resources/app/out/vs/workbench/workbench.glass.main.js", "utf8");
  assert.equal(createHash("sha256").update(source).digest("hex"),
    "a414e3b65da453c93c62fa4d8ab9051c73ecb5e604f20006a6e5a7f1144b711b");
  const context = vm.createContext({
    EFn: () => false, XV0() {}, cq0: () => "", Qc: () => ({}), gYm: () => false,
    pT: Plain, W0: Plain, kni: Plain, xv: Plain, hK: Plain, Zwe: Plain, a$e: Plain,
    v9r: () => false, Gn: () => "local-run", Lfi: () => [], wRi: () => ({}), y1() {}, Rb: Error,
    ZT: () => false, hr: { SUMMARIZATION: "summary", QUEUING: "queue" },
    fE: "capabilities", eR: "usage",
  });
  function pick(first, last) {
    const start = source.indexOf(first);
    const end = source.indexOf(last, start + first.length);
    assert(start > 0 && end > start && end - start < 5500, first);
    return source.slice(start, end);
  }
  vm.runInContext([
    "globalThis.Owner = class {",
    pick("async _maybeDispatchBackgroundCompletions(", "async _runGoalContinuationAction("),
    pick("_hasLiveTurn(t){", "async runSubscriptionNotificationAction("),
    pick("_dispatchPendingCompletionsOnStatusChange(t){", "_setUpComposerResources("),
    pick("async runIdleHooks(", "cancelIdleHooks(t){"),
    pick("async summarize(t,e){const n=t.composerId,", "_turnRuntimeRecorder(t,e,n){"),
    "}; globalThis.Summary = class {",
    pick("async summarize(t,e){const{composerId:", "createTranscriptBlobStore("),
    "}; globalThis.Command = class {",
    pick("async triggerManualSummarization(t,e){", "notifySummarizationFailure(t){"),
    "};",
    pick("function gZ(", "function Dfr("),
    pick("function NTv(", "function O$d("),
    "globalThis.Adapter = class {",
    pick("handleSummaryCompleted(e,n,i){", "enqueuePostTurnEndedWork(e){"),
    "async event(n) {const d={},l='local';switch(n.message.case){",
    pick('case"summaryCompleted":', 'case"stepStarted":'),
    "}}}",
  ].join("\n"), context, { timeout: 1000 });
  return { context, source };
}

function loadedCallback(source, context, glass) {
  const dispatch = source.indexOf("this._maybeDispatchBackgroundCompletions(");
  const start = source.lastIndexOf("onChange:({deps:[", dispatch);
  const end = source.indexOf("for(const ", dispatch);
  const name = glass ? "F1n" : "j5t";
  const fn = source.indexOf("function " + name + "(");
  const fnEnd = source.indexOf("}var ", fn);
  assert(start > 0 && dispatch > start && end > dispatch && end - start < 1200);
  assert(fn > 0 && fnEnd > fn && fnEnd - fn < 200);
  // The second loop disposes removed composers. Here no existing one is removed.
  return vm.runInContext([
    source.slice(fn, fnEnd + 1),
    "(function(ids) {return ({" + source.slice(start, end) + "}}).onChange({deps:[ids]});})",
  ].join("\n"), context, { timeout: 1000 });
}

export async function recheckLoadedComposers(Plain, desktop, simulate) {
  for (const [glass, { source, context }] of [[false, desktop], [true, glassMethods(Plain)]]) {
    const loaded = loadedCallback(source, context, glass);
    await simulate(true, false, context, async (owner, handle, status) => {
      const target = handle.composerId;
      handle.data.workspaceIdentifier = { id: "project" };
      const another = { composerId: "other", data: { isNAL: true, workspaceIdentifier: { id: "project" } } };
      const composer = owner._composerDataService;
      composer.getHandleIfLoaded = id => id === target ? handle : another;
      composer.getComposerData = item => item.data;
      let workspace = "elsewhere";
      owner._workspaceContextService = { getWorkspace: () => ({ id: workspace }) };
      owner._environmentService = { isGlass: glass };
      owner._composerIdToDisposables = new Set([target, another.composerId]);
      const work = owner._backgroundWorkService;
      const pending = work.hasPendingCompletions;
      work.hasPendingCompletions = id => id === target && pending();
      const run = owner._runBackgroundTaskCompletionAction;
      owner._runBackgroundTaskCompletionAction = (...args) => {
        assert.equal(args[1].composerId, target);
        return run(...args);
      };
      async function changed(ids, expected) {
        loaded.call(owner, ids);
        await new Promise(setImmediate);
        assert.deepEqual(status(), [expected === 0, expected]);
      }
      await changed([target, "other"], glass ? 0 : 1);
      workspace = "project";
      await changed([target, "other"], 1);
      await changed([target, "other"], 1);
    });
    console.log(glass ? "Glass" : "Desktop", "loaded composer recheck: pending after summary, delivered once, workspace gate verified");
  }
}
