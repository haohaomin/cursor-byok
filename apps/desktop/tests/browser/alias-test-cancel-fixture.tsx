import { useState } from "react";
import { createRoot } from "react-dom/client";
import { initializeI18n } from "/src/i18n/store";
import { useAliasTests } from "/src/features/aliases/useAliasTests";

type RequestSlot = { alias: string; id: string; method: string; send: (kind: string) => void };
const pending: RequestSlot[] = [];
const fixture = {
  requests: () => pending.map(({ alias, id, method }) => ({ alias, id, method })),
  send(alias: string, id: string, method: string, kind: string) {
    const request = pending.find((slot) => slot.alias === alias && slot.id === id && slot.method === method);
    if (!request) throw new Error("Expected fixture request was absent");
    request.send(kind);
  },
};
Object.assign(window, { aliasTestCancelFixture: fixture });
window.fetch = (input, options) => {
  const url = new URL(input instanceof Request ? input.url : String(input), location.href);
  const path = url.pathname.match(/\/models\/([^/]+)\/test\/([^/]+)$/);
  if (!path) return Promise.reject(new Error("Fixture request outside permitted test paths"));
  const [, alias, id] = path;
  const method = options?.method || "GET";
  return new Promise<Response>((resolve, reject) => {
    options?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")), { once: true });
    pending.push({ alias, id, method, send(kind) {
      if (kind === "ack") resolve(new Response(null, { status: 204 }));
      else if (kind === "aborted") resolve(Response.json({ code: "aborted", message: "run was cancelled" }, { status: 409 }));
      else if (kind === "genuine-error") resolve(Response.json({ code: "unavailable", message: "Original test error" }, { status: 502 }));
      else if (kind === "no-cancel") resolve(Response.json({ code: "unsupported", message: "Cancel unavailable" }, { status: 405 }));
      else resolve(Response.json({ output_tokens: 7, duration_ms: 10, first_valid_response_ms: 2, tokens_estimated: false, tokens_per_second: 700, output: "Fixture success" }));
    } });
  });
};

// Constant, credential-free group snapshots for the original cancel handshake tests.
const fixtures = ["alpha", "beta"].map((id) => ({
  id, display_name: id, description: "", enabled: true, sticky: true, return_mode: "new_sessions" as const,
  sort_order: 0, created_at_ms: 0, updated_at_ms: 0, targets: [],
}));

function Probe() {
  const { running, results, test, cancel } = useAliasTests(fixtures);
  return <> {["alpha", "beta"].map((alias) => <section key={alias} aria-label={alias}>
    <button onClick={() => void test(alias)}>Test {alias}</button>
    <button onClick={() => void cancel(alias)}>Cancel {alias}</button>
    <output>{running.has(alias) ? "running" : (results.get(alias)?.status ?? "idle")}</output>
  </section>)} </>;
}

function Fixture() {
  const [mounted, setMounted] = useState(true);
  return <><button onClick={() => setMounted((was) => !was)}>{mounted ? "Unmount" : "Remount"}</button>{mounted && <Probe />}</>;
}

initializeI18n();
createRoot(document.getElementById("root")!).render(<Fixture />);
