// Real React UI with synthetic HTTP management data; no provider network calls.
import { installDemoApi } from "/src/demo/api";
import { isAliasSettingsPatch, type Alias, type AliasSettings } from "/src/shared/api";
installDemoApi();
const original = window.fetch;
const fixture = window.aliasFixture = {
  aliases: [] as Alias[],
  settings: { rate_limit_seconds: 60, transient_seconds: 30, authorization_seconds: 600, connect_timeout_seconds: 10, first_token_timeout_seconds: 60 } as AliasSettings,
  events: [] as string[],
  holdTest: false,
  failSave: false,
  savedCommit: null as { model_id: string } | null,
  releaseTest: null as ((cancelledPath: string) => void) | null,
};
window.fetch = async (input, init) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, location.href);
  const path = decodeURIComponent(url.pathname.replace("/__byok-api__/api", ""));
  const method = init?.method || "GET";
  const body = init?.body ? JSON.parse(String(init.body)) : null;
  if (path === "/settings/commit" && method === "PATCH" && typeof body?.model_id === "string") fixture.savedCommit = body;
  if (path.startsWith("/aliases")) {
    fixture.events.push(`${method} ${path}`);
    if (path === "/aliases/metrics") return Response.json(fixture.aliases.map(alias => ({ alias_id: alias.id, calls: 1, attempts: 2, switches: 1, succeeded: 1, running: 0, failed: 0 })));
    if (path === "/aliases/settings") {
      if (method === "PUT") fixture.settings = body;
      if (method === "PATCH") {
        if (!isAliasSettingsPatch(body)) {
          return Response.json({ code: "invalid_argument", message: "Synthetic invalid timing settings" }, { status: 400 });
        }
        if (Object.keys(body).length) fixture.settings = { ...fixture.settings, ...body };
      }
      return Response.json(fixture.settings);
    }
    if (path === "/aliases/order") {
      fixture.aliases = body.ids.map((id: string, index: number) => ({ ...fixture.aliases.find(alias => alias.id === id)!, sort_order: index }));
      return Response.json(fixture.aliases);
    }
    if (path === "/aliases" && method === "GET") return Response.json(fixture.aliases);
    if (fixture.failSave && (method === "POST" || method === "PUT")) {
      fixture.failSave = false;
      return Response.json({ error: "Fixture save failed" }, { status: 500 });
    }
    const id = method === "POST" ? `alias:${crypto.randomUUID()}` : path.slice("/aliases/".length);
    if (method === "DELETE") {
      fixture.aliases = fixture.aliases.filter(alias => alias.id !== id);
      return new Response(null, { status: 204 });
    }
    const alias = { ...body, id, enabled: body.enabled && body.targets.length > 0,
      sort_order: method === "POST" ? fixture.aliases.length : fixture.aliases.find(alias => alias.id === id)?.sort_order,
      targets: body.targets.map(target => ({ ...target, id: target.id || crypto.randomUUID() })), created_at_ms: 1, updated_at_ms: Date.now(),
    };
    fixture.aliases = method === "POST" ? [...fixture.aliases, alias] : fixture.aliases.map(current => current.id === id ? alias : current);
    return Response.json(alias, { status: method === "POST" ? 201 : 200 });
  }
  if (/^\/models\/alias:.*\/test\//.test(path)) {
    fixture.events.push(`${method} test`);
    if (method === "DELETE") {
      fixture.releaseTest?.(path);
      return new Response(null, { status: 204 });
    }
    if (fixture.holdTest) {
      return new Promise<Response>((resolve, reject) => {
        const release = (cancelledPath: string) => {
          if (cancelledPath !== path) return;
          fixture.releaseTest = null;
          // The backend acknowledges DELETE separately from the original
          // test's aborted result. Do not rely on the client to abort it.
          resolve(Response.json({ code: "aborted", message: "Synthetic test cancelled" }, { status: 409 }));
        };
        fixture.releaseTest = release;
        init?.signal?.addEventListener("abort", () => {
          if (fixture.releaseTest === release) fixture.releaseTest = null;
          reject(new DOMException("Aborted", "AbortError"));
        }, { once: true });
      });
    }
    return Response.json({ duration_ms: 100, first_valid_response_ms: 10, output_tokens: 4, tokens_per_second: 40, tokens_estimated: false, output: "fixture response" });
  }
  return original(input, init);
};
localStorage.setItem("cursor-byok.locale", new URLSearchParams(location.search).get("locale") || "zh-CN");
document.documentElement.dataset.themePreference = "default-dark";
document.documentElement.dataset.platform = "macos";
void import("/src/index");
