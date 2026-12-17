// Real React page with synthetic management responses; never contacts a backend.
import { installDemoApi } from "/src/demo/api";
import type { McpBackendInput, McpSettings, McpSettingsInput } from "/src/shared/api";
installDemoApi();
const original = window.fetch;
const fixture = window.mcpFixture = {
  settings: { revision: "", enabled: false, backends: [] } as McpSettings,
  writes: [] as McpSettingsInput[], tests: [] as McpBackendInput[], failSave: false, failExport: false, rotations: 0,
};
window.fetch = async (input, init) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, location.href);
  const path = url.pathname.replace("/__byok-api__/api", "");
  if (path === "/mcp") {
    if (init?.method === "PUT") {
      const body = JSON.parse(String(init.body)) as McpSettingsInput;
      fixture.writes.push(body);
      if (fixture.failSave) { fixture.failSave = false; return Response.json({ message: "Fixture save failed" }, { status: 400 }); }
      if (body.revision !== fixture.settings.revision) return Response.json({ message: "MCP settings changed; reload settings before saving again" }, { status: 400 });
      if (body.rotate_token) fixture.rotations++;
      fixture.settings = { revision: crypto.randomUUID(), enabled: body.enabled, backends: body.backends.map((b) => ({
        id: b.id || crypto.randomUUID(), name: b.name, url: b.url, enabled: b.enabled,
        has_token: b.token === undefined ? fixture.settings.backends.find((old) => old.id === b.id)?.has_token ?? false : b.token.length > 0,
      })) };
    }
    return Response.json(fixture.settings);
  }
  if (path === "/mcp/test") {
    const body = JSON.parse(String(init?.body)) as McpBackendInput;
    fixture.tests.push(body);
    if (body.name !== "alpha" || body.url !== "http://127.0.0.1:8000/mcp" || body.token !== "fixture-secret" || body.enabled !== true) return Response.json({ message: "Unexpected connection-test payload" }, { status: 400 });
    return Response.json({ serverName: body.name, tools: [{ name: "echo" }] });
  }
  if (path === "/mcp/config") {
    if (fixture.failExport) { fixture.failExport = false; return Response.json({ message: "Fixture export failed" }, { status: 500 }); }
    return Response.json({ mcpServers: { "cursor-byok-gateway": { url: "http://127.0.0.1:3000/byok/mcp", headers: { Authorization: `Bearer fixture-only-key-${fixture.rotations}` } } } });
  }
  return original(input, init);
};
localStorage.setItem("cursor-byok.locale", new URLSearchParams(location.search).get("locale") || "zh-CN");
document.documentElement.dataset.themePreference = "default-dark";
document.documentElement.dataset.platform = "macos";
void import("/src/index");
