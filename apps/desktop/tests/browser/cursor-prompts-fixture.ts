// Real settings UI with synthetic management responses; no models or native settings.
import { installDemoApi } from "/src/demo/api";
installDemoApi();
const original = window.fetch;
const fixture = window.promptFixture = {
  settings: { enabled: false, common_prefix: "", modes: {} },
  defaults: Object.fromEntries(["agent", "ask", "plan", "debug", "multitask", "subagent", "compaction"].map(mode => [mode, `Bundled ${mode} instructions {{FAKE_MODEL_NAME}}`])),
  saves: [], failSave: false, failLoad: false,
};
window.fetch = async (input, init) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, location.href);
  if (url.pathname === "/__byok-api__/api/settings/cursor-prompts") {
    if (init?.method === "PUT") {
      const body = JSON.parse(String(init.body)); fixture.saves.push(body);
      if (fixture.failSave) { fixture.failSave = false; return Response.json({ error: "Fixture prompt save failed" }, { status: 500 }); }
      fixture.settings = body;
    } else if (fixture.failLoad) { fixture.failLoad = false; return Response.json({ error: "Fixture prompt load failed" }, { status: 500 }); }
    return Response.json({ settings: fixture.settings, defaults: fixture.defaults, max_document_bytes: 65536 });
  }
  return original(input, init);
};
localStorage.setItem("cursor-byok.locale", new URLSearchParams(location.search).get("locale") || "zh-CN");
document.documentElement.dataset.themePreference = "default-dark";
document.documentElement.dataset.platform = "macos";
void import("/src/index");
