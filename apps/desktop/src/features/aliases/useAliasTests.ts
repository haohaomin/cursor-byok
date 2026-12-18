import { useEffect, useRef, useState } from "react";
import { api, ApiRequestError } from "../../shared/api";
import type { CursorModelTestState } from "../models/CursorModelTestResult";

const CANCEL_SETTLE_MS = 12_000;
type Cancellation = { acknowledged: Promise<boolean>; dispose: () => void };
type ActiveTest = { id: string; controller: AbortController; cancellation?: Cancellation };

function isCancelledTest(cause: unknown) {
  return cause instanceof ApiRequestError && cause.status === 409 && cause.code === "aborted";
}

function requestCancellation(alias: string, test: ActiveTest): Cancellation {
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
  }, () => {
    // Do not abort the original result when an older API rejects cancellation.
    attempt.dispose();
    if (test.cancellation === attempt) test.cancellation = undefined;
  });
  return attempt;
}

export function useAliasTests() {
  const active = useRef(new Map<string, ActiveTest>());
  const [running, setRunning] = useState(new Set<string>());
  const [results, setResults] = useState(new Map<string, CursorModelTestState>());
  const publish = (alias: string, result: CursorModelTestState) => setResults((current) => new Map(current).set(alias, result));
  useEffect(() => {
    setRunning(new Set(active.current.keys()));
    return () => {
      const stopped = [...active.current];
      active.current.clear();
      for (const [alias, test] of stopped) {
        test.controller.abort();
        if (test.cancellation) test.cancellation.dispose();
        else void api.cancelModelTest(alias, test.id).catch(() => {});
      }
    };
  }, []);
  return { running, results,
    test: async (alias: string) => {
      if (active.current.has(alias)) return;
      const test: ActiveTest = { id: crypto.randomUUID(), controller: new AbortController() };
      active.current.set(alias, test); setRunning(new Set(active.current.keys()));
      try {
        const result = await api.testModel(alias, test.id, test.controller.signal);
        if (active.current.get(alias) === test) publish(alias, { status: "success", result });
      } catch (cause) {
        if (active.current.get(alias) !== test) return;
        // The native test and the cancel acknowledgement can arrive in either
        // order. A normal error or success is not turned into a cancellation.
        const cancelled = isCancelledTest(cause) && await test.cancellation?.acknowledged;
        if (active.current.get(alias) === test) {
          publish(alias, cancelled
            ? { status: "cancelled" }
            : { status: "error", error: cause instanceof Error ? cause.message : String(cause) });
        }
      } finally {
        test.cancellation?.dispose();
        if (active.current.get(alias) === test) { active.current.delete(alias); setRunning(new Set(active.current.keys())); }
      }
    },
    cancel: async (alias: string) => {
      const test = active.current.get(alias);
      if (!test || test.cancellation) return;
      test.cancellation = requestCancellation(alias, test);
      await test.cancellation.acknowledged;
    },
  };
}
