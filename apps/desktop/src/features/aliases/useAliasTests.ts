import { useEffect, useRef, useState } from "react";
import { api } from "../../shared/api";
import type { CursorModelTestState } from "../models/CursorModelTestResult";

type ActiveTest = { id: string; controller: AbortController };

export function useAliasTests() {
  const active = useRef(new Map<string, ActiveTest>());
  const [running, setRunning] = useState(new Set<string>());
  const [results, setResults] = useState(new Map<string, CursorModelTestState>());
  const publish = (alias: string, result: CursorModelTestState) => setResults((current) => new Map(current).set(alias, result));
  useEffect(() => () => {
    for (const [alias, test] of active.current) {
      test.controller.abort();
      void api.cancelModelTest(alias, test.id).catch(() => {});
    }
    active.current.clear();
  }, []);
  return { running, results,
    test: async (alias: string) => {
      if (active.current.has(alias)) return;
      const test = { id: crypto.randomUUID(), controller: new AbortController() };
      active.current.set(alias, test); setRunning(new Set(active.current.keys()));
      try {
        const result = await api.testModel(alias, test.id, test.controller.signal);
        if (active.current.get(alias) === test) publish(alias, { status: "success", result });
      } catch (cause) {
        if (active.current.get(alias) === test) publish(alias, { status: "error", error: cause instanceof Error ? cause.message : String(cause) });
      } finally {
        if (active.current.get(alias) === test) { active.current.delete(alias); setRunning(new Set(active.current.keys())); }
      }
    },
    cancel: async (alias: string) => {
      const test = active.current.get(alias); if (!test) return;
      try {
        await api.cancelModelTest(alias, test.id);
        if (active.current.get(alias) !== test) return;
        active.current.delete(alias); test.controller.abort();
        publish(alias, { status: "cancelled" }); setRunning(new Set(active.current.keys()));
      } catch (cause) {
        if (active.current.get(alias) === test) publish(alias, { status: "error", error: cause instanceof Error ? cause.message : String(cause) });
      }
    },
  };
}
