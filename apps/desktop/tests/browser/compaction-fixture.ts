// Real React settings page; synthetic management data, no provider requests.
import { installDemoApi } from "/src/demo/api";
import type { CompactionSettings } from "/src/shared/api";
installDemoApi();
const original = window.fetch;
const fixture = window.compactionFixture = {
  settings: { auto_compaction_timeout_secs: 180, auto_compaction_output_tokens: 16384, auto_compaction_reserve_tokens: null } as CompactionSettings,
  patches: [] as Partial<CompactionSettings>[],
  failSave: false,
};
window.fetch = async (input, init) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, location.href);
  if (url.pathname === "/__byok-api__/api/settings/compaction") {
    if (init?.method === "PATCH") {
      const body = JSON.parse(String(init.body));
      fixture.patches.push(body);
      if (fixture.failSave) {
        fixture.failSave = false;
        return Response.json({ error: "Fixture compaction save failed" }, { status: 500 });
      }
      fixture.settings = { ...fixture.settings, ...body };
    }
    return Response.json(fixture.settings);
  }
  return original(input, init);
};
localStorage.setItem("cursor-byok.locale", new URLSearchParams(location.search).get("locale") || "zh-CN");
document.documentElement.dataset.themePreference = "default-dark";
document.documentElement.dataset.platform = "macos";
void import("/src/index");
