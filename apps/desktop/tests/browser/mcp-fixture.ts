// Real React page with synthetic management responses; never contacts a backend.
import { installDemoApi } from "/src/demo/api";
import type { McpSettings, McpSettingsInput } from "/src/shared/api";
installDemoApi();
const original = window.fetch;
const fixture = window.mcpFixture = {
  settings: { enabled: false, backends: [] } as McpSettings,
  writes: [] as McpSettingsInput[], tests: [] as unknown[], failSave: false,
};
window.fetch = async (input, init) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, location.href);
  const path = url.pathname.replace("/__byok-api__/api", "");
  if (path === "/mcp") {
    if (init?.method === "PUT") {
      const body = JSON.parse(String(init.body)) as McpSettingsInput;
      fixture.writes.push(body);
      if (fixture.failSave) { fixture.failSave = false; return Response.json({ message: "Fixture save failed" }, { status: 400 }); }
      fixture.settings = { enabled: body.enabled, backends: body.backends.map((b) => ({
        id: b.id || crypto.randomUUID(), name: b.name, url: b.url, enabled: b.enabled,
        has_token: b.token === undefined ? fixture.settings.backends.find((old) => old.id === b.id)?.has_token ?? false : b.token.length > 0,
      })) };
    }
    return Response.json(fixture.settings);
  }
  if (path === "/mcp/test") { fixture.tests.push(JSON.parse(String(init?.body))); return Response.json({ serverName: "test", tools: [{ name: "echo" }] }); }
  if (path === "/mcp/config") return Response.json({ mcpServers: { "cursor-byok-gateway": { url: "http://127.0.0.1:3000/byok/mcp", headers: { Authorization: "Bearer fixture-only-key" } } } });
  return original(input, init);
};
localStorage.setItem("cursor-byok.locale", new URLSearchParams(location.search).get("locale") || "zh-CN");
localStorage.setItem("cursor-byok.theme", "default-dark");
document.documentElement.dataset.platform = "macos";
void import("/src/index");
