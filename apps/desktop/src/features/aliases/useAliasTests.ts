import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { api, ApiRequestError, type Alias } from "../../shared/api";
import type { CursorModelTestState, ModelTestCancellationStatus } from "../models/CursorModelTestResult";

const CANCEL_SETTLE_MS = 12_000;
type Cancellation = { acknowledged: Promise<boolean>; dispose: () => void };
type TestScope = { targets: string };
type ActiveTest = { id: string; controller: AbortController; scope: TestScope; cancellation?: Cancellation };
type TestResult = { scope: TestScope; state: CursorModelTestState };

function testedTargets(alias: Alias) {
  // Include only the actual enabled members in priority order. A display-only
  // edit or toggling the whole group must not confuse the cancel handshake.
  return JSON.stringify(alias.targets.filter((target) => target.enabled).map(({ id, source }) =>
    [id, source.type, source.type === "api" ? source.model_hash : source.model_id]));
}

function isCancelledTest(cause: unknown) {
  return cause instanceof ApiRequestError && cause.status === 409 && cause.code === "aborted";
}

function requestCancellation(alias: string, test: ActiveTest, report: (status: ModelTestCancellationStatus) => void): Cancellation {
  let settle!: (acknowledged: boolean) => void;
  const acknowledged = new Promise<boolean>((resolve) => { settle = resolve; });
  const timer = window.setTimeout(() => {
    // Do not lock the test view if either leg of the handshake is lost.
    settle(false);
    test.controller.abort();
  }, CANCEL_SETTLE_MS);
  const attempt = {
    acknowledged,
    dispose: () => {
      window.clearTimeout(timer);
      settle(false);
    },
  };
  void api.cancelModelTest(alias, test.id).then(() => {
    settle(true);
    if (test.cancellation === attempt) report("cancel_requested");
  }, () => {
    // Do not abort the original result when an older API rejects cancellation.
    attempt.dispose();
    if (test.cancellation === attempt) {
      test.cancellation = undefined;
      report("cancel_unconfirmed");
    }
  });
  return attempt;
}

export function useAliasTests(aliases: readonly Alias[]) {
  const active = useRef(new Map<string, ActiveTest>());
  const committedScopes = useRef(new Map<string, TestScope>());
  const [scopes, setScopes] = useState(new Map<string, TestScope>());
  const [running, setRunning] = useState(new Map<string, TestScope>());
  const [results, setResults] = useState(new Map<string, TestResult>());
  const targetsByAlias = useMemo(() => new Map(aliases.map((alias) => [alias.id, testedTargets(alias)])), [aliases]);
  useLayoutEffect(() => {
    const previous = committedScopes.current;
    if (previous.size === targetsByAlias.size && [...targetsByAlias].every(([id, targets]) => previous.get(id)?.targets === targets)) return;
    const next = new Map([...targetsByAlias].map(([id, targets]) => {
      const scope = previous.get(id);
      // Each change gets a fresh identity, including A → B → A.
      return [id, scope?.targets === targets ? scope : { targets }] as const;
    }));
    committedScopes.current = next;
    setScopes(next);
    setResults((current) => {
      const valid = new Map([...current].filter(([alias, result]) => next.get(alias) === result.scope));
      return valid.size === current.size ? current : valid;
    });
  }, [targetsByAlias]);
  const currentScope = (alias: string, scope: TestScope) =>
    scopes.get(alias) === scope && targetsByAlias.get(alias) === scope.targets;
  const publish = (alias: string, scope: TestScope, state: CursorModelTestState) =>
    setResults((current) => new Map(current).set(alias, { scope, state }));
  const updateRunning = useCallback(() => setRunning(new Map([...active.current].map(([alias, test]) => [alias, test.scope]))), []);
  useEffect(() => {
    updateRunning();
    return () => {
      const stopped = [...active.current];
      active.current.clear();
      for (const [alias, test] of stopped) {
        test.controller.abort();
        if (test.cancellation) test.cancellation.dispose();
        else void api.cancelModelTest(alias, test.id).catch(() => {});
      }
    };
  }, [updateRunning]);
  return {
    running,
    // Lock duplicate cancellation attempts even if an older test's target
    // scope is no longer displayed beside the changed configuration.
    cancelling: new Set([...active.current].filter(([, test]) => test.cancellation !== undefined).map(([alias]) => alias)),
    // A pending test for an older configuration remains cancellable without
    // presenting its progress or result as a measurement of the current one.
    testing: new Set([...running].filter(([alias, scope]) => currentScope(alias, scope)).map(([alias]) => alias)),
    results: new Map([...results].filter(([alias, result]) => currentScope(alias, result.scope))
      .map(([alias, result]) => [alias, result.state] as const)),
    test: async (alias: string) => {
      const scope = committedScopes.current.get(alias);
      if (!scope || active.current.has(alias)) return;
      const test: ActiveTest = { id: crypto.randomUUID(), controller: new AbortController(), scope };
      const isCurrent = () => active.current.get(alias) === test && committedScopes.current.get(alias) === scope;
      active.current.set(alias, test); updateRunning();
      try {
        const result = await api.testModel(alias, test.id, test.controller.signal);
        if (isCurrent()) publish(alias, scope, { status: "success", result });
      } catch (cause) {
        if (active.current.get(alias) !== test) return;
        // The native test and the cancel acknowledgement can arrive in either
        // order. A normal error or success is not turned into a cancellation.
        const cancelled = isCancelledTest(cause) && await test.cancellation?.acknowledged;
        if (isCurrent()) {
          publish(alias, scope, cancelled
            ? { status: "cancelled" }
            : { status: "error", error: cause instanceof Error ? cause.message : String(cause) });
        }
      } finally {
        test.cancellation?.dispose();
        if (active.current.get(alias) === test) { active.current.delete(alias); updateRunning(); }
      }
    },
    cancel: async (alias: string) => {
      const test = active.current.get(alias);
      if (!test || test.cancellation) return;
      const report = (status: ModelTestCancellationStatus) => {
        if (active.current.get(alias) !== test) return;
        if (committedScopes.current.get(alias) === test.scope) publish(alias, test.scope, { status });
        updateRunning();
      };
      test.cancellation = requestCancellation(alias, test, report);
      report("cancel_pending");
      await test.cancellation.acknowledged;
    },
  };
}
